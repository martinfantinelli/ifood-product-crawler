import { createRequire } from 'node:module';
import { createCursor, getRandomPagePoint } from 'ghost-cursor';
import config from '../config.js';

// puppeteer-real-browser precisa ser carregado como CommonJS: via `import` ESM o
// auto-solver do Turnstile (Cloudflare) não engata. createRequire resolve isso.
const { connect } = createRequire(import.meta.url)('puppeteer-real-browser');
import { BLOCK_PATTERNS, PRICE_RE } from '../constants.js';
import { merchantIdFromUrl, itemIdFromUrl, extractFromApiBodies } from '../parser/extract.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Fetcher self-hosted que coleta os dados reais do iFood SEM serviço pago,
 * vencendo as três camadas de proteção do site:
 *
 *  1. **Cloudflare** (Turnstile): resolvido automaticamente pelo
 *     `puppeteer-real-browser` (`turnstile:true`), com um Chrome real.
 *  2. **PerimeterX** ("Press & Hold"): o desafio (modal `#px-captcha-modal`) é
 *     resolvido automaticamente pressionando e segurando o botão ~9–12 s com
 *     micro-movimentos (puppeteer + ghost-cursor). Após o solve, o XHR de preço
 *     responde 200.
 *  3. Fingerprint/comportamento: browser real (sem `navigator.webdriver`, GPU de
 *     consumidor), cursor humano (Bézier) e warm-up na home.
 *
 * Otimização "1 catálogo por loja": as ~1000 URLs pertencem a ~11 lojas. Ao
 * carregar a 1ª URL de uma loja, captura-se o XHR de **catálogo** (que traz
 * muitos itens) e o do item; todos os itens daquela loja são então resolvidos
 * desse cache em memória. Isso amortiza o (caro) solve do PerimeterX por loja —
 * o que também reduz a "queima" de reputação do IP. Itens fora do catálogo
 * caem num fallback de navegação por item (na mesma sessão já aquecida).
 *
 * IP é o vetor decisivo do PerimeterX: sob carga, a reputação degrada e o PX
 * deixa de oferecer o desafio e passa a negar o documento. Para volume, informe
 * um pool em STEALTH_PROXIES (residencial/móvel, rotação sticky por loja).
 *
 * Contrato comum: init(urls) ; fetch(url) -> FetchResult ; close().
 */
export class StealthFetcher {
  constructor(logger) {
    this.logger = logger;
    this.browser = null;
    this.page = null;
    this.cursor = null;
    this.proxies = config.stealthProxies || [];
    this.proxyIdx = -1;
    this.currentMerchant = null;
    this.cache = new Map(); // merchantId -> [corpos JSON de catálogo/itens]
    this._chain = Promise.resolve(); // mutex: serializa o acesso ao contexto único
  }

  async init() {
    await this._launch();
    this.logger.info({ poolSize: this.proxies.length }, 'stealth: browser pronto');
  }

  /** (Re)inicia o browser, opcionalmente atrás do próximo proxy do pool. */
  async _launch() {
    if (this.browser) await this.browser.close().catch(() => {});
    // headless SEMPRE false: o desafio do Cloudflare/PerimeterX não é resolvível
    // em modo headless. Importante: NÃO usar a env var `HEADLESS` para isso — o
    // puppeteer-real-browser lê `process.env.HEADLESS` e qualquer valor ligaria o
    // headless, quebrando o solver do Turnstile.
    const opts = {
      headless: false,
      turnstile: true,
      args: ['--no-sandbox', '--start-maximized'],
    };
    if (this.proxies.length) {
      this.proxyIdx = (this.proxyIdx + 1) % this.proxies.length;
      opts.proxy = this.proxies[this.proxyIdx];
    }
    const { browser, page } = await connect(opts);
    this.browser = browser;
    this.page = page;
    this.cursor = createCursor(page);
    await this._warmup();
  }

  /** Warm-up humano na home: resolve o Cloudflare e "aquece" o sensor do PX. */
  async _warmup() {
    try {
      await this.page.goto(config.warmupUrl, { waitUntil: 'domcontentloaded', timeout: config.navTimeoutMs });
      await this._waitCloudflare();
      await this._humanize(6);
    } catch (err) {
      this.logger.warn({ err: err.message }, 'stealth: warm-up falhou (segue mesmo assim)');
    }
  }

  /** Sessão sticky por loja: ao trocar de loja, rotaciona o IP (se houver pool). */
  async _ensureSessionFor(merchantId) {
    if (merchantId === this.currentMerchant) return;
    if (this.currentMerchant !== null) {
      if (this.proxies.length > 1) await this._launch();
      else await this._warmup();
    }
    this.currentMerchant = merchantId;
  }

  /** Espera o desafio do Cloudflare ("Um momento…") sair do título. */
  async _waitCloudflare(maxTicks = 20) {
    for (let i = 0; i < maxTicks; i++) {
      const t = await this.page.title().catch(() => '');
      if (t && !/moment|momento|Verificando|Checking|Attention/i.test(t)) return;
      await sleep(3000);
    }
  }

  /** Movimentos de cursor humanos (Bézier) com timing variável. */
  async _humanize(n = 6) {
    for (let i = 0; i < n; i++) {
      try {
        await this.cursor.moveTo(await getRandomPagePoint(this.page));
      } catch {
        /* página navegando: ignora */
      }
      await sleep(300 + Math.random() * 700);
    }
  }

  /**
   * Resolve o "Press & Hold" do PerimeterX se o modal aparecer (ele é renderizado
   * DEPOIS do 403 no XHR — por isso espera ativa). @returns true se resolvido/ausente.
   */
  async _solvePxChallenge() {
    const present = () =>
      this.page.evaluate(() => !!document.querySelector('#px-captcha-modal')).catch(() => false);

    let appeared = false;
    for (let i = 0; i < 8; i++) {
      if (await present()) {
        appeared = true;
        break;
      }
      await sleep(1500);
    }
    if (!appeared) return true;

    for (let attempt = 1; attempt <= 4; attempt++) {
      const box = await this._holdButtonBox();
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;
      try {
        await this.page.mouse.move(cx, cy, { steps: 12 });
        await sleep(300 + Math.random() * 300);
        await this.page.mouse.down();
        const holdMs = 10000 + Math.random() * 3000; // segura ~10–13s com micro-movimentos
        const t0 = Date.now();
        while (Date.now() - t0 < holdMs) {
          try {
            await this.page.mouse.move(cx + (Math.random() - 0.5) * 3, cy + (Math.random() - 0.5) * 3);
          } catch {
            /* navegação durante o hold = solve concluído */
          }
          await sleep(300);
        }
        await this.page.mouse.up().catch(() => {});
      } catch (err) {
        this.logger.warn({ err: err.message, attempt }, 'stealth: erro no press&hold');
      }
      await sleep(3500);
      if (!(await present())) {
        this.logger.info({ attempt }, 'stealth: PerimeterX press&hold resolvido');
        return true;
      }
    }
    this.logger.warn('stealth: PerimeterX press&hold não resolvido');
    return false;
  }

  /** Caixa do botão "Press & Hold" (em qualquer frame); fallback p/ o centro. */
  async _holdButtonBox() {
    for (const fr of this.page.frames()) {
      try {
        const h = await fr.evaluateHandle(() => {
          const els = [...document.querySelectorAll('*')];
          return els.find((e) => /press\s*&?\s*hold|segure/i.test(e.textContent || '') && e.children.length <= 2) || null;
        });
        const el = h.asElement();
        if (el) {
          const box = await el.boundingBox().catch(() => null);
          if (box && box.width > 20) return box;
        }
      } catch {
        /* frame cross-origin/indisponível */
      }
    }
    const vp = await this.page.evaluate(() => ({ w: innerWidth, h: innerHeight })).catch(() => ({ w: 1280, h: 800 }));
    return { x: vp.w / 2 - 90, y: vp.h * 0.56, width: 180, height: 50 };
  }

  /**
   * Navega a uma URL de produto, vence CF + PX e captura os corpos de catálogo/
   * item que a própria página dispara, além de um fallback de título/imagem (SSR).
   * @returns {Promise<{bodies:string[], dom:?object, blocked:boolean, httpStatus:?number}>}
   */
  async _navigate(url) {
    const { page } = this;
    // Coleta os corpos das respostas da site-api SEM bloquear o handler (dispara
    // resp.text() e guarda a promise) — awaitar dentro do evento disputa a conexão
    // CDP com o auto-solver do Turnstile e impede a resolução do Cloudflare.
    const pending = [];
    const onResp = (resp) => {
      const u = resp.url();
      if (!/\/site-api\/.*\/(items|catalog|multicategory)\//.test(u)) return;
      pending.push(
        resp
          .text()
          .then((body) => ({ status: resp.status(), body }))
          .catch(() => null)
      );
    };
    page.on('response', onResp);

    const collect = async () => {
      const bodies = [];
      let pxBlocked = false;
      for (const r of await Promise.all(pending.splice(0))) {
        if (!r) continue;
        if (BLOCK_PATTERNS.test(r.body)) pxBlocked = true;
        else if (r.status === 200 && r.body) bodies.push(r.body);
      }
      return { bodies, pxBlocked };
    };

    let httpStatus = null;
    try {
      const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: config.navTimeoutMs });
      httpStatus = resp?.status() ?? null;
      await this._waitCloudflare();
      await this._humanize(5);

      // PerimeterX: resolve o "Press & Hold" e recarrega para refazer o XHR de
      // preço já com o cookie _px3 válido.
      if (await this._solvePxChallenge()) {
        await page.reload({ waitUntil: 'domcontentloaded', timeout: config.navTimeoutMs }).catch(() => {});
        await this._waitCloudflare();
      }
      await this._humanize(4);
      await sleep(config.settleMs);
      const { bodies, pxBlocked } = await collect();

      const dom = await page
        .evaluate((priceReSrc) => {
          const re = new RegExp(priceReSrc, 'g');
          const text = document.body ? document.body.innerText : '';
          const prices = (text.match(re) || []).map((p) => p.replace(/[^\d,]/g, '').replace(',', '.'));
          // O título do PRODUTO vem do og:title / document.title (ex.: "Produto: Loja");
          // o <h1> costuma ser o nome da LOJA — por isso fica por último.
          let title =
            document.querySelector('meta[property="og:title"]')?.content ||
            document.title?.replace(/\s*[:|]\s*.*$/i, '').trim() ||
            document.querySelector('h1')?.textContent?.trim() ||
            null;
          // Título genérico do site = página bloqueada/vazia, não é produto.
          if (title && /^(www\.)?ifood(\.com\.br)?$/i.test(title)) title = null;
          let image = document.querySelector('meta[property="og:image"]')?.content || null;
          if (image && /logo-ifood|webapp\/assets/i.test(image)) image = null; // placeholder
          return { title, image, prices };
        }, PRICE_RE.source)
        .catch(() => null);

      return { bodies, dom, blocked: bodies.length === 0 && pxBlocked, httpStatus };
    } finally {
      page.off('response', onResp);
    }
  }

  /** @returns {Promise<import('../constants.js').FetchResult>} */
  fetch(url) {
    const run = this._chain.then(() => this._fetchOne(url));
    this._chain = run.catch(() => {});
    return run;
  }

  async _fetchOne(url) {
    const merchantId = merchantIdFromUrl(url);
    const itemId = itemIdFromUrl(url);
    await this._ensureSessionFor(merchantId);

    // 1) Tenta resolver do cache do catálogo da loja (sem nova navegação).
    let bodies = this.cache.get(merchantId) || [];
    if (extractFromApiBodies(bodies, itemId)) {
      return { signals: { apiBodies: bodies, jsonLd: [], dom: null }, blocked: false, httpStatus: 200 };
    }

    // 2) Cache não cobre o item → navega (1º item da loja resolve o PX e popula o
    //    catálogo; itens seguintes reusam a sessão já aquecida).
    const res = await this._navigate(url);
    if (res.bodies.length) {
      bodies = bodies.concat(res.bodies);
      this.cache.set(merchantId, bodies);
    }
    const hasItem = extractFromApiBodies(bodies, itemId);
    // Fallback de DOM só conta se tiver PREÇO (o preço é o dado obrigatório). Só
    // título (ex.: nome da loja, sem preço) = PerimeterX bloqueou o XHR → retry.
    const domHasPrice = !!res.dom?.prices?.length;
    const blocked = !hasItem && !domHasPrice;
    return {
      signals: { apiBodies: bodies, jsonLd: [], dom: hasItem ? null : res.dom },
      blocked,
      httpStatus: blocked ? 403 : res.httpStatus,
    };
  }

  async close() {
    if (this.browser) await this.browser.close().catch(() => {});
  }
}

export default StealthFetcher;
