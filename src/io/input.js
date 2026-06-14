import fs from 'node:fs';
import path from 'node:path';
import xlsx from 'xlsx';

const URL_RE = /^https?:\/\/\S+$/i;

function extractUrls(values) {
  const urls = [];
  const seen = new Set();
  for (const raw of values) {
    if (raw == null) continue;
    const v = String(raw).trim().replace(/^["']|["']$/g, '');
    if (!URL_RE.test(v)) continue; // ignora cabeçalhos e linhas vazias
    if (seen.has(v)) continue; // dedup
    seen.add(v);
    urls.push(v);
  }
  return urls;
}

/**
 * Lê a lista de URLs de um arquivo .csv, .txt, .json ou .xlsx.
 * Aceita CSV/TXT com uma URL por linha (ou coluna "url"), JSON como array
 * de strings ou de objetos com campo url/product_url, e a primeira coluna
 * de planilhas .xlsx. Retorna lista deduplicada de URLs válidas.
 */
export function readUrls(inputFile) {
  if (!fs.existsSync(inputFile)) {
    throw new Error(`Arquivo de entrada não encontrado: ${inputFile}`);
  }
  const ext = path.extname(inputFile).toLowerCase();

  if (ext === '.json') {
    const data = JSON.parse(fs.readFileSync(inputFile, 'utf8'));
    const arr = Array.isArray(data) ? data : data.urls || [];
    const values = arr.map((x) =>
      typeof x === 'string' ? x : x?.url || x?.product_url || ''
    );
    return extractUrls(values);
  }

  if (ext === '.xlsx' || ext === '.xls') {
    const wb = xlsx.readFile(inputFile);
    const sheet = wb.Sheets[wb.SheetNames[0]];
    const rows = xlsx.utils.sheet_to_json(sheet, { header: 1 });
    return extractUrls(rows.flat());
  }

  // .csv / .txt — uma URL por linha (lida com aspas e coluna única)
  const text = fs.readFileSync(inputFile, 'utf8');
  const lines = text.split(/\r?\n/).map((l) => l.split(',')[0]);
  return extractUrls(lines);
}

export default readUrls;
