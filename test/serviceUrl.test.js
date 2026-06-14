import { test } from 'node:test';
import assert from 'node:assert/strict';

// env deve ser definido ANTES de importar o módulo que lê config.
process.env.UNBLOCKER_PROVIDER = 'zenrows';
process.env.UNBLOCKER_API_KEY = 'testkey';

const { unblockerServiceUrl, unwrapJson, stableSession, isAuthError, merchantIdFromUrl } =
  await import('../src/crawler/serviceUrl.js');

const MID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const IID = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

test('unblockerServiceUrl (zenrows) inclui js_render+premium+proxy br por padrão', () => {
  const u = unblockerServiceUrl('https://www.ifood.com.br/x');
  assert.match(u, /api\.zenrows\.com/);
  assert.match(u, /apikey=testkey/);
  assert.match(u, /js_render=true/);
  assert.match(u, /premium_proxy=true/);
  assert.match(u, /proxy_country=br/);
  assert.match(u, /url=https%3A%2F%2Fwww\.ifood\.com\.br%2Fx/);
});

test('unblockerServiceUrl: jsRender=false omite render e sessionId fixa o IP', () => {
  const u = unblockerServiceUrl('https://x', { jsRender: false, sessionId: 42 });
  assert.doesNotMatch(u, /js_render/);
  assert.match(u, /session_id=42/);
});

test('unwrapJson extrai JSON embrulhado em <pre> com entidades', () => {
  const html = '<html><body><pre>{&quot;code&quot;:&quot;00&quot;,&quot;data&quot;:{}}</pre></body></html>';
  assert.equal(unwrapJson(html), '{"code":"00","data":{}}');
  assert.equal(unwrapJson('lixo sem json'), null);
});

test('stableSession é determinístico por loja', () => {
  assert.equal(stableSession(MID), stableSession(MID));
  assert.notEqual(stableSession(MID), stableSession(IID));
});

test('isAuthError detecta esgotamento de crédito / auth', () => {
  assert.equal(isAuthError(402, ''), true);
  assert.equal(isAuthError(200, 'not enough credits'), true);
  assert.equal(isAuthError(200, '{"data":{}}'), false);
});

test('merchantIdFromUrl extrai o UUID da loja', () => {
  assert.equal(merchantIdFromUrl(`https://www.ifood.com.br/delivery/x/loja/${MID}?item=${IID}`), MID);
  assert.equal(merchantIdFromUrl('https://x.com/sem-uuid'), null);
});
