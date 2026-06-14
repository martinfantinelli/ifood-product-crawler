import pino from 'pino';
import fs from 'node:fs';
import path from 'node:path';
import config from './config.js';

// Garante diretório de saída para o arquivo de log da execução.
fs.mkdirSync(config.outputDir, { recursive: true });
const logFile = path.join(config.outputDir, 'run.log');

export const logger = pino(
  { level: config.logLevel },
  pino.multistream([
    { stream: fs.createWriteStream(logFile, { flags: 'a' }) },
    {
      stream: pino.transport({
        target: 'pino-pretty',
        options: { colorize: true, translateTime: 'HH:MM:ss', ignore: 'pid,hostname' },
      }),
    },
  ])
);

export default logger;
