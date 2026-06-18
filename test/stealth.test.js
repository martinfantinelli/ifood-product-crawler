import { test } from 'node:test';
import assert from 'node:assert/strict';

// Configura ANTES de importar (config lê env no import).
process.env.FETCHER = 'stealth';
process.env.STEALTH_PROXIES =
  'http://user:p%40ss@proxy1.example.com:8080, http://proxy2.example.com:3128';

const { default: config } = await import('../src/config.js');
const { StealthFetcher } = await import('../src/crawler/stealthFetcher.js');
const { extractProduct } = await import('../src/parser/extract.js');

const noop = { info() {}, warn() {}, error() {} };
const M1 = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const M2 = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
const urlOf = (m) => `https://www.ifood.com.br/delivery/x/loja/${m}?item=11111111-1111-1111-1111-111111111111`;

test('config: STEALTH_PROXIES vira lista de {host,port,username,password}', () => {
  assert.equal(config.stealthProxies.length, 2);
  assert.deepEqual(config.stealthProxies[0], {
    host: 'proxy1.example.com',
    port: 8080,
    username: 'user',
    password: 'p@ss', // %40 decodificado
  });
  assert.deepEqual(config.stealthProxies[1], { host: 'proxy2.example.com', port: 3128 });
});

test('rotação sticky: mesmo merchant não rotaciona; trocar de loja rotaciona o IP', async () => {
  const f = new StealthFetcher(noop);
  f.proxies = config.stealthProxies;
  let launches = 0;
  let warmups = 0;
  f._launch = async () => {
    launches += 1;
    f.proxyIdx = (f.proxyIdx + 1) % f.proxies.length;
  };
  f._warmup = async () => {
    warmups += 1;
  };
  await f._launch(); // init() inicial
  assert.equal(launches, 1);

  await f._ensureSessionFor(M1); // 1ª loja: assume a sessão atual, sem relaunch
  await f._ensureSessionFor(M1); // mesma loja: nada
  assert.equal(launches, 1);

  await f._ensureSessionFor(M2); // troca de loja + pool>1 → rotaciona (novo IP)
  assert.equal(launches, 2);
  assert.equal(f.proxyIdx, 1); // avançou no pool
});

test('fetch() serializa chamadas no contexto único (mutex)', async () => {
  const f = new StealthFetcher(noop);
  const order = [];
  // _fetchOne simulado: a 1ª demora mais que a 2ª; mesmo assim deve terminar antes.
  f._fetchOne = async (url) => {
    order.push('start:' + url);
    await new Promise((r) => setTimeout(r, url === 'A' ? 40 : 5));
    order.push('end:' + url);
    return { signals: { apiBodies: [], jsonLd: [], dom: null }, blocked: false, httpStatus: 200 };
  };
  await Promise.all([f.fetch('A'), f.fetch('B')]);
  // B só começa depois de A terminar → serialização real.
  assert.deepEqual(order, ['start:A', 'end:A', 'start:B', 'end:B']);
});

test('uma chamada que rejeita não trava a corrente (próxima ainda roda)', async () => {
  const f = new StealthFetcher(noop);
  let ran = false;
  f._fetchOne = async (url) => {
    if (url === 'boom') throw new Error('falhou');
    ran = true;
    return { signals: { apiBodies: [], jsonLd: [], dom: null }, blocked: false, httpStatus: 200 };
  };
  await assert.rejects(() => f.fetch('boom'));
  await f.fetch('ok');
  assert.equal(ran, true);
});

test('cache por loja: item presente no catálogo é resolvido SEM navegar', async () => {
  const f = new StealthFetcher(noop);
  f._ensureSessionFor = async () => {};
  let navs = 0;
  f._navigate = async () => {
    navs += 1;
    return { bodies: [], dom: null, blocked: false, httpStatus: 200 };
  };
  const itemId = '11111111-1111-1111-1111-111111111111';
  const catalogo = JSON.stringify({
    data: { menu: [{ itens: [{ id: itemId, description: 'Arroz 5kg', unitPrice: 25.9 }] }] },
  });
  f.cache.set(M1, [catalogo]);

  const r = await f._fetchOne(urlOf(M1));
  assert.equal(navs, 0); // resolveu do cache, sem nova navegação
  assert.equal(r.blocked, false);
  const p = extractProduct(r.signals, urlOf(M1));
  assert.equal(p.title, 'Arroz 5kg');
  assert.equal(p.normal_price, 'R$ 25,90');
});

test('cache miss: navega uma vez e popula o cache da loja', async () => {
  const f = new StealthFetcher(noop);
  f._ensureSessionFor = async () => {};
  const itemId = '11111111-1111-1111-1111-111111111111';
  const itemBody = JSON.stringify({
    data: { menu: [{ itens: [{ id: itemId, description: 'Feijão 1kg', unitPrice: 8.5, promotionalPrice: 6.9 }] }] },
  });
  let navs = 0;
  f._navigate = async () => {
    navs += 1;
    return { bodies: [itemBody], dom: null, blocked: false, httpStatus: 200 };
  };

  const r = await f._fetchOne(urlOf(M1));
  assert.equal(navs, 1);
  assert.equal(f.cache.get(M1).length, 1); // catálogo da loja cacheado
  const p = extractProduct(r.signals, urlOf(M1));
  assert.equal(p.discount_price, 'R$ 6,90');
});

test('fallback de DOM (título+preços+imagem) é parseado pelo extractProduct', () => {
  // Sinais como o stealthFetcher produz quando o preço vem do DOM/og (PX no XHR).
  const signals = {
    apiBodies: [],
    jsonLd: [],
    dom: { title: 'Leite Integral 1L', image: 'https://x/leite.png', prices: ['5.49', '4.29'], captcha: false },
  };
  const p = extractProduct(signals, 'https://www.ifood.com.br/delivery/x/l/m?item=i');
  assert.equal(p.title, 'Leite Integral 1L');
  assert.equal(p.normal_price, 'R$ 5,49'); // maior = preço cheio
  assert.equal(p.discount_price, 'R$ 4,29'); // menor = desconto
  assert.equal(p._source, 'dom');
});
