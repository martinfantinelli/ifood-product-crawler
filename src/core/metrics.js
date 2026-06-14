/** Coletor de métricas da execução (contadores + tempo). */
export class Metrics {
  constructor() {
    this.total = 0;
    this.success = 0;
    this.error = 0;
    this.retries = 0;
    this.skipped = 0;
    this.bySource = {}; // contagem por fonte de extração (site-api/json-ld/dom)
    this.startedAt = Date.now();
  }

  recordSuccess(source) {
    this.success += 1;
    if (source) this.bySource[source] = (this.bySource[source] || 0) + 1;
  }

  recordError() {
    this.error += 1;
  }

  recordRetry() {
    this.retries += 1;
  }

  recordSkip() {
    this.skipped += 1;
  }

  get processed() {
    return this.success + this.error;
  }

  get successRate() {
    return this.processed === 0 ? 0 : this.success / this.processed;
  }

  get elapsedMs() {
    return Date.now() - this.startedAt;
  }

  summary() {
    const ms = this.elapsedMs;
    const min = Math.floor(ms / 60000);
    const sec = Math.round((ms % 60000) / 1000);
    return {
      total: this.total,
      processed: this.processed,
      success: this.success,
      error: this.error,
      retries: this.retries,
      skipped: this.skipped,
      successRate: Number((this.successRate * 100).toFixed(1)),
      bySource: this.bySource,
      elapsedMs: ms,
      elapsedHuman: `${min}m ${sec}s`,
    };
  }
}

export default Metrics;
