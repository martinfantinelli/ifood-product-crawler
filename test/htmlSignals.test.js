import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractSignalsFromHtml } from '../src/crawler/htmlSignals.js';
import { extractProduct } from '../src/parser/extract.js';

const ITEM = '7c8e1d77-b8d9-40b8-a4b6-9f1893f1c2aa';
const URL = `https://www.ifood.com.br/delivery/x/m?item=${ITEM}`;

test('extrai JSON-LD do HTML', () => {
  const html = `<html><head>
    <script type="application/ld+json">{"@type":"Product","name":"Água 500ml","offers":{"price":"3.50"},"image":"a.jpg"}</script>
    </head><body></body></html>`;
  const s = extractSignalsFromHtml(html);
  assert.equal(s.jsonLd.length, 1);
  const p = extractProduct(s, URL);
  assert.equal(p.title, 'Água 500ml');
  assert.equal(p.normal_price, 'R$ 3,50');
});

test('extrai item de __NEXT_DATA__ embutido', () => {
  const data = { props: { pageProps: { item: { id: ITEM, name: 'Refri 2L', originalPrice: 9.9, unitPrice: 7.9 } } } };
  const html = `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script></body></html>`;
  const s = extractSignalsFromHtml(html);
  const p = extractProduct(s, URL);
  assert.equal(p.title, 'Refri 2L');
  assert.equal(p.normal_price, 'R$ 9,90');
  assert.equal(p.discount_price, 'R$ 7,90');
  assert.equal(p._source, 'site-api'); // busca profunda no JSON embutido
});

test('extrai og:title/og:image e preços do texto', () => {
  const html = `<html><head>
    <meta property="og:title" content="Pão Forma | iFood">
    <meta property="og:image" content="https://img/pao.jpg">
    </head><body><h1>Pão Forma</h1><span>R$ 8,90</span></body></html>`;
  const s = extractSignalsFromHtml(html);
  assert.equal(s.dom.image, 'https://img/pao.jpg');
  assert.deepEqual(s.dom.prices, ['8.90']);
  const p = extractProduct(s, URL);
  assert.equal(p.title, 'Pão Forma');
  assert.equal(p.normal_price, 'R$ 8,90');
});

test('detecta página de bloqueio Cloudflare', () => {
  const s = extractSignalsFromHtml('<html><head><title>Um momento…</title></head><body>Verificando se você é humano</body></html>');
  assert.equal(s.dom.captcha, true);
});
