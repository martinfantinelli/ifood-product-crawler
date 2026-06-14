import fs from 'node:fs';
import path from 'node:path';
import xlsx from 'xlsx';
import { OUTPUT_FIELDS as FIELDS } from '../constants.js';

export { FIELDS };

function csvCell(value) {
  if (value == null) return '';
  const s = String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(records) {
  const head = FIELDS.join(',');
  const rows = records.map((r) => FIELDS.map((f) => csvCell(r[f])).join(','));
  return [head, ...rows].join('\n') + '\n';
}

/**
 * Escreve os resultados finais em JSON, CSV e XLSX (exportação em múltiplos
 * formatos). Os registros seguem exatamente o schema da seção 4 do case.
 */
export function writeOutputs(records, { outputDir, basename }) {
  fs.mkdirSync(outputDir, { recursive: true });
  const ordered = records.map((r) => Object.fromEntries(FIELDS.map((f) => [f, r[f] ?? null])));

  const jsonPath = path.join(outputDir, `${basename}.json`);
  const csvPath = path.join(outputDir, `${basename}.csv`);
  const xlsxPath = path.join(outputDir, `${basename}.xlsx`);

  fs.writeFileSync(jsonPath, JSON.stringify(ordered, null, 2));
  fs.writeFileSync(csvPath, toCsv(ordered));

  const sheet = xlsx.utils.json_to_sheet(ordered, { header: FIELDS });
  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, sheet, 'products');
  xlsx.writeFile(wb, xlsxPath);

  return { jsonPath, csvPath, xlsxPath };
}

export default writeOutputs;
