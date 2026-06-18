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
 * Converte "http://user:pass@host:port" ou "host:port" no formato do
 * puppeteer-real-browser ({ host, port, username?, password? }). Vazio → null.
 */
function parseProxy(raw) {
  if (!raw) return null;
  try {
    const u = new URL(/:\/\//.test(raw) ? raw : `http://${raw}`);
    return {
      host: u.hostname,
      port: Number(u.port) || 80,
      ...(u.username ? { username: decodeURIComponent(u.username) } : {}),
      ...(u.password ? { password: decodeURIComponent(u.password) } : {}),
    };
  } catch {
    return null;
  }
}

/** Lista de proxies (separada por vírgula/quebra de linha) → array (vazio = sem proxy). */
function parseProxyList(raw) {
  if (!raw) return [];
  return raw
    .split(/[\n,]+/)
    .map((s) => parseProxy(s.trim()))
    .filter(Boolean);
}

/**
 * Configuração central. Tudo vem de variáveis de ambiente (ver .env.example),
 * com defaults seguros — nada hardcoded no fluxo.
 */
export const config = {
  // Entrada / saída
  inputFile: str('INPUT_FILE', path.join(root, 'data', 'input', 'urls.csv')),
  outputDir: str('OUTPUT_DIR', path.join(root, 'data', 'output')),
  outputBasename: str('OUTPUT_BASENAME', 'products_output'),
  checkpointFile: str('CHECKPOINT_FILE', path.join(root, 'data', 'output', 'checkpoint.json')),

  // Concorrência e ritmo de acesso (não sobrecarregar o site alvo)
  concurrency: num('CONCURRENCY', 1), // o browser stealth serializa; mantenha 1
  rateLimitMs: num('RATE_LIMIT_MS', 800),
  jitterMs: num('JITTER_MS', 600),

  // Resiliência
  maxRetries: num('MAX_RETRIES', 3),
  retryBaseMs: num('RETRY_BASE_MS', 1500),
  navTimeoutMs: num('NAV_TIMEOUT_MS', 45000),
  settleMs: num('SETTLE_MS', 4000), // espera pós-load para XHR/render

  // Browser stealth (sempre headed — não há env de headless, para não colidir com
  // a leitura de process.env.HEADLESS feita pelo puppeteer-real-browser)
  warmupUrl: 'https://www.ifood.com.br/',
  // Pool de proxies residenciais/móveis (vetor decisivo do PerimeterX). Aceita
  // STEALTH_PROXIES (lista) ou STEALTH_PROXY (um só). Rotação sticky por loja.
  stealthProxies: parseProxyList(str('STEALTH_PROXIES', '') || str('STEALTH_PROXY', '')),

  // Execução
  limit: num('LIMIT', 0), // 0 = todas; >0 processa só as N primeiras (debug)
  resume: bool('RESUME', true), // pula URLs já concluídas no checkpoint
  logLevel: str('LOG_LEVEL', 'info'),
};

export default config;
