/**
 * @file Primitivas de concorrência e resiliência: pool de workers e retry com
 * backoff. Genéricas (não conhecem o domínio iFood) — daí serem reutilizáveis.
 */

/** Promessa que resolve após `ms` milissegundos. */
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Backoff exponencial (base · 2^tentativa) com jitter para evitar thundering herd. */
const backoff = (baseMs, attempt) => baseMs * 2 ** attempt + Math.floor(Math.random() * baseMs);

/**
 * Executa `handler` sobre `items` com concorrência fixa. Cada worker consome a
 * fila em sequência e respeita um intervalo mínimo (rate limit + jitter) entre
 * tarefas, para não sobrecarregar o site alvo.
 *
 * @template T
 * @param {T[]} items
 * @param {(item: T, ctx: { workerId: number, index: number }) => Promise<void>} handler
 * @param {{ concurrency?: number, rateLimitMs?: number, jitterMs?: number }} [opts]
 */
export async function runPool(items, handler, opts = {}) {
  const { concurrency = 4, rateLimitMs = 0, jitterMs = 0 } = opts;
  let cursor = 0;

  const worker = async (workerId) => {
    for (let index = cursor++; index < items.length; index = cursor++) {
      await handler(items[index], { workerId, index });
      if (rateLimitMs || jitterMs) await sleep(rateLimitMs + Math.floor(Math.random() * jitterMs));
    }
  };

  const size = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: size }, (_, i) => worker(i)));
}

/**
 * Executa `fn(attempt)` com retry e backoff exponencial. Retenta quando `fn`
 * lança ou retorna `{ retryable: true }` (soft-fail, ex.: bloqueio temporário).
 *
 * @template R
 * @param {(attempt: number) => Promise<R>} fn
 * @param {{ maxRetries: number, baseMs: number, onRetry?: (attempt: number, reason: string) => void }} opts
 * @returns {Promise<R>}
 */
export async function withRetry(fn, { maxRetries, baseMs, onRetry } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const result = await fn(attempt);
      if (result?.retryable && attempt < maxRetries) {
        onRetry?.(attempt, result.reason);
        await sleep(backoff(baseMs, attempt));
        continue;
      }
      return result;
    } catch (err) {
      lastErr = err;
      if (attempt >= maxRetries) break;
      onRetry?.(attempt, err.message);
      await sleep(backoff(baseMs, attempt));
    }
  }
  if (lastErr) throw lastErr;
}

export default runPool;
