import config from '../config.js';
import { BrowserFetcher } from './browserFetcher.js';
import { UnblockerFetcher } from './unblockerFetcher.js';
import { IfoodBatchFetcher } from './ifoodBatchFetcher.js';

/**
 * Fábrica de fetcher. Seleciona a estratégia de coleta via config.fetcher,
 * mantendo o restante do pipeline (fila, retry, parsing, storage) agnóstico
 * de COMO a página é obtida — é o ponto de extensão da arquitetura.
 *
 * Contrato comum:
 *   init(urls?) ; fetch(url, workerId) -> { signals, blocked, httpStatus } ; close()
 *
 *  - browser     : pool Playwright local (não passa o Cloudflare do iFood)
 *  - unblocker   : serviço de scraping, 1 requisição por item (site-api)
 *  - ifood-batch : serviço de scraping, 1 requisição por LOJA (menos custo)
 */
export function createFetcher(logger) {
  switch (config.fetcher) {
    case 'browser':
      return new BrowserFetcher(logger);
    case 'unblocker':
      return new UnblockerFetcher(logger);
    case 'ifood-batch':
      return new IfoodBatchFetcher(logger);
    default:
      throw new Error(`FETCHER inválido: ${config.fetcher} (use 'browser', 'unblocker' ou 'ifood-batch')`);
  }
}

export default createFetcher;
