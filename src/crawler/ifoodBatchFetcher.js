import config from '../config.js';
import { itemIdFromUrl } from '../parser/extract.js';
import {
  unblockerServiceUrl,
  unwrapJson,
  isAuthError,
  stableSession,
  merchantIdFromUrl,
} from './serviceUrl.js';

/**
 * Fetcher "1 requisição por LOJA" (em vez de 1 por item).
 *
 * Como as ~1000 URLs pertencem a poucas lojas (~11), buscar o catálogo/itens
 * de cada loja UMA vez e resolver todos os seus itens em memória derruba o nº
 * de requisições — e, com unblocker, o custo — de ~1000 para ~(nº de lojas).
 *
 * O endpoint exato do iFood deve ser capturado no DevTools (aba Network) e
 * informado em IFOOD_BATCH_URL, com placeholders:
 *   {merchantId}  - UUID da loja
 *   {itemIds}     - lista de itemIds separada por vírgula (modo batch-by-ids)
 *   {page}        - número da página (modo browse paginado)
 *
 * O parser (parser/extract.js) faz busca PROFUNDA pelo item dentro de qualquer
 * JSON, então não é preciso conhecer a forma exata da resposta — basta que ela
 * contenha os itens com seus `id`.
 *
 * Ao final, loga a razão "requisições faturadas / nº de lojas" — a métrica que
 * indica se a otimização valeu (perto de 1 = ótimo; perto de N itens = ruim).
 */
export class IfoodBatchFetcher {
  constructor(logger) {
    this.logger = logger;
    this.itemsByMerchant = new Map(); // merchantId -> [itemId]
    this.cache = new Map(); // merchantId -> apiBodies[]
    this.inflight = new Map(); // merchantId -> Promise
    this.billedRequests = 0;
    this.aborted = false;
  }

  async init(urls = []) {
    if (!config.unblockerApiKey) {
      throw new Error('UNBLOCKER_API_KEY não definido (necessário para o modo ifood-batch).');
    }
    if (!config.ifoodBatchUrl) {
      throw new Error(
        'IFOOD_BATCH_URL não definido. Capture o endpoint de catálogo no DevTools e informe a URL com placeholders {merchantId}/{itemIds}/{page}.'
      );
    }
    for (const u of urls) {
      const mid = merchantIdFromUrl(u);
      const iid = itemIdFromUrl(u);
      if (!mid || !iid) continue;
      if (!this.itemsByMerchant.has(mid)) this.itemsByMerchant.set(mid, []);
      this.itemsByMerchant.get(mid).push(iid);
    }
    this.logger.info(
      { merchants: this.itemsByMerchant.size, template: config.ifoodBatchUrl },
      'ifood-batch: URLs agrupadas por loja'
    );
  }

  /** Monta a lista de URLs-alvo (catálogo) para uma loja, conforme o template. */
  _targetsFor(merchantId) {
    const tmpl = config.ifoodBatchUrl;
    const fill = (s) => s.replace(/\{merchantId\}/g, merchantId);

    if (tmpl.includes('{itemIds}')) {
      const ids = this.itemsByMerchant.get(merchantId) || [];
      const size = Math.max(1, config.ifoodBatchChunk);
      const targets = [];
      for (let i = 0; i < ids.length; i += size) {
        targets.push(fill(tmpl).replace(/\{itemIds\}/g, ids.slice(i, i + size).join(',')));
      }
      return targets;
    }
    if (tmpl.includes('{page}')) {
      const targets = [];
      for (let p = 1; p <= Math.max(1, config.ifoodBatchMaxPages); p++) {
        targets.push(fill(tmpl).replace(/\{page\}/g, String(p)));
      }
      return targets;
    }
    return [fill(tmpl)];
  }

  /** Busca (e memoiza) os corpos de catálogo de uma loja. */
  _loadMerchant(merchantId) {
    if (this.cache.has(merchantId)) return Promise.resolve(this.cache.get(merchantId));
    if (this.inflight.has(merchantId)) return this.inflight.get(merchantId);

    const promise = (async () => {
      const bodies = [];
      const sessionId = stableSession(merchantId); // IP sticky por loja
      for (const target of this._targetsFor(merchantId)) {
        if (this.aborted) break;
        let resp;
        try {
          resp = await fetch(unblockerServiceUrl(target, { sessionId }), {
            signal: AbortSignal.timeout(config.navTimeoutMs),
          });
        } catch (err) {
          this.logger.warn({ merchantId, err: err.message }, 'ifood-batch: erro de rede');
          continue;
        }
        this.billedRequests += 1;
        const text = await resp.text();
        if (isAuthError(resp.status, text)) {
          this.aborted = true;
          this.logger.error({ merchantId, status: resp.status }, 'ifood-batch: créditos esgotados');
          break;
        }
        if (resp.status !== 200) {
          this.logger.warn({ merchantId, status: resp.status }, 'ifood-batch: resposta não-200');
          continue;
        }
        const json = unwrapJson(text);
        if (json) bodies.push(json);
      }
      this.cache.set(merchantId, bodies);
      return bodies;
    })();

    this.inflight.set(merchantId, promise);
    promise.finally(() => this.inflight.delete(merchantId));
    return promise;
  }

  /** @returns {Promise<import('../constants.js').FetchResult>} */
  async fetch(url) {
    const merchantId = merchantIdFromUrl(url);
    if (!merchantId) {
      return { signals: { apiBodies: [], jsonLd: [], dom: null }, blocked: false, httpStatus: null };
    }
    const bodies = await this._loadMerchant(merchantId);
    if (this.aborted) {
      return { signals: { apiBodies: [], jsonLd: [], dom: null }, blocked: true, httpStatus: 402, authError: true };
    }
    // bodies vazio = falha ao buscar a loja → bloqueio/erro; senão, o parser
    // resolve o item específico (via ?item=) dentro dos corpos do catálogo.
    return {
      signals: { apiBodies: bodies, jsonLd: [], dom: null },
      blocked: bodies.length === 0,
      httpStatus: bodies.length === 0 ? 502 : 200,
    };
  }

  async close() {
    const merchants = this.itemsByMerchant.size || 1;
    this.logger.info(
      {
        billedRequests: this.billedRequests,
        merchants: this.itemsByMerchant.size,
        requestsPorLoja: (this.billedRequests / merchants).toFixed(2),
      },
      'ifood-batch: razão requisições/loja (quanto menor, melhor)'
    );
  }
}

export default IfoodBatchFetcher;
