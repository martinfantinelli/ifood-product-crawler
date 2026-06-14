/**
 * @file Constantes de domínio do iFood e contratos (tipos) compartilhados.
 *
 * Centralizar o conhecimento específico do alvo (endpoints, CDN, nomes de
 * campos, padrões de bloqueio) em um único módulo dá um ponto único de ajuste
 * quando a estrutura da API/HTML do iFood mudar — que é uma questão de "quando",
 * não "se", por ser uma API interna sem contrato público.
 */

/** Base do CDN de imagens de itens do catálogo iFood (para paths relativos). */
export const IFOOD_IMAGE_CDN = 'https://static-images.ifood.com.br/image/upload/t_high/pratos/';

/** Endpoint interno (site-api) que devolve um item de catálogo por id. */
export const ifoodItemApiUrl = (merchantId, itemId) =>
  `https://www.ifood.com.br/site-api/v1/merchants/restaurant/${merchantId}/items/${itemId}`;

/** Preço em reais no texto livre: `R$ 1.234,56`. */
export const PRICE_RE = /R\$\s?\d{1,3}(?:\.\d{3})*,\d{2}/g;

/** UUID (36 chars) — usado para extrair merchantId/itemId de URLs. */
export const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/** Conteúdo que sinaliza bloqueio/desafio anti-bot na resposta. */
export const BLOCK_PATTERNS =
  /px-captcha|access denied|blockScript|Um momento|Just a moment|Verificando se voc|Acesso negado|unusual traffic|cf-error/i;

/**
 * Nomes de campo de preço no catálogo iFood. A estrutura difere entre
 * mercado e restaurante, então testamos ambas as convenções:
 *  - mercado:     unitPrice = preço cheio, promotionalPrice = com desconto
 *  - restaurante: originalPrice = preço cheio, unitPrice/price = atual
 */
export const PRICE_FIELDS = {
  original: ['originalPrice', 'unitOriginalPrice', 'listPrice', 'unitMinPrice'],
  current: ['unitPrice', 'price', 'minPrice', 'value', 'sellingPrice'],
  promo: ['promotionalPrice', 'minPromotionalPrice', 'minimumPromotionalPrice', 'discountPrice'],
};

/** Campos candidatos a id ao varrer o JSON em busca do item alvo. */
export const ITEM_ID_FIELDS = ['id', 'uuid', 'code', 'itemId'];

/** Campos candidatos a título do item. */
export const TITLE_FIELDS = ['name', 'description', 'title'];

/** Campos candidatos a imagem do item. */
export const IMAGE_FIELDS = ['logoUrl', 'imageUrl', 'image'];

/** Colunas da saída — schema da seção 4 do case. */
export const OUTPUT_FIELDS = [
  'title',
  'normal_price',
  'discount_price',
  'product_url',
  'image_url',
  'status',
  'error_message',
];

/* ------------------------------------------------------------------ *
 * Contratos compartilhados (JSDoc). Em JS puro, typedefs documentam   *
 * as fronteiras entre camadas e habilitam autocompletar no editor.    *
 * ------------------------------------------------------------------ */

/**
 * @typedef {Object} DomSignals
 * @property {?string} title
 * @property {?string} image
 * @property {string[]} prices    Preços já normalizados ("12.50").
 * @property {boolean} [captcha]
 */

/**
 * @typedef {Object} Signals  Dados brutos coletados de uma página, pré-parsing.
 * @property {string[]} apiBodies  Corpos JSON da site-api (ou JSON embutido).
 * @property {Object[]} jsonLd     Objetos JSON-LD (schema.org) da página.
 * @property {?DomSignals} dom     Sinais extraídos do DOM/HTML.
 */

/**
 * @typedef {Object} Product  Resultado do parsing (campos do produto).
 * @property {?string} title
 * @property {?string} normal_price
 * @property {?string} discount_price
 * @property {?string} image_url
 * @property {'site-api'|'json-ld'|'dom'} _source  Origem da extração.
 */

/**
 * @typedef {Object} FetchResult  Contrato comum de todo fetcher.
 * @property {Signals} signals
 * @property {boolean} blocked      Bloqueio anti-bot/temporário → elegível a retry.
 * @property {?number} httpStatus
 * @property {boolean} [authError]  Falha de crédito/credencial → aborta execução.
 */

/**
 * @typedef {Object} ProductRecord  Linha de saída (schema do case, seção 4).
 * @property {?string} title
 * @property {?string} normal_price
 * @property {?string} discount_price
 * @property {string} product_url
 * @property {?string} image_url
 * @property {'success'|'error'} status
 * @property {?string} error_message
 */
