import config from '../config.js';
import { sleep } from '../core/queue.js';
import { BLOCK_PATTERNS } from '../constants.js';

/**
 * Coleta os "sinais" de uma única URL de produto usando uma página já aquecida
 * do pool. Intercepta as respostas JSON da site-api do iFood e, como fallback,
 * raspa JSON-LD e o DOM. Não decide o produto — apenas reúne dados brutos; o
 * parsing fica em parser/extract.js (separação de camadas).
 *
 * @param {{ page: import('playwright').Page }} slot
 * @param {string} url
 * @returns {Promise<import('../constants.js').FetchResult>}
 */
export async function fetchItem(slot, url) {
  const { page } = slot;
  const apiBodies = [];
  let blocked = false;

  const onResponse = async (resp) => {
    try {
      if (!/\/site-api\//.test(resp.url())) return;
      if (!/json/i.test(resp.headers()['content-type'] || '')) return;
      const body = await resp.text();
      if (BLOCK_PATTERNS.test(body)) {
        blocked = true;
        return;
      }
      apiBodies.push(body);
    } catch {
      /* corpo indisponível (ex.: navegação concorrente): ignora */
    }
  };

  page.on('response', onResponse);
  let httpStatus = null;
  try {
    const resp = await page.goto(url, {
      waitUntil: 'domcontentloaded',
      timeout: config.navTimeoutMs,
    });
    httpStatus = resp?.status() ?? null;
    if (httpStatus === 403 || httpStatus === 429) blocked = true;

    // Aguarda renderização/XHR assíncronos da página de produto.
    await sleep(config.settleMs);

    // Sinais embutidos: JSON-LD + título/preços/imagem do DOM.
    const dom = await page
      .evaluate(() => {
        const jsonLd = [];
        for (const el of document.querySelectorAll('script[type="application/ld+json"]')) {
          try {
            const parsed = JSON.parse(el.textContent);
            Array.isArray(parsed) ? jsonLd.push(...parsed) : jsonLd.push(parsed);
          } catch {
            /* ignore */
          }
        }
        const text = document.body ? document.body.innerText : '';
        const prices = (text.match(/R\$\s?\d{1,3}(?:\.\d{3})*,\d{2}/g) || []).map((p) =>
          p.replace(/[^\d,]/g, '').replace(',', '.')
        );
        const title =
          document.querySelector('h1')?.textContent?.trim() ||
          document.querySelector('[class*="dish-name" i]')?.textContent?.trim() ||
          document.title?.replace(/\s*\|\s*iFood.*$/i, '').trim() ||
          null;
        const ogImg = document.querySelector('meta[property="og:image"]')?.content || null;
        const img = ogImg || document.querySelector('main img')?.src || null;
        const captcha = /px-captcha|Acesso negado|unusual traffic/i.test(text);
        return { jsonLd, prices, title, image: img, captcha };
      })
      .catch(() => null);

    if (dom?.captcha) blocked = true;

    return {
      signals: { apiBodies, jsonLd: dom?.jsonLd || [], dom },
      blocked,
      httpStatus,
    };
  } finally {
    page.off('response', onResponse);
  }
}

export default fetchItem;
