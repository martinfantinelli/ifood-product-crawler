import 'dotenv/config';
import path from 'node:path';

const root = process.cwd();

function num(name, def) {
  const v = process.env[name];
  if (v === undefined || v === '') return def;
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

function bool(name, def) {
  const v = process.env[name];
  if (v === undefined || v === '') return def;
  return /^(1|true|yes|on)$/i.test(v);
}

function str(name, def) {
  const v = process.env[name];
  return v === undefined || v === '' ? def : v;
}

/**
 * Configuração central da aplicação. Tudo vem de variáveis de ambiente
 * (ver .env.example) com defaults seguros — nada é hardcoded no fluxo.
 */
export const config = {
  // Entrada / saída
  inputFile: str('INPUT_FILE', path.join(root, 'data', 'input', 'urls.csv')),
  outputDir: str('OUTPUT_DIR', path.join(root, 'data', 'output')),
  outputBasename: str('OUTPUT_BASENAME', 'products_output'),
  checkpointFile: str('CHECKPOINT_FILE', path.join(root, 'data', 'output', 'checkpoint.json')),

  // Concorrência e ritmo
  concurrency: num('CONCURRENCY', 4),
  rateLimitMs: num('RATE_LIMIT_MS', 800), // intervalo mínimo entre navegações por worker
  jitterMs: num('JITTER_MS', 600), // jitter aleatório somado ao rate limit

  // Resiliência
  maxRetries: num('MAX_RETRIES', 3),
  retryBaseMs: num('RETRY_BASE_MS', 1500), // backoff exponencial: base * 2^tentativa
  navTimeoutMs: num('NAV_TIMEOUT_MS', 45000),
  settleMs: num('SETTLE_MS', 6000), // tempo de espera pós-load para XHR/render

  // Fetcher: como as páginas são buscadas.
  //  'browser'   -> pool de browsers Playwright (funciona em redes sem bloqueio)
  //  'unblocker' -> serviço de scraping (ScraperAPI/ZenRows/ScrapingBee) que
  //                 resolve Cloudflare + proxy residencial BR — caminho p/ 95%
  fetcher: str('FETCHER', 'browser'),
  unblockerProvider: str('UNBLOCKER_PROVIDER', 'scraperapi'),
  unblockerApiKey: str('UNBLOCKER_API_KEY', ''),
  unblockerMode: str('UNBLOCKER_MODE', 'api'), // 'api' = chama site-api do iFood; 'page' = renderiza a página

  // Modo batch (FETCHER=ifood-batch): 1 requisição por LOJA em vez de 1 por item.
  // Preencha IFOOD_BATCH_URL com o endpoint exato capturado no DevTools, usando
  // os placeholders {merchantId}, {itemIds} e/ou {page}. Exemplos:
  //   .../merchants/{merchantId}/catalog-items?ids={itemIds}     (batch por ids — ideal)
  //   .../merchants/{merchantId}/catalog?page={page}             (browse paginado)
  ifoodBatchUrl: str('IFOOD_BATCH_URL', ''),
  ifoodBatchChunk: num('IFOOD_BATCH_CHUNK', 50), // qtd de itemIds por requisição (modo {itemIds})
  ifoodBatchMaxPages: num('IFOOD_BATCH_MAX_PAGES', 1), // páginas a buscar (modo {page})

  // Browser
  headless: bool('HEADLESS', true),
  channel: str('BROWSER_CHANNEL', 'chromium'), // 'chrome' usa o Chrome instalado
  userDataDir: str('USER_DATA_DIR', path.join(root, 'data', 'chrome-profile')),
  persistentProfile: bool('PERSISTENT_PROFILE', true), // reusa sessão (cf_clearance) entre execuções
  locale: 'pt-BR',
  timezone: 'America/Sao_Paulo',
  viewport: { width: 1366, height: 900 },
  warmupUrl: 'https://www.ifood.com.br/',
  recycleContextEvery: num('RECYCLE_CONTEXT_EVERY', 40), // recicla contexto a cada N páginas

  // Execução
  limit: num('LIMIT', 0), // 0 = todas as URLs; >0 = processa só as N primeiras (debug)
  resume: bool('RESUME', true), // pula URLs já concluídas no checkpoint
  logLevel: str('LOG_LEVEL', 'info'),
};

export default config;
