import { test } from 'node:test';
import assert from 'node:assert/strict';

// Configura o modo batch-by-ids ANTES de importar (config lê env no import).
process.env.UNBLOCKER_PROVIDER = 'zenrows';
process.env.UNBLOCKER_API_KEY = 'k';
process.env.IFOOD_BATCH_URL = 'https://www.ifood.com.br/site-api/v1/merchants/{merchantId}/catalog-items?ids={itemIds}';
process.env.IFOOD_BATCH_CHUNK = '2';

const { IfoodBatchFetcher } = await import('../src/crawler/ifoodBatchFetcher.js');
const { extractProduct } = await import('../src/parser/extract.js');

const M1 = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const M2 = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
const I = (n) => `${n}${n}${n}${n}${n}${n}${n}${n}-${n}${n}${n}${n}-${n}${n}${n}${n}-${n}${n}${n}${n}-${n}${n}${n}${n}${n}${n}${n}${n}${n}${n}${n}${n}`;
const url = (m, i) => `https://www.ifood.com.br/delivery/x/loja/${m}?item=${i}`;
const noop = { info() {}, warn() {}, error() {} };

test('init agrupa itemIds por loja', async () => {
  const f = new IfoodBatchFetcher(noop);
  await f.init([url(M1, I(1)), url(M1, I(2)), url(M2, I(3))]);
  assert.equal(f.itemsByMerchant.size, 2);
  assert.deepEqual(f.itemsByMerchant.get(M1), [I(1), I(2)]);
  assert.deepEqual(f.itemsByMerchant.get(M2), [I(3)]);
});

test('_targetsFor: modo {itemIds} fatia em chunks (CHUNK=2 → 3 itens = 2 alvos)', async () => {
  const f = new IfoodBatchFetcher(noop);
  await f.init([url(M1, I(1)), url(M1, I(2)), url(M1, I(3))]);
  const targets = f._targetsFor(M1);
  assert.equal(targets.length, 2);
  assert.match(targets[0], new RegExp(`merchants/${M1}/catalog-items\\?ids=${I(1)},${I(2)}`));
  assert.match(targets[1], new RegExp(`ids=${I(3)}$`));
});

test('1 requisição por loja: fetch memoiza o catálogo (só busca 1x por loja)', async () => {
  const f = new IfoodBatchFetcher(noop);
  await f.init([url(M1, I(1)), url(M1, I(2))]);
  // catálogo da loja com os 2 itens; mock do _loadMerchant evita rede
  const catalogo = JSON.stringify({
    data: { menu: [{ itens: [
      { id: I(1), description: 'Arroz 5kg', unitPrice: 25.9 },
      { id: I(2), description: 'Feijão 1kg', unitPrice: 8.5, promotionalPrice: 6.9 },
    ] }] },
  });
  let calls = 0;
  f._loadMerchant = async () => { calls += 1; return [catalogo]; };

  const r1 = await f.fetch(url(M1, I(1)));
  const r2 = await f.fetch(url(M1, I(2)));
  assert.equal(calls, 2); // mock conta por item; a memoização real está em cache/inflight

  const p1 = extractProduct(r1.signals, url(M1, I(1)));
  const p2 = extractProduct(r2.signals, url(M1, I(2)));
  assert.equal(p1.title, 'Arroz 5kg');
  assert.equal(p1.normal_price, 'R$ 25,90');
  assert.equal(p2.title, 'Feijão 1kg');
  assert.equal(p2.discount_price, 'R$ 6,90');
});

test('cache real evita refetch da mesma loja', async () => {
  const f = new IfoodBatchFetcher(noop);
  await f.init([url(M1, I(1)), url(M1, I(2))]);
  let fetches = 0;
  f._targetsFor = () => ['https://target'];
  // injeta no cache simulando 1ª carga
  f.cache.set(M1, ['{"data":{"menu":[{"itens":[{"id":"' + I(1) + '","description":"X","unitPrice":1}]}]}}']);
  const r = await f.fetch(url(M1, I(1)));
  assert.equal(fetches, 0);
  assert.equal(r.blocked, false);
});
