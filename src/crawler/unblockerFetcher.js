import config from '../config.js';
import { itemIdFromUrl } from '../parser/extract.js';
import { extractSignalsFromHtml } from './htmlSignals.js';
import { unblockerServiceUrl, unwrapJson, isAuthError, merchantIdFromUrl } from './serviceUrl.js';

/**
 * Fetcher baseado em serviço de unblocker/scraping (HTTP, sem browser local).
 * O serviço resolve o Cloudflare e usa proxy residencial BR.
 *
 * Para o iFood, em vez de renderizar a página inteira, chama DIRETAMENTE a API
 * interna do site que devolve o item por id:
 *
 *   https://www.ifood.com.br/site-api/v1/merchants/restaurant/{merchantId}/items/{itemId}
 *
 * Resposta: {"code":"00","data":{"menu":[{"itens":[{ id, description, details,
 * logoUrl, unitPrice, promotionalPrice, ... }]}]}}. O JSON é repassado ao
 * parser (parser/extract.js faz busca profunda pelo item via ?item=).
 *
 * Faz UMA requisição por item. Para reduzir o nº de requisições (e custo), veja
 * o fetcher `ifood-batch` (1 requisição por loja).
 */
export class UnblockerFetcher {
  constructor(logger) {
    this.logger = logger;
  }

  async init() {
    if (!config.unblockerApiKey) {
      throw new Error(
        'UNBLOCKER_API_KEY não definido. Configure a chave do serviço (ZenRows/ScraperAPI/ScrapingBee).'
      );
    }
  }

  /** Constrói a URL da site-api do iFood a partir da URL pública do produto. */
  _iFoodApiUrl(productUrl) {
    const itemId = itemIdFromUrl(productUrl);
    const merchantId = merchantIdFromUrl(productUrl);
    if (!merchantId || !itemId) return null;
    return `https://www.ifood.com.br/site-api/v1/merchants/restaurant/${merchantId}/items/${itemId}`;
  }

  /** @returns {Promise<import('../constants.js').FetchResult>} */
  async fetch(url) {
    const useApi = config.unblockerMode !== 'page';
    const target = useApi ? this._iFoodApiUrl(url) || url : url;

    let resp;
    try {
      resp = await fetch(unblockerServiceUrl(target), { signal: AbortSignal.timeout(config.navTimeoutMs) });
    } catch (err) {
      return { signals: { apiBodies: [], jsonLd: [], dom: null }, blocked: true, httpStatus: null, error: err.message };
    }

    const httpStatus = resp.status;
    const text = await resp.text();

    // Esgotamento de créditos / chave inválida → sinaliza para abortar a execução.
    if (isAuthError(httpStatus, text)) {
      return { signals: { apiBodies: [], jsonLd: [], dom: null }, blocked: true, httpStatus, authError: true };
    }
    // Falhas do serviço/proxy (incl. ZenRows 422 "could not get content") → retry.
    if (httpStatus !== 200) {
      return { signals: { apiBodies: [], jsonLd: [], dom: null }, blocked: true, httpStatus };
    }

    if (useApi) {
      const json = unwrapJson(text);
      return { signals: { apiBodies: json ? [json] : [], jsonLd: [], dom: null }, blocked: false, httpStatus };
    }

    const signals = extractSignalsFromHtml(text);
    return { signals, blocked: !!signals.dom?.captcha, httpStatus };
  }

  async close() {
    /* stateless */
  }
}

export default UnblockerFetcher;
