import fs from 'node:fs';
import path from 'node:path';

/**
 * Checkpoint persistente por URL para permitir retomada/reprocessamento.
 * Mapeia url -> registro do resultado. É salvo de forma incremental
 * (atomic write) a cada produto concluído, então uma execução interrompida
 * pode ser retomada sem refazer o trabalho já feito.
 */
export class Checkpoint {
  constructor(file) {
    this.file = file;
    this.map = new Map();
    this._load();
  }

  _load() {
    if (fs.existsSync(this.file)) {
      try {
        const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        for (const rec of data.records || []) this.map.set(rec.product_url, rec);
      } catch {
        // checkpoint corrompido: começa do zero, não interrompe execução
      }
    }
  }

  has(url) {
    return this.map.has(url);
  }

  isSuccess(url) {
    return this.map.get(url)?.status === 'success';
  }

  get(url) {
    return this.map.get(url);
  }

  set(url, record) {
    this.map.set(url, record);
  }

  records() {
    return [...this.map.values()];
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ records: this.records() }, null, 2));
    fs.renameSync(tmp, this.file); // troca atômica
  }
}

export default Checkpoint;
