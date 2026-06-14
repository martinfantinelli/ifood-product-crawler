import { chromium } from 'playwright-extra';
import stealth from 'puppeteer-extra-plugin-stealth';
import config from '../config.js';
import { sleep } from '../core/queue.js';

chromium.use(stealth());

/**
 * Pool de contextos de browser, um por worker. Cada contexto é "aquecido"
 * na home do iFood para coletar os cookies anti-bot (Akamai _abck / PX)
 * antes de visitar as páginas de produto, o que eleva a taxa de sucesso.
 *
 * Contextos são reciclados periodicamente (config.recycleContextEvery) para
 * evitar acúmulo de estado/memória e degradação da reputação do contexto.
 */
export class BrowserPool {
  constructor(logger) {
    this.logger = logger;
    this.browser = null;
    this.slots = []; // por workerId: { context, page, uses }
  }

  async init() {
    this.browser = await chromium.launch({
      headless: config.headless,
      channel: config.channel === 'chrome' ? 'chrome' : undefined,
      args: ['--disable-blink-features=AutomationControlled', '--no-sandbox'],
      ignoreDefaultArgs: ['--enable-automation'],
    });
  }

  async _newContext(workerId) {
    const context = await this.browser.newContext({
      locale: config.locale,
      timezoneId: config.timezone,
      viewport: config.viewport,
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 ' +
        '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    });
    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
    });
    const page = await context.newPage();
    // Bloqueia recursos pesados e irrelevantes (fontes, mídia, analytics)
    // para reduzir banda/memória — imagens são liberadas pois usamos image_url.
    await page.route('**/*', (route) => {
      const type = route.request().resourceType();
      if (type === 'font' || type === 'media') return route.abort();
      return route.continue();
    });

    // Warm-up: visita a home para receber cookies anti-bot.
    try {
      await page.goto(config.warmupUrl, { waitUntil: 'domcontentloaded', timeout: config.navTimeoutMs });
      await sleep(2500);
    } catch (err) {
      this.logger.warn({ workerId, err: err.message }, 'warm-up falhou (segue mesmo assim)');
    }
    return { context, page, uses: 0 };
  }

  async acquire(workerId) {
    let slot = this.slots[workerId];
    if (slot && slot.uses >= config.recycleContextEvery) {
      await this._close(workerId);
      slot = null;
    }
    if (!slot) {
      slot = await this._newContext(workerId);
      this.slots[workerId] = slot;
    }
    slot.uses += 1;
    return slot;
  }

  /** Marca o contexto como inutilizável (ex.: captcha) para recriar no próximo uso. */
  async invalidate(workerId) {
    await this._close(workerId);
  }

  async _close(workerId) {
    const slot = this.slots[workerId];
    if (!slot) return;
    this.slots[workerId] = null;
    try {
      await slot.context.close();
    } catch {
      /* ignore */
    }
  }

  async close() {
    await Promise.all(this.slots.map((_, i) => this._close(i)));
    if (this.browser) await this.browser.close();
  }
}

export default BrowserPool;
