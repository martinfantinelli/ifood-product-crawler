# Imagem oficial Playwright já traz Chromium e dependências de SO.
FROM mcr.microsoft.com/playwright:v1.60.0-jammy

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev || npm install --omit=dev

COPY . .

# Diretórios de entrada/saída montáveis como volumes.
VOLUME ["/app/data/input", "/app/data/output"]

ENV HEADLESS=true \
    INPUT_FILE=/app/data/input/urls.csv \
    OUTPUT_DIR=/app/data/output

CMD ["node", "src/index.js"]
