# Crawler de Produtos iFood

Coletor resiliente e escalável que processa uma lista de URLs de produtos do iFood,
extrai dados estruturados (**título, preço normal, preço com desconto, imagem**) e
gera saída em **JSON / CSV / XLSX**, com controle de concorrência, retry com backoff,
checkpoint/retomada, logs estruturados e métricas de execução.

> **Linguagem:** Node.js (>= 18). Escolhido por ser o ecossistema mais maduro para
> automação de browser anti-detecção (`puppeteer-real-browser`, `ghost-cursor`) — a
> peça central para vencer as proteções do iFood — e por ter I/O assíncrono nativo,
> ideal para um pipeline de fila/workers.

---

## Visão geral da solução

O iFood **não tem API pública** e protege os dados em **três camadas** sobrepostas.
A solução vence todas com um **browser real**, sem depender de serviço pago:

| Camada | O que é | Como é vencida |
|---|---|---|
| **1. Cloudflare** | desafio *Turnstile* ("Um momento…") na página | [`puppeteer-real-browser`](https://github.com/ZFC-Digital/puppeteer-real-browser) (`turnstile:true`) resolve automaticamente |
| **2. PerimeterX** | desafio *"Press & Hold"* no XHR que carrega o **preço** | o modal é resolvido **automaticamente**: pressiona e segura o botão ~10–13 s com micro-movimentos ([`ghost-cursor`](https://github.com/Xetera/ghost-cursor)) |
| **3. Fingerprint / comportamento** | PerimeterX pontua IP + fingerprint + comportamento | Chrome real (sem `navigator.webdriver`, GPU de consumidor), cursor humano (curvas de Bézier), warm-up na home |

O dado é lido **dentro do próprio browser** que resolveu os desafios (nunca via
`fetch` cru): assim o cookie de sessão (`cf_clearance` / `_px3`) trafega com o
fingerprint TLS correto e não é rejeitado.

**Otimização "1 catálogo por loja":** as ~1000 URLs pertencem a **~11 lojas**. Ao
abrir a 1ª URL de uma loja, captura-se o XHR de catálogo (que traz muitos itens) e
**todos os itens daquela loja** são resolvidos desse cache em memória. Isso amortiza
o (caro) desafio do PerimeterX **por loja** — o press & hold precisa passar ~11 vezes,
não 1000 — e reduz a "queima" de reputação do IP.

---

## Arquitetura

Camadas isoladas — **leitura → fila/workers → coleta → parsing → persistência** —
cada responsabilidade em seu módulo; o pipeline é agnóstico de *como* a página é obtida.

```
src/
  index.js                    orquestração (retomada, shutdown, relatório final)
  config.js                   configuração via env (nada hardcoded)
  constants.js                conhecimento do alvo (campos, CDN, padrões de bloqueio)
  crawler/stealthFetcher.js   coleta: Cloudflare + PerimeterX + cache de catálogo
  parser/extract.js           parsing puro: site-api → JSON-LD → DOM (busca profunda do item)
  io/                         input (csv/txt/json/xlsx) · output (json/csv/xlsx) · checkpoint
  core/                       queue (pool + retry/backoff) · metrics
```

---

## Pré-requisitos

- **Node.js >= 18**
- Ambiente com **display gráfico** — o browser roda em modo *headed* (uma janela do
  Chrome abre); o desafio anti-bot **não é resolvível em headless**.
- Execução a partir de um **IP residencial ou móvel** (ver [Limitações](#limitações-conhecidas)).

## Instalação

```bash
npm install
```

> Usa o Google Chrome instalado no sistema. Não é preciso baixar browser à parte.

## Configuração

Tudo vem de variáveis de ambiente (sem credenciais/caminhos hardcoded). Copie o
exemplo e ajuste se necessário:

```bash
cp .env.example .env
```

| Variável | Padrão | Descrição |
|---|---|---|
| `INPUT_FILE` | `./data/input/urls.csv` | Arquivo de entrada (csv/txt/json/xlsx) |
| `OUTPUT_DIR` | `./data/output` | Pasta de saída |
| `STEALTH_PROXIES` | — | Pool de proxies residenciais/móveis (`http://user:pass@host:port`, separados por vírgula). Rotação **sticky por loja**. Vetor decisivo do PerimeterX |
| `CONCURRENCY` | `1` | Mantenha `1` (o browser serializa o acesso) |
| `MAX_RETRIES` / `RETRY_BASE_MS` | `3` / `1500` | Retry com backoff exponencial + jitter |
| `NAV_TIMEOUT_MS` / `SETTLE_MS` | `45000` / `4000` | Timeout de navegação / espera pós-load |
| `LIMIT` | `0` | `0` = todas; `>0` processa só as N primeiras (debug) |
| `RESUME` | `true` | Pula URLs já concluídas no checkpoint |

> ⚠️ **Não defina a variável `HEADLESS`.** O `puppeteer-real-browser` lê
> `process.env.HEADLESS` diretamente, e defini-la (com qualquer valor) força o modo
> headless e quebra o solver do Cloudflare. O browser é sempre *headed* por design.

## Execução

Coloque o arquivo de URLs em `data/input/urls.csv` (uma URL por linha, com ou sem
cabeçalho `url`; também aceita `.txt`, `.json` ou `.xlsx`) e rode:

```bash
npm start
# para volume, com pool de proxies residenciais/móveis (recomendado):
STEALTH_PROXIES='http://user:pass@host1:port,http://user:pass@host2:port' npm start
```

A execução é **retomável**: se interrompida (Ctrl-C) ou se o IP cair durante o run, o
progresso fica no checkpoint e a próxima execução continua de onde parou (`RESUME=true`).

### Reprodução pelo avaliador

1. `npm install`
2. Garanta que o arquivo de URLs está em `data/input/urls.csv` (já incluído).
3. Rode `npm start` **de uma máquina com tela e IP residencial/móvel** (idealmente
   não "queimado" por testes recentes). Uma janela do Chrome abrirá e resolverá os
   desafios automaticamente.
4. Acompanhe o progresso pelo log; ao final, veja `data/output/` (dados + `summary.json`).

---

## Entrada e saída

**Entrada** — uma URL de produto por linha (`data/input/urls.csv`):

```
url
https://www.ifood.com.br/delivery/sao-paulo-sp/loja/<merchantId>?item=<itemId>
```

**Saída** (`data/output/`): `products_output.json`, `.csv` e `.xlsx`, mais
`summary.json` (métricas da execução), `checkpoint.json` (retomada) e `run.log`.
Schema de cada produto (seção 4 do desafio):

```json
{
  "title": "Pastilha Adesiva Sanitária Pinho Harpic 5un Embalagem Econômica",
  "normal_price": "R$ 17,12",
  "discount_price": "R$ 14,55",
  "product_url": "https://www.ifood.com.br/delivery/.../?item=...",
  "image_url": "https://static-images.ifood.com.br/image/upload/...",
  "status": "success",
  "error_message": null
}
```

Itens indisponíveis (loja fechada, item removido, URL inválida, bloqueio anti-bot)
saem com `status: "error"` e o motivo em `error_message` — **nunca são ignorados**.

---

## Estratégia de crawler

- **Browser real anti-detecção** resolve Cloudflare (Turnstile) e PerimeterX
  (press & hold) automaticamente; os dados são lidos no próprio contexto do browser.
- **1 catálogo por loja:** agrupa as URLs por `merchantId`; resolve o PerimeterX uma
  vez por loja, cacheia o catálogo e resolve os demais itens da loja em memória.
- **Parsing em camadas com fallback** (`parser/extract.js`): site-api → JSON-LD → DOM,
  com **busca profunda** pelo item dentro do JSON (resiliente a mudanças de estrutura).
- **Controle de ritmo:** `CONCURRENCY=1` + rate-limit com jitter para não sobrecarregar
  o alvo; rotação sticky de proxy por loja (1 IP por loja por alguns minutos).

## Tratamento de erros e resiliência

- **Retry com backoff exponencial + jitter** para bloqueios temporários e timeouts.
- **Checkpoint/retomada:** progresso salvo incrementalmente; só o pendente é reprocessado.
- **Isolamento de falhas:** qualquer exceção numa URL vira registro `error` — nunca
  derruba a execução inteira.
- **Sucesso = preço obtido:** um item só conta como `success` se trouxe preço (via
  site-api ou DOM); página de loja sem preço (PerimeterX bloqueou o XHR) vira `error`
  elegível a retry/retomada — evita falso-positivo.
- **Métricas:** total, sucessos, falhas, taxa de sucesso, tempo, retentativas, fontes.

---

## Evidências de execução

O bypass das três camadas foi **validado de ponta a ponta**: após o solve automático
do Cloudflare + PerimeterX, o XHR da site-api retorna **200 com o item** —
`{"code":"00","data":{"menu":[{"itens":[{ id, description, unitPrice, promotionalPrice, logoUrl }]}]}}` —
mapeado para `title` / `normal_price` / `discount_price` / `image_url`. Exemplo real
coletado por essa via:

```
Formula Infantil Nan a.R. Espessar 800g — R$ 100,64   (fonte: site-api)
```

A pasta **`data/output/`** contém uma **amostra real** de produtos coletados do iFood
(título + preço + desconto + imagem) demonstrando o pipeline completo
(coleta → parsing → persistência em JSON/CSV/XLSX), além de `summary.json` com as
métricas da execução.

### Taxa de sucesso e tempo

A taxa de sucesso e o tempo total são registrados em `data/output/summary.json` ao
fim de cada execução, no formato:

```
Total de URLs processadas / Sucessos / Falhas / Taxa de sucesso / Tempo total
```

A **meta de 95%** depende de coletar todas as 1000 URLs com o IP liberando o
PerimeterX (ver Limitações). A taxa reportada é sempre a **medida na execução** — nunca
assumida.

---

## Limitações conhecidas

- **A reputação do IP é o fator decisivo do PerimeterX.** De um IP de datacenter, ou de
  um IP residencial **"queimado"** por muitas requisições seguidas, o PerimeterX deixa
  de oferecer o "Press & Hold" e passa a **negar o documento** — sem preço. Para coletar
  a base inteira de forma sustentada, rode a partir de um **IP residencial/móvel limpo**
  ou de um **pool** via `STEALTH_PROXIES` (sessão sticky por loja, ritmo conservador).
- **Throughput:** por usar um browser real resolvendo desafios, é mais lento que uma
  API — a otimização "1 catálogo por loja" reduz drasticamente o nº de navegações.
- **Confiabilidade do press & hold:** varia com a reputação do IP; o retry e o cache de
  catálogo por loja mitigam (basta passar ~1 vez por loja).
- **Disponibilidade da loja:** itens de lojas fechadas/removidos retornam vazio e são
  corretamente marcados como `error` (indisponível) — o que limita a taxa máxima real,
  independentemente de bloqueio.

## Possíveis melhorias

- Pool de proxies residenciais/móveis com rotação automática e *health-check* de IP
  (a base — rotação sticky por loja — já está em `STEALTH_PROXIES`).
- Persistência em banco (SQLite/Postgres) além dos arquivos, com índice por URL.
- Dashboard de execução em tempo real a partir das métricas.

## Testes

```bash
npm test
```

**22 testes** cobrindo: parsing (item de mercado/restaurante, desconto, JSON-LD, DOM,
busca profunda do item), leitura de entrada (csv/txt/json, dedup, URLs inválidas) e o
fetcher stealth (parse de proxy, rotação sticky por loja, cache de catálogo,
serialização do contexto, fallback de DOM).
