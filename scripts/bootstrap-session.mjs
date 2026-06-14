/**
 * Bootstrap de sessão (uma única vez por máquina).
 *
 * Abre uma janela real do Chrome num perfil persistente e navega até uma
 * URL do iFood. O Cloudflare exibe o desafio "Um momento…"; o operador o
 * resolve manualmente UMA vez. O cookie de liberação (cf_clearance) fica
 * salvo no perfil (USER_DATA_DIR) e passa a ser reutilizado pela coleta
 * automatizada, sem precisar resolver de novo enquanto a sessão for válida.
 *
 * Uso:  node scripts/bootstrap-session.mjs [url]
 */
import { chromium } from 'playwright';
import config from '../src/config.js';

const url = process.argv[2] || 'https://www.ifood.com.br/';
const isChallenge = (t) => /momento|moment|Verificando|Checking|Attention/i.test(t || '');

const ctx = await chromium.launchPersistentContext(config.userDataDir, {
  headless: false,
  channel: config.channel === 'chrome' ? 'chrome' : undefined,
  viewport: config.viewport,
  locale: config.locale,
  timezoneId: config.timezone,
  args: ['--disable-blink-features=AutomationControlled'],
  ignoreDefaultArgs: ['--enable-automation'],
});

const page = ctx.pages()[0] || (await ctx.newPage());
console.log(`\n[bootstrap] Abrindo: ${url}`);
console.log('[bootstrap] Se aparecer "Um momento…", resolva o desafio na janela. Aguardando até 5 min...\n');

await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch((e) => console.log('goto:', e.message));

let ok = false;
for (let i = 0; i < 150; i++) {
  await page.waitForTimeout(2000);
  const title = await page.title().catch(() => '');
  const cf = (await ctx.cookies()).find((c) => c.name === 'cf_clearance');
  if (!isChallenge(title) && title) {
    console.log(`[bootstrap] ✅ Página liberada! título="${title}" cf_clearance=${cf ? 'sim' : 'não'}`);
    ok = true;
    break;
  }
  if (i % 5 === 0) console.log(`[bootstrap] aguardando... título="${title}" cf_clearance=${cf ? 'sim' : 'não'}`);
}

if (ok) {
  await page.waitForTimeout(2000); // garante persistência dos cookies
  console.log('[bootstrap] Sessão salva em', config.userDataDir);
} else {
  console.log('[bootstrap] ⚠️  Não foi liberado no tempo. Cloudflare pode estar bloqueando este ambiente.');
}
await ctx.close();
process.exit(ok ? 0 : 1);
