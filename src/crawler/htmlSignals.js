/**
 * @file Extrai {@link Signals} a partir de uma string HTML (sem browser/DOM).
 * Usado pelo fetcher de unblocker (modo `page`), que devolve HTML renderizado.
 * Reaproveita o mesmo contrato consumido por parser/extract.js — então a camada
 * de parsing é idêntica à do caminho via browser.
 */
import { PRICE_RE, BLOCK_PATTERNS } from '../constants.js';

function decodeEntities(s) {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function matchAll(re, str) {
  const out = [];
  let m;
  while ((m = re.exec(str))) out.push(m);
  return out;
}

export function extractSignalsFromHtml(html) {
  if (!html) return { apiBodies: [], jsonLd: [], dom: null };

  const apiBodies = [];
  const jsonLd = [];

  // 1) JSON-LD (schema.org/Product)
  for (const m of matchAll(
    /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
    html
  )) {
    try {
      const parsed = JSON.parse(m[1].trim());
      Array.isArray(parsed) ? jsonLd.push(...parsed) : jsonLd.push(parsed);
    } catch {
      /* ignore */
    }
  }

  // 2) __NEXT_DATA__ / estado embutido (Next.js) — tratado como corpo de API,
  //    pois parser/extract.js faz busca profunda pelo item dentro de qualquer JSON.
  const next = html.match(
    /<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i
  );
  if (next) apiBodies.push(next[1].trim());

  // 3) Blobs JSON inline grandes (Apollo/Redux state etc.)
  for (const m of matchAll(
    /(?:window\.__[A-Z_]+__|__APOLLO_STATE__)\s*=\s*(\{[\s\S]*?\});?\s*<\/script>/gi,
    html
  )) {
    apiBodies.push(m[1]);
  }

  // 4) Sinais de DOM via regex (título, imagem, preços visíveis)
  const ogTitle = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i);
  const ogImage = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i);
  const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const title = decodeEntities(
    (ogTitle?.[1] || h1?.[1]?.replace(/<[^>]+>/g, '') || '')
      .replace(/\s*\|\s*iFood.*$/i, '')
      .trim()
  );
  const prices = (html.match(PRICE_RE) || []).map((p) =>
    p.replace(/[^\d,]/g, '').replace(',', '.')
  );

  const blocked = BLOCK_PATTERNS.test(html);

  return {
    apiBodies,
    jsonLd,
    dom: { title: title || null, image: ogImage?.[1] || null, prices, captcha: blocked },
  };
}

export default extractSignalsFromHtml;
