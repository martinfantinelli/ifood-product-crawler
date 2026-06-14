import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatPrice,
  itemIdFromUrl,
  extractFromApiBodies,
  extractFromJsonLd,
  extractFromDom,
  extractProduct,
} from '../src/parser/extract.js';

const ITEM = 'c2296a33-6a72-415b-888b-9c9ed1b5b5fd';
const URL = `https://www.ifood.com.br/delivery/x/merchant/abc?item=${ITEM}`;

test('formatPrice formata reais e centavos', () => {
  assert.equal(formatPrice(39.9), 'R$ 39,90');
  assert.equal(formatPrice(2990), 'R$ 29,90'); // centavos
  assert.equal(formatPrice('12.5'), 'R$ 12,50');
  assert.equal(formatPrice(0), null);
  assert.equal(formatPrice(null), null);
});

test('itemIdFromUrl extrai o uuid do parâmetro item', () => {
  assert.equal(itemIdFromUrl(URL), ITEM);
  assert.equal(itemIdFromUrl('http://x.com'), null);
});

test('extractFromApiBodies acha item aninhado e detecta desconto', () => {
  const body = JSON.stringify({
    data: {
      menu: [
        { id: 'outro', name: 'X', unitPrice: 10 },
        { id: ITEM, name: 'Combo X-Burger', originalPrice: 39.9, unitPrice: 29.9, logoUrl: 'foo.png' },
      ],
    },
  });
  const r = extractFromApiBodies([body], ITEM);
  assert.equal(r.title, 'Combo X-Burger');
  assert.equal(r.normal_price, 'R$ 39,90');
  assert.equal(r.discount_price, 'R$ 29,90');
  assert.match(r.image_url, /foo\.png$/);
  assert.equal(r._source, 'site-api');
});

test('extractFromApiBodies sem desconto deixa discount nulo', () => {
  const body = JSON.stringify({ id: ITEM, name: 'Suco', unitPrice: 12.5 });
  const r = extractFromApiBodies([body], ITEM);
  assert.equal(r.normal_price, 'R$ 12,50');
  assert.equal(r.discount_price, null);
});

test('extractFromApiBodies: item de mercado iFood (description/unitPrice/promotionalPrice)', () => {
  // formato real da site-api: /merchants/restaurant/{id}/items/{itemId}
  const body = JSON.stringify({
    code: '00',
    data: {
      menu: [
        {
          name: '',
          itens: [
            {
              id: ITEM,
              code: ITEM,
              description: 'Pastilha Adesiva Sanitária Pinho Harpic 5un',
              details: 'Embalagem 5un',
              logoUrl: '820af392/202512201302_ao0.jpeg',
              unitPrice: 17.12,
              promotionalPrice: 14.55,
            },
          ],
        },
      ],
    },
  });
  const r = extractFromApiBodies([body], ITEM);
  assert.equal(r.title, 'Pastilha Adesiva Sanitária Pinho Harpic 5un');
  assert.equal(r.normal_price, 'R$ 17,12');
  assert.equal(r.discount_price, 'R$ 14,55');
  assert.match(r.image_url, /820af392\/202512201302_ao0\.jpeg$/);
});

test('extractFromApiBodies: item de mercado sem promoção → discount nulo', () => {
  const body = JSON.stringify({ data: { menu: [{ itens: [{ id: ITEM, description: 'Ajax 1l', unitPrice: 14.8 }] }] } });
  const r = extractFromApiBodies([body], ITEM);
  assert.equal(r.title, 'Ajax 1l');
  assert.equal(r.normal_price, 'R$ 14,80');
  assert.equal(r.discount_price, null);
});

test('extractFromJsonLd lê schema.org/Product', () => {
  const r = extractFromJsonLd([
    { '@type': 'Product', name: 'Pizza', image: 'p.jpg', offers: { price: '49.90' } },
  ]);
  assert.equal(r.title, 'Pizza');
  assert.equal(r.normal_price, 'R$ 49,90');
  assert.equal(r._source, 'json-ld');
});

test('extractFromDom deriva normal/desconto dos preços do texto', () => {
  const r = extractFromDom({ title: 'Item', prices: ['29.90', '39.90'], image: 'i.png' });
  assert.equal(r.normal_price, 'R$ 39,90');
  assert.equal(r.discount_price, 'R$ 29,90');
});

test('extractProduct prioriza site-api sobre DOM', () => {
  const signals = {
    apiBodies: [JSON.stringify({ id: ITEM, name: 'API Item', unitPrice: 5 })],
    jsonLd: [],
    dom: { title: 'DOM Item', prices: ['99.00'] },
  };
  const r = extractProduct(signals, URL);
  assert.equal(r.title, 'API Item');
  assert.equal(r._source, 'site-api');
});

test('extractProduct retorna null quando não há nada', () => {
  assert.equal(extractProduct({ apiBodies: [], jsonLd: [], dom: null }, URL), null);
});
