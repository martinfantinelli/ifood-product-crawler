/**
 * @file Ponto de entrada e orquestração do crawler.
 *
 * Liga as camadas — entrada → fila/workers → fetcher → parsing → persistência —
 * mantendo cada responsabilidade isolada em seu módulo. Este arquivo só coordena
 * o fluxo, lida com retomada/checkpoint, sinais de shutdown e o relatório final.
 */
import fs from 'node:fs';
import path from 'node:path';
import config from './config.js';
import logger from './logger.js';
import { readUrls } from './io/input.js';
import { writeOutputs } from './io/output.js';
import { Checkpoint } from './io/checkpoint.js';
import { Metrics } from './core/metrics.js';
import { runPool, withRetry } from './core/queue.js';
import { createFetcher } from './crawler/fetcher.js';
import { extractProduct } from './parser/extract.js';

const NOT_PROCESSED = 'não processada';

/**
 * Monta uma linha de saída no schema do case (seção 4).
 * @returns {import('./constants.js').ProductRecord & { _source?: string }}
 */
function toRecord(url, product, status, errorMessage) {
  return {
    title: product?.title ?? null,
    normal_price: product?.normal_price ?? null,
    discount_price: product?.discount_price ?? null,
    product_url: url,
    image_url: product?.image_url ?? null,
    status,
    error_message: errorMessage ?? null,
    _source: product?._source, // marcador interno (removido na escrita)
  };
}

/**
 * Processa uma única URL: busca (com retry/backoff) e extrai o produto.
 * @returns {Promise<?import('./constants.js').ProductRecord>} `null` se não
 *   processada (crédito esgotado) — nesse caso a URL fica pendente.
 */
async function crawlUrl(url, fetcher, metrics, ctx, runState) {
  let result;
  try {
    result = await withRetry(
      async (attempt) => {
        if (attempt > 0) metrics.recordRetry();
        const { signals, blocked, httpStatus, authError } = await fetcher.fetch(url, ctx.workerId);

        if (authError) {
          runState.aborted = true; // crédito/credencial → interrompe a execução
          return { authError: true };
        }
        if (blocked) {
          return { retryable: true, reason: `bloqueio anti-bot (status ${httpStatus})` };
        }

        const product = extractProduct(signals, url);
        if (!product || (!product.title && !product.normal_price)) {
          // Resposta OK, porém sem dados = loja fechada / item removido. Não é
          // transitório → não faz retry (evita gastar crédito do unblocker à toa).
          return { reason: 'produto indisponível (loja fechada ou item removido)' };
        }
        return { product };
      },
      {
        maxRetries: config.maxRetries,
        baseMs: config.retryBaseMs,
        onRetry: (attempt, reason) => logger.warn({ url, attempt: attempt + 1, reason }, 'retry'),
      }
    );
  } catch (err) {
    // Rede social de segurança: qualquer exceção inesperada (ex.: timeout do
    // browser após esgotar retries) isola a URL como erro — NUNCA derruba o run.
    metrics.recordError();
    logger.error({ url, err: err.message }, 'error');
    return toRecord(url, null, 'error', `falha inesperada: ${err.message}`);
  }

  if (result?.authError) return null;

  if (result?.product) {
    metrics.recordSuccess(result.product._source);
    logger.info({ url, source: result.product._source, title: result.product.title }, 'success');
    return toRecord(url, result.product, 'success', null);
  }

  metrics.recordError();
  const reason = result?.reason || 'Produto indisponível ou página não carregada';
  logger.error({ url, reason }, 'error');
  return toRecord(url, null, 'error', reason);
}

/** Filtra URLs já concluídas com sucesso (retomada), contabilizando-as. */
function loadPending(urls, checkpoint, metrics) {
  if (!config.resume) return urls;
  return urls.filter((u) => {
    if (!checkpoint.isSuccess(u)) return true;
    metrics.recordSkip();
    metrics.recordSuccess(checkpoint.get(u)?._source);
    return false;
  });
}

/** Salva o progresso parcial e fecha recursos ao receber Ctrl-C / SIGTERM. */
function installShutdownHandlers(save, fetcher) {
  let shuttingDown = false;
  const onSignal = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.warn('interrupção recebida — salvando progresso parcial');
    save();
    await fetcher.close().catch(() => {});
    process.exit(130);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
}

/** Monta o resumo/evidência da execução a partir das métricas e dos registros. */
function buildEvidence(metrics, records, aborted) {
  const s = metrics.summary();
  const pending = records.filter((r) => r.error_message === NOT_PROCESSED).length;
  return {
    'URLs na lista': s.total,
    'URLs processadas': s.processed,
    Sucessos: s.success,
    'Falhas (indisponível/erro)': s.error,
    'Não processadas (pendentes)': pending,
    'Taxa de sucesso (sobre processadas)': `${s.successRate}%`,
    'Tempo total de execução': s.elapsedHuman,
    Retentativas: s.retries,
    'Reaproveitadas (retomada)': s.skipped,
    'Fontes de extração': s.bySource,
    ...(aborted ? { 'Interrompido por': 'créditos do unblocker esgotados' } : {}),
  };
}

function printSummary(evidence) {
  // eslint-disable-next-line no-console
  console.log('\n===== RESUMO DA EXECUÇÃO =====');
  for (const [k, v] of Object.entries(evidence)) {
    // eslint-disable-next-line no-console
    console.log(`${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`);
  }
}

/** Cópia da config segura para log (oculta segredos). */
function safeConfig() {
  const { unblockerApiKey, viewport, ...rest } = config;
  return { ...rest, unblockerApiKey: unblockerApiKey ? '***' : '' };
}

async function main() {
  logger.info({ config: safeConfig() }, 'iniciando crawler');

  let urls = readUrls(config.inputFile);
  if (config.limit > 0) urls = urls.slice(0, config.limit);
  logger.info({ count: urls.length, input: config.inputFile }, 'URLs carregadas');

  const checkpoint = new Checkpoint(config.checkpointFile);
  const metrics = new Metrics();
  metrics.total = urls.length;

  const pending = loadPending(urls, checkpoint, metrics);
  logger.info({ pending: pending.length, skipped: metrics.skipped }, 'após retomada');

  const fetcher = createFetcher(logger);
  await fetcher.init(pending); // ifood-batch agrupa as URLs por loja aqui
  logger.info({ fetcher: config.fetcher }, 'fetcher inicializado');

  let sinceSave = 0;
  const save = () => {
    try {
      checkpoint.save();
    } catch (err) {
      logger.warn({ err: err.message }, 'falha ao salvar checkpoint');
    }
  };
  installShutdownHandlers(save, fetcher);

  const runState = { aborted: false };
  try {
    await runPool(
      pending,
      async (url, ctx) => {
        if (runState.aborted) return; // crédito esgotado → não tenta os demais
        const record = await crawlUrl(url, fetcher, metrics, ctx, runState);
        if (!record) return; // pendente (sem crédito)
        checkpoint.set(url, record);
        if (++sinceSave >= 10) {
          sinceSave = 0;
          save();
        }
        const done = metrics.processed + metrics.skipped;
        if (done % 25 === 0) {
          logger.info(
            { done, total: urls.length, rate: `${(metrics.successRate * 100).toFixed(1)}%` },
            'progresso'
          );
        }
      },
      { concurrency: config.concurrency, rateLimitMs: config.rateLimitMs, jitterMs: config.jitterMs }
    );
  } finally {
    save();
    await fetcher.close().catch(() => {});
  }

  if (runState.aborted) {
    logger.warn(
      'execução interrompida: créditos do unblocker esgotados — itens restantes ficam pendentes no checkpoint (rode novamente para retomar)'
    );
  }

  // Saída final na ordem original; URLs não alcançadas viram "não processada".
  const records = urls.map((u) => checkpoint.get(u) || toRecord(u, null, 'error', NOT_PROCESSED));
  const outputs = writeOutputs(
    records.map(({ _source, ...r }) => r),
    { outputDir: config.outputDir, basename: config.outputBasename }
  );

  const evidence = buildEvidence(metrics, records, runState.aborted);
  fs.writeFileSync(path.join(config.outputDir, 'summary.json'), JSON.stringify(evidence, null, 2));

  logger.info({ outputs }, 'arquivos de saída gerados');
  logger.info(evidence, 'RESUMO DA EXECUÇÃO');
  printSummary(evidence);
}

main().catch((err) => {
  logger.error({ err: err.message, stack: err.stack }, 'erro fatal');
  process.exit(1);
});
