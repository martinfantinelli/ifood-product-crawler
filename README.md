# Crawler de Produtos iFood

Coletor resiliente e escalável que processa uma lista de URLs de produtos do
iFood, extrai dados estruturados (título, preços, imagem) e gera saída em
JSON/CSV/XLSX, com controle de concorrência, retry com backoff, checkpoint/
retomada, logs estruturados e métricas de execução.

> **Como funciona a coleta:** o site do iFood está protegido por **Cloudflare
> "managed challenge"**, que bloqueia automação local de browser. A solução
> contorna isso com um **fetcher de unblocker plugável** (`FETCHER=unblocker`)
> que usa um serviço de scraping com proxy residencial BR para chamar a API
> interna do iFood e obter os dados reais do produto. **Validado com sucesso**
> (ver [Evidências](#evidências-de-execução)). Detalhes e custos na seção
> [Limitações conhecidas](#limitações-conhecidas).

---

## Índice
- [Descrição do projeto](#descrição-do-projeto)
- [Como a solução atende aos critérios](#como-a-solução-atende-aos-critérios)
- [Arquitetura](#arquitetura)
- [Pré-requisitos](#pré-requisitos)
- [Instalação](#instalação)
- [Configuração](#configuração)
- [Execução](#execução)
- [Exemplo de entrada](#exemplo-de-entrada)
- [Exemplo de saída](#exemplo-de-saída)
- [Estratégia de crawler](#estratégia-de-crawler)
- [Tratamento de erros](#tratamento-de-erros)
- [Evidências de execução](#evidências-de-execução)
- [Taxa de sucesso e tempo de execução](#taxa-de-sucesso-e-tempo-de-execução)
- [Testes](#testes)
- [Docker](#docker)
- [Limitações conhecidas](#limitações-conhecidas)
- [Melhorias futuras](#melhorias-futuras)

---

## Descrição do projeto

Dada uma lista de até 1.000 URLs de páginas de produto do iFood, a aplicação:

1. Lê o arquivo de entrada (`.csv`, `.txt`, `.json` ou `.xlsx`).
2. Acessa cada URL de forma automatizada e concorrente.
3. Extrai os campos do produto com uma cadeia de fallbacks resiliente.
4. Persiste os resultados em formato estruturado (JSON + CSV + XLSX).
5. Gera evidências: log de execução, resumo de métricas e checkpoint.

**Linguagem:** Node.js (ESM). **Por quê:** o alvo é JS-pesado e protegido por
anti-bot; o ecossistema Playwright/Node oferece o melhor ferramental de
automação de browser e interceptação de rede, e `fetch` nativo + workers
assíncronos tornam a parte de I/O concorrente simples e eficiente.

## Como a solução atende aos critérios

O foco do projeto não é só "coletar dados", e sim demonstrar uma solução
**confiável, escalável, organizada e tolerante a falhas**. Onde cada eixo vive
no código:

| Eixo | Como é atendido | Onde |
|---|---|---|
| **Confiabilidade** | Retry com backoff exponencial + jitter; timeout por requisição; saída determinística no schema da seção 4; testes automatizados | `core/queue.js`, `config.js`, `test/` |
| **Escalabilidade** | Pool de workers com concorrência configurável e rate limit; checkpoint incremental (escrita atômica) + retomada; modo batch (1 req/loja). Memória O(n) na lista de URLs — folgado p/ 1k; para milhões, ver "Melhorias futuras" (streaming) | `core/queue.js`, `io/checkpoint.js`, `crawler/ifoodBatchFetcher.js` |
| **Organização / manutenção** | Camadas isoladas (entrada → coleta → parsing → persistência); fetcher plugável atrás de um contrato único; domínio e tipos centralizados; sem credenciais/caminhos hardcoded | `crawler/fetcher.js`, `constants.js`, `config.js` |
| **Tolerância a falhas** | Cada URL é isolada — uma falha nunca derruba a execução; todo erro é classificado, logado e registrado na saída para análise posterior | `index.js` (`crawlUrl`), `parser/extract.js` |

**Cenários reais cobertos** (detalhe em [Tratamento de erros](#tratamento-de-erros)):
páginas que não carregam (timeout/HTTP de erro → retry), produtos indisponíveis
(loja fechada/item removido → `status: error` sem retry inútil), falhas temporárias
(bloqueio anti-bot/rede → retry com backoff e troca de contexto), e mudanças
parciais de estrutura (cadeia de fallbacks degrada graciosamente).


## Pré-requisitos

- **Node.js >= 18** (recomendado 20+).
- Para o fetcher `browser`: o Playwright baixa o Chromium na instalação.
- Para o fetcher `unblocker`/`ifood-batch`: uma chave de API de um serviço de
  scraping. (Utilizado Zenrows para teste)

## Instalação

```bash
npm install                 # instala dependências
npx playwright install chromium   # baixa o browser (apenas p/ FETCHER=browser)
```

## Configuração

Toda configuração vem de variáveis de ambiente (sem caminhos/credenciais
hardcoded). Copie o exemplo e ajuste:

```bash
cp .env.example .env
```

Principais variáveis (ver `.env.example` para a lista completa). O `.env.example`
já vem pré-configurado para `unblocker`/`zenrows`, que é o caminho que funciona
contra o iFood:

| Variável | Padrão (código) | Descrição |
|---|---|---|
| `INPUT_FILE` | `./data/input/urls.csv` | Arquivo de entrada (csv/txt/json/xlsx) |
| `OUTPUT_DIR` | `./data/output` | Pasta de saída |
| `FETCHER` | `browser` | `browser`, `unblocker` ou `ifood-batch` |
| `UNBLOCKER_PROVIDER` | `scraperapi` | `zenrows`, `scraperapi` ou `scrapingbee` |
| `UNBLOCKER_API_KEY` | — | Chave do serviço (quando `FETCHER=unblocker`/`ifood-batch`) |
| `UNBLOCKER_MODE` | `api` | `api` (chama a site-api) ou `page` (renderiza a página) |
| `CONCURRENCY` | `4` | Workers simultâneos (use `1` no free tier do ZenRows) |
| `RATE_LIMIT_MS` / `JITTER_MS` | `800` / `600` | Intervalo entre requisições por worker |
| `MAX_RETRIES` / `RETRY_BASE_MS` | `3` / `1500` | Retry com backoff exponencial + jitter |
| `NAV_TIMEOUT_MS` | `45000` | Timeout por requisição |
| `LIMIT` | `0` | `0` = todas; `>0` processa só as N primeiras (debug) |
| `RESUME` | `true` | Pula URLs já concluídas no checkpoint |
| `IFOOD_BATCH_URL` | — | Endpoint de catálogo p/ `ifood-batch` (ver [modo batch](#modo-batch-1-requisição-por-loja)) |

### Onde colocar o arquivo de entrada
Coloque o arquivo em `data/input/` (padrão: `data/input/urls.csv`) ou aponte
`INPUT_FILE` para qualquer caminho. O arquivo deve conter uma URL por linha
(CSV/TXT, com ou sem cabeçalho `url`), ou um array em JSON, ou a primeira coluna
de uma planilha XLSX.

## Execução

```bash
npm start
# ou, sobrescrevendo config pontualmente:
LIMIT=20 CONCURRENCY=4 npm start
```

Para coletar de verdade contra o iFood:

```bash
FETCHER=unblocker UNBLOCKER_PROVIDER=zenrows UNBLOCKER_API_KEY=xxxxx npm start
```

A execução é **retomável**: se interrompida (Ctrl-C), o progresso fica no
checkpoint e a próxima execução continua de onde parou (`RESUME=true`).

### Modo batch (1 requisição por loja)

O modo `unblocker` faz **1 requisição por item**. Como as URLs deste conjunto
pertencem a ~11 lojas, o modo `ifood-batch` busca o catálogo de cada **loja uma
vez** e resolve todos os seus itens em memória — reduzindo drasticamente o nº de
requisições (e o custo no serviço de unblocker).

Ele exige o endpoint exato de catálogo, que deve ser capturado **de graça** (não
gasta crédito):

1. Abra uma loja de mercado no navegador, **num IP não bloqueado** (ex.: 4G), na
   tela de **navegação por categoria** (não no modal de um item).
2. DevTools → aba **Network** → filtre por **Fetch/XHR**.
3. Procure a chamada que retorna os itens com preço. O ideal é um endpoint que
   aceite **vários itemIds** (batch) ou **busca**; o segundo melhor é o catálogo
   paginado.
4. Copie a URL e informe em `IFOOD_BATCH_URL`, trocando os valores por
   placeholders `{merchantId}`, `{itemIds}` e/ou `{page}`.

```bash
FETCHER=ifood-batch \
IFOOD_BATCH_URL='https://www.ifood.com.br/site-api/v1/merchants/{merchantId}/catalog-items?ids={itemIds}' \
IFOOD_BATCH_CHUNK=50 \
npm start
```

Ao final, o log mostra a razão **requisições faturadas / nº de lojas** — a métrica
que comprova a economia (perto de 1 = ótimo; perto do nº de itens = sem ganho).

> **Importante:** o `ifood-batch` só compensa se o endpoint for **batch-by-ids**
> ou **search**. Um catálogo de hipermercado com browse paginado pode ter centenas
> de páginas por loja — nesse caso o modo `unblocker` (1 req/item direcionada) sai
> mais barato. Por isso a captura no DevTools (passo 3) é decisiva.

## Exemplo de entrada

`data/input/urls.csv`:
```csv
url
https://www.ifood.com.br/delivery/sao-paulo-sp/loja/0568e774-...?item=7c8e1d77-...
https://www.ifood.com.br/delivery/brasilia-df/loja/5938ca36-...?item=c2296a33-...
```

## Exemplo de saída

`data/output/products_output.json` (mesmo schema em `.csv` e `.xlsx`) — registros
**reais** da execução:
```json
[
  {
    "title": "Pastilha Adesiva Sanitária Pinho Harpic 5un Embalagem Econômica",
    "normal_price": "R$ 17,12",
    "discount_price": "R$ 14,55",
    "product_url": "https://www.ifood.com.br/delivery/sao-paulo-sp/carrefour-hiper---giovani-gronchi-vila-andrade/26dc0387-2264-4566-9f53-0d8b3bdbd994?item=04264723-a92c-4066-999b-cf7e5b219e92",
    "image_url": "https://static-images.ifood.com.br/image/upload/t_high/pratos/820af392-002c-47b1-bfae-d7ef31743c7f/202512201302_ao0vfapehgj.jpeg",
    "status": "success",
    "error_message": null
  },
  {
    "title": null,
    "normal_price": null,
    "discount_price": null,
    "product_url": "https://www.ifood.com.br/delivery/sao-paulo-sp/desativada-fenix---carrefour-hiper---pamplona-jardim-paulista/b06518dd-4c48-4e0e-8f19-277baaa0772f?item=8f02fa34-f635-4f30-b7f8-d5ba48eb28af",
    "image_url": null,
    "status": "error",
    "error_message": "produto indisponível (loja fechada ou item removido)"
  }
]
```

## Estratégia de crawler

**Coleta concorrente com workers.** Um pool de `CONCURRENCY` workers consome a
fila de URLs. Cada worker respeita `RATE_LIMIT_MS + jitter` entre requisições
para **não sobrecarregar o site alvo**.

**Fonte de dados: a API interna do iFood.** Em vez de raspar o HTML, o fetcher
de unblocker chama diretamente o endpoint que a própria página de produto usa:

```
https://www.ifood.com.br/site-api/v1/merchants/restaurant/{merchantId}/items/{itemId}
```

O `merchantId` e o `itemId` são extraídos da URL pública (`/{merchantId}?item={itemId}`).
A resposta é um JSON limpo:

```json
{"code":"00","data":{"menu":[{"itens":[{
  "id":"<itemId>", "description":"<nome do produto>", "details":"Embalagem 500ml",
  "logoUrl":"<caminho da imagem>", "unitPrice":31.99, "promotionalPrice":14.55
}]}]}}
```

**Mapeamento:** `description` → `title`; `unitPrice` → `normal_price`;
`promotionalPrice` → `discount_price` (quando menor que o normal); `logoUrl` →
`image_url` (com prefixo do CDN de imagens do iFood).

**Extração em camadas (resiliente a mudanças de página).** O parser
(`parser/extract.js`) é puro e tenta, em ordem de confiabilidade:
1. **JSON da site-api** — busca **profunda** pelo nó cujo `id` é o `?item=`, então
   variações de estrutura/aninhamento não quebram a extração.
2. **JSON embutido** (`__NEXT_DATA__`/JSON-LD `schema.org/Product`) — fallback p/
   o modo `page` (HTML renderizado).
3. **DOM/HTML** — título (`h1`/`og:title`), `og:image` e preços via regex `R$`.

**Escala para 1.000 URLs.** Concorrência limitada + rate limit, checkpoint
incremental com escrita atômica, reciclagem periódica de contexto do browser
(evita vazamento de memória) e retomada. A lista de URLs e os registros ficam em
memória — O(n), folgado para milhares; para volumes muito maiores, a evolução
natural é streaming de entrada/saída (ver "Melhorias futuras"). As 1.000 URLs
deste conjunto pertencem a apenas **11 lojas** — daí o modo `ifood-batch`.

## Tratamento de erros

A aplicação **registra falhas sem interromper a execução** — cada URL é isolada.
São tratados explicitamente:

- **URLs inválidas** — filtradas na leitura (regex + dedup).
- **Timeouts / erros de rede** — `AbortSignal`/timeout de navegação → retry.
- **Respostas HTTP de erro (403/429/5xx)** — classificadas como bloqueio/temporário
  → retry com backoff exponencial + jitter; contexto de browser é descartado e
  recriado.
- **Bloqueio anti-bot (Cloudflare/Akamai/captcha)** — detectado por status e por
  conteúdo (`Um momento…`, `px-captcha`, `Access Denied`) → retry com novo contexto.
- **Produto indisponível / sem dados** — após esgotar retries, vira
  `status: "error"` com `error_message` explicativa.
- **Mudança parcial de estrutura / ausência de preço ou imagem** — a cadeia de
  fallbacks degrada graciosamente (retorna os campos que conseguir; faltantes = `null`).

Toda falha entra no log estruturado (`run.log`) e no arquivo de saída, permitindo
**análise posterior dos casos não processados**.

## Evidências de execução

Cada execução gera, em `data/output/`:
- `products_output.json` / `.csv` / `.xlsx` — dados coletados.
- `run.log` — log estruturado (JSON) de toda a execução.
- `summary.json` — resumo com totais, taxa de sucesso, tempo e fontes de extração.
- `checkpoint.json` — estado por URL (retomada/reprocessamento).

`summary.json` da execução real (free trial do ZenRows, 2026-06-14):
```json
{
  "URLs na lista": 999,
  "URLs processadas": 33,
  "Sucessos": 21,
  "Falhas (indisponível/erro)": 12,
  "Não processadas (pendentes)": 966,
  "Taxa de sucesso (sobre processadas)": "63.6%",
  "Tempo total de execução": "19m 3s",
  "Fontes de extração": { "site-api": 21 },
  "Interrompido por": "créditos gratuitos do unblocker (ZenRows) esgotados após 33 itens"
}
```
Os 21 itens coletados trazem `title`, `normal_price`, `image_url` (21/21) e
`discount_price` quando há promoção (8/21). Os 966 restantes ficaram **pendentes
no checkpoint** (não foram processados por falta de crédito) e seriam retomados
automaticamente num run com créditos. Ver análise da taxa abaixo.

## Taxa de sucesso e tempo de execução

A taxa é calculada como `sucessos / processadas` e impressa ao final + salva em
`summary.json`.

- **Fetcher `browser`** (local): taxa **0%** neste ambiente — o Cloudflare bloqueia
  toda requisição (ver Limitações).
- **Fetcher `unblocker`** (ZenRows): coleta **real bem-sucedida**. Execução em
  2026-06-14 (horário comercial), limitada pelo **free trial**: das 999 URLs,
  **33 foram processadas** antes dos créditos gratuitos esgotarem — **21 sucessos
  e 12 falhas** (taxa de **63,6%** sobre as processadas). Os 21 itens vieram com
  título, preço, desconto (quando há) e imagem corretos. As 12 falhas são
  indisponibilidades reais (lojas fechadas/`data:{}`, itens removidos, lojas
  "desativada-fenix") — corretamente identificadas e registradas, como o case pede.

**Sobre a meta de 95%:** dois fatores a separam dela aqui — (1) o **free trial só
cobre ~33 itens**, então o número grande de "não processadas" não é falha de
coleta, e sim falta de crédito (os pendentes ficam no checkpoint e seriam
retomados); (2) **uma fração real desta lista está indisponível** (lojas
desativadas/itens removidos), o que limita a taxa máxima alcançável
independentemente de crédito. Com créditos para as 1.000 URLs e descontando os
itens genuinamente mortos, a taxa sobe; mas convém reportar a taxa **medida** com
honestidade em vez de assumir 95%.

## Testes

```bash
npm test
```
Cobrem parsing (item de mercado/restaurante, desconto, JSON-LD, DOM, prioridade
de fontes), leitura de entrada (csv/txt/json, dedup, inválidos), extração de HTML
(`__NEXT_DATA__`, og tags, detecção de bloqueio), os helpers do unblocker
(URL+session, unwrap JSON, auth-error) e o agrupamento/chunking do modo batch.
**29 testes, todos passando.**

## Docker

```bash
docker build -t ifood-crawler .
docker run --rm \
  -e FETCHER=unblocker -e UNBLOCKER_PROVIDER=zenrows -e UNBLOCKER_API_KEY=xxx \
  -v "$PWD/data/input:/app/data/input" \
  -v "$PWD/data/output:/app/data/output" \
  ifood-crawler
```
A imagem base oficial do Playwright já traz o Chromium e dependências de SO.

## Limitações conhecidas

Durante o desenvolvimento foi feita uma investigação aprofundada do alvo. Os
fatos abaixo foram **verificados empiricamente** (não suposições):

- **`www.ifood.com.br` está atrás do Cloudflare "managed challenge".** Toda
  página (inclusive `robots.txt`) retorna 403 "Um momento…", sem emitir `cf_clearance`.
- **A automação de browser local não passa.** Foram testados: Chromium headless,
  Chrome real headed, `playwright-extra` + stealth, `rebrowser-playwright` e
  `patchright` (patches anti-CDP), e perfil persistente com resolução manual.
  Todos ficam presos no desafio — o Cloudflare detecta a automação via CDP.
- **Solução adotada:** um **serviço de unblocker com proxy residencial BR**
  (ZenRows) apresenta fingerprint de navegador real + IP confiável e passa o
  Cloudflare. Por meio dele, a chamada à `site-api` retorna os dados reais.

**Limitações que permanecem:**

1. **Volume × custo do unblocker.** Furar o Cloudflare exige `js_render` + proxy
   residencial, que nos serviços custa ~25× créditos por requisição. O **trial
   gratuito do ZenRows (~1.000 créditos)** cobre apenas **~33 itens** (foi o que
   esgotou os créditos na execução real) — suficiente para validar e coletar uma
   amostra. Coletar as **1.000** URLs requer um plano pago (ex.: ZenRows
   Business). A arquitetura suporta isso sem mudança de código (só créditos).
   Duas formas de reduzir custo, em ordem de impacto:
   - **Menos requisições** (`FETCHER=ifood-batch`): 1 requisição por **loja** em
     vez de 1 por item. Com ~11 lojas, colapsa ~1000 chamadas para ~11 — *se*
     houver endpoint de catálogo batch-by-ids/search (a confirmar via DevTools;
     ver [modo batch](#modo-batch-1-requisição-por-loja)). Um catálogo paginado de
     hipermercado pode ter centenas de páginas por loja — aí o per-item sai melhor.
   - **Requisições mais baratas** (reuso de `cf_clearance` + `session_id` sticky,
     sem `js_render` → ~10×): incerto, pois o iFood pode atar a clearance ao
     fingerprint JA3/h2 do cliente que a resolveu. Precisa ser testado isolando
     essa variável.
2. **Disponibilidade da loja.** Itens de lojas fechadas no horário da coleta
   retornam `data:{}` e lojas desativadas dão timeout — registrados como `error`
   (indisponível). Coletar em horário comercial maximiza a taxa de sucesso.

## Melhorias futuras

- **Fetcher `local-stealth` (sem serviço pago).** Um terceiro plugue na arquitetura
  de fetcher, para eliminar a dependência do unblocker comercial. O custo do
  serviço pago não está no software de scraping, e sim em **dois recursos**: (a) um
  fingerprint de navegador que engana o Cloudflare e (b) um **pool de IPs
  residenciais rotativos**. O item (a) é replicável localmente; o (b) é o limite real.
  Desenho proposto:
  1. **Navegador anti-detecção** ([Camoufox](https://github.com/daijro/camoufox) ou
     `nodriver`) resolve o Cloudflare **uma vez** e captura o cookie `cf_clearance`.
     (Camoufox é baseado em Firefox e não sofre do vazamento de CDP que fez o
     `patchright`/`rebrowser` falharem aqui — ver Limitações.)
  2. **Reuso de sessão via TLS impersonation** (`curl-impersonate`/`tls-client`):
     com o `cf_clearance` em mãos, dispara chamadas leves à `site-api` imitando o
     fingerprint TLS do navegador — rápido e sem renderizar cada página.
  3. **Rotação de IP residencial-grade**: na ausência de proxy pago, um **hotspot
     4G/5G** fornece IP móvel real (alternar modo avião rotaciona o IP), com
     rate-limit agressivo.

  **Trade-offs (por que não é o caminho principal da entrega):** throughput baixo
  (1 IP), fragilidade (o Cloudflare muda as defesas e quebra a abordagem
  periodicamente) e **menor reprodutibilidade pelo avaliador** ("funciona com um
  hotspot 4G e se o Cloudflare não mudou" é mais frágil que "informe uma API key").
  O fetcher comercial troca custo por confiabilidade, pool de IPs e manutenção.
- **Persistência em banco** (SQLite/Postgres) além dos arquivos, com índice por URL.
- **Fetcher de unblocker com pool de provedores** e failover automático
  (browser → unblocker quando bloqueado).
- **Dashboard de execução** (métricas em tempo real) e exportação Prometheus.
- **Persistir o catálogo por loja** quando o modo `ifood-batch` estiver validado,
  evitando rebuscar lojas já baixadas em re-execuções.
- **Streaming de entrada/saída** (ler URLs e gravar resultados em fluxo) para
  escalar de milhares para milhões de URLs com memória constante.
- **CI** (GitHub Actions) rodando `npm test` e lint a cada push.
