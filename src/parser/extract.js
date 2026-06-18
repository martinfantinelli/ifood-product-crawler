/**
 * @file Camada de parsing — pura e sem dependência de browser.
 *
 * Recebe os {@link Signals} coletados pelo crawler e produz um {@link Product}.
 * A estratégia é uma cadeia de fallbacks em ordem de confiabilidade
 * (API → JSON-LD → DOM) e a busca pelo item é *profunda*: varre o JSON
 * recursivamente atrás do nó cujo id casa com o `?item=` da URL — assim,
 * variações de aninhamento/estrutura não quebram a extração.
 */

import {
  IFOOD_IMAGE_CDN,
  PRICE_FIELDS,
  ITEM_ID_FIELDS,
  TITLE_FIELDS,
  IMAGE_FIELDS,
} from '../constants.js';

/** Extrai o itemId (parâmetro `?item=`) de uma URL de produto. */
export function itemIdFromUrl(url) {
  try {
    return new URL(url).searchParams.get('item') || null;
  } catch {
    return null;
  }
}

/** Extrai o merchantId (UUID da loja) de uma URL pública de produto do iFood. */
export function merchantIdFromUrl(url) {
  const m = url.match(/\/([0-9a-f-]{36})\?/i) || url.match(/\/([0-9a-f-]{36})(?:[/?#]|$)/i);
  return m ? m[1] : null;
}

/**
 * Formata um número (em reais) como "R$ 39,90".
 * Heurística: inteiros grandes (>= 1000) são interpretados como centavos.
 */
export function formatPrice(value) {
  if (value == null) return null;
  let n = typeof value === 'string' ? Number(value.replace(',', '.')) : Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (Number.isInteger(n) && n >= 1000) n /= 100;
  return 'R$ ' + n.toFixed(2).replace('.', ',');
}

/** Converte um preço formatado ("R$ 12,50") em número comparável (12.5). */
function priceNumber(formatted) {
  if (!formatted) return Infinity;
  return Number(formatted.replace(/[^\d,]/g, '').replace(',', '.'));
}

/** Primeiro valor não-vazio/não-zero entre `keys` no objeto. */
function pick(node, keys) {
  for (const k of keys) {
    if (node[k] != null && node[k] !== 0) return node[k];
  }
  return null;
}

/** Há alguma chave numérica "*price*" no nó? (heurística p/ reconhecer um item). */
function hasPriceKey(node) {
  return Object.keys(node).some((k) => /price/i.test(k) && typeof node[k] === 'number');
}

/**
 * Busca em largura por um nó cujo id/uuid/code case com `itemId` e que pareça
 * um item de produto (tem título ou algum preço). Itera com pilha + Set de
 * visitados para evitar recursão profunda e ciclos.
 */
function findItemNode(root, itemId) {
  if (!itemId) return null;
  const target = itemId.toLowerCase();
  const stack = [root];
  const seen = new Set();
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object' || seen.has(node)) continue;
    seen.add(node);

    const id = pick(node, ITEM_ID_FIELDS);
    if (typeof id === 'string' && id.toLowerCase() === target) {
      if (pick(node, TITLE_FIELDS) || hasPriceKey(node)) return node;
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') stack.push(value);
    }
  }
  return null;
}

/** Deriva (preço cheio, preço com desconto) de um nó de item. */
function pricesFromNode(node) {
  if (!node || typeof node !== 'object') return { normal: null, discount: null };

  const original = formatPrice(pick(node, PRICE_FIELDS.original));
  const unit = formatPrice(pick(node, PRICE_FIELDS.current));
  const promo = formatPrice(pick(node, PRICE_FIELDS.promo));

  const normal = original || unit; // preço cheio
  let discount = null;
  if (promo && normal && priceNumber(promo) < priceNumber(normal)) {
    discount = promo; // desconto de mercado (promotionalPrice)
  } else if (original && unit && priceNumber(unit) < priceNumber(original)) {
    discount = unit; // desconto de restaurante (unit < original)
  }
  return { normal, discount };
}

/** Resolve a URL absoluta da imagem do item (prefixa o CDN em paths relativos). */
function imageFromNode(node) {
  if (!node || typeof node !== 'object') return null;
  const raw = pick(node, IMAGE_FIELDS) || node.images?.[0] || node.resources?.[0]?.fileName;
  if (!raw) return null;
  if (/^https?:\/\//.test(raw)) return raw;
  return IFOOD_IMAGE_CDN + String(raw).replace(/^\/+/, '');
}

/**
 * Camada 1 (mais confiável): item a partir dos corpos JSON da site-api.
 * @returns {?Product}
 */
export function extractFromApiBodies(bodies, itemId) {
  for (const body of bodies) {
    let json;
    try {
      json = typeof body === 'string' ? JSON.parse(body) : body;
    } catch {
      continue;
    }
    const node = findItemNode(json, itemId);
    if (!node) continue;

    const { normal, discount } = pricesFromNode(node);
    const title = pick(node, TITLE_FIELDS);
    if (title || normal) {
      return {
        title: title || null,
        normal_price: normal,
        discount_price: discount,
        image_url: imageFromNode(node),
        _source: 'site-api',
      };
    }
  }
  return null;
}

/**
 * Camada 2: JSON-LD (schema.org/Product) embutido na página.
 * @returns {?Product}
 */
export function extractFromJsonLd(jsonLdObjects) {
  for (const obj of jsonLdObjects) {
    const type = obj['@type'];
    const isProduct = type === 'Product' || (Array.isArray(type) && type.includes('Product'));
    if (!isProduct) continue;

    const offer = Array.isArray(obj.offers) ? obj.offers[0] : obj.offers;
    return {
      title: obj.name || null,
      normal_price: formatPrice(offer?.price),
      discount_price: null,
      image_url: (Array.isArray(obj.image) ? obj.image[0] : obj.image) || null,
      _source: 'json-ld',
    };
  }
  return null;
}

/**
 * Camada 3 (último recurso): título e preços achados no DOM/HTML.
 * Sem itemId disponível no texto, assume o menor preço como desconto e o maior
 * como preço cheio (padrão do iFood: preço riscado + preço promocional juntos).
 * @returns {?Product}
 */
export function extractFromDom(dom) {
  if (!dom) return null;
  const prices = (dom.prices || []).map(formatPrice).filter(Boolean);
  const sorted = [...new Set(prices)].sort((a, b) => priceNumber(a) - priceNumber(b));

  let normal = null;
  let discount = null;
  if (sorted.length >= 2) {
    [discount] = sorted;
    normal = sorted[sorted.length - 1];
  } else if (sorted.length === 1) {
    [normal] = sorted;
  }
  if (!dom.title && !normal) return null;

  return {
    title: dom.title || null,
    normal_price: normal,
    discount_price: discount,
    image_url: dom.image || null,
    _source: 'dom',
  };
}

/**
 * Orquestra os fallbacks e devolve o melhor {@link Product} disponível.
 * @param {Signals} signals
 * @param {string} url
 * @returns {?Product}
 */
export function extractProduct(signals, url) {
  const itemId = itemIdFromUrl(url);
  return (
    extractFromApiBodies(signals.apiBodies || [], itemId) ||
    extractFromJsonLd(signals.jsonLd || []) ||
    extractFromDom(signals.dom) ||
    null
  );
}

export default extractProduct;
