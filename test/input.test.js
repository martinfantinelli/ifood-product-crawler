import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readUrls } from '../src/io/input.js';

function tmp(name, content) {
  const p = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'in-')), name);
  fs.writeFileSync(p, content);
  return p;
}

const A = 'https://www.ifood.com.br/delivery/a?item=1';
const B = 'https://www.ifood.com.br/delivery/b?item=2';

test('CSV com cabeçalho e dedup', () => {
  const f = tmp('urls.csv', `url\n${A}\n${B}\n${A}\n\n`);
  assert.deepEqual(readUrls(f), [A, B]);
});

test('TXT uma url por linha', () => {
  const f = tmp('urls.txt', `${A}\n${B}`);
  assert.deepEqual(readUrls(f), [A, B]);
});

test('JSON array de strings e de objetos', () => {
  assert.deepEqual(readUrls(tmp('a.json', JSON.stringify([A, B]))), [A, B]);
  assert.deepEqual(readUrls(tmp('b.json', JSON.stringify([{ url: A }, { product_url: B }]))), [A, B]);
});

test('ignora linhas inválidas', () => {
  const f = tmp('urls.csv', `url\nnão-url\n${A}`);
  assert.deepEqual(readUrls(f), [A]);
});

test('arquivo inexistente lança erro', () => {
  assert.throws(() => readUrls('/nao/existe.csv'));
});
