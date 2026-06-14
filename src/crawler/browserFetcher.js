import { BrowserPool } from './browserPool.js';
import { fetchItem } from './fetchItem.js';

/**
 * Fetcher baseado em pool de browsers Playwright. Implementa o contrato
 * comum: init() / fetch(url, workerId) -> { signals, blocked, httpStatus } / close().
 *
 * Funciona em redes/IPs sem bloqueio. Em sites com Cloudflare "managed
 * challenge" (caso do iFood neste ambiente) tende a ser bloqueado — nesse
 * cenário use o UnblockerFetcher (FETCHER=unblocker).
 */
export class BrowserFetcher {
  constructor(logger) {
    this.logger = logger;
    this.pool = new BrowserPool(logger);
  }

  async init() {
    await this.pool.init();
  }

  /** @returns {Promise<import('../constants.js').FetchResult>} */
  async fetch(url, workerId) {
    const slot = await this.pool.acquire(workerId);
    const res = await fetchItem(slot, url);
    if (res.blocked) await this.pool.invalidate(workerId); // contexto queimado
    return res;
  }

  async close() {
    await this.pool.close();
  }
}

export default BrowserFetcher;
