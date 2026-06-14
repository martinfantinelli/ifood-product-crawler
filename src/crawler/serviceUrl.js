import config from '../config.js';

/**
 * Monta a URL do serviço de unblocker para buscar um alvo.
 *
 * @param {string} target   URL final a ser buscada (já a URL do iFood)
 * @param {object} opts      { jsRender=true, sessionId }
 *   - jsRender:  liga o rendering de JS (necessário p/ passar o Cloudflare).
 *                Desligar baixa o custo (~25x -> ~10x), mas muda o fingerprint
 *                do cliente — pode invalidar um cf_clearance obtido com render.
 *   - sessionId: fixa o mesmo IP entre requisições (sticky), p/ reuso de sessão
 *                por loja. ~10min no ZenRows.
 */
export function unblockerServiceUrl(target, { jsRender = true, sessionId } = {}) {
  const key = config.unblockerApiKey;
  const u = encodeURIComponent(target);
  const sid = sessionId != null ? encodeURIComponent(String(sessionId)) : null;

  switch (config.unblockerProvider) {
    case 'zenrows': {
      let url = `https://api.zenrows.com/v1/?apikey=${key}&premium_proxy=true&proxy_country=br&url=${u}`;
      if (jsRender) url += '&js_render=true';
      if (sid) url += `&session_id=${sid}`;
      return url;
    }
    case 'scraperapi': {
      let url = `https://api.scraperapi.com/?api_key=${key}&ultra_premium=true&country_code=br&url=${u}`;
      if (jsRender) url += '&render=true';
      if (sid) url += `&session_number=${sid}`;
      return url;
    }
    case 'scrapingbee': {
      let url = `https://app.scrapingbee.com/api/v1/?api_key=${key}&stealth_proxy=true&country_code=br&url=${u}`;
      if (jsRender) url += '&render_js=true';
      if (sid) url += `&session_id=${sid}`;
      return url;
    }
    default:
      throw new Error(`UNBLOCKER_PROVIDER inválido: ${config.unblockerProvider}`);
  }
}

/** Extrai o JSON de uma resposta que pode vir embrulhada em HTML (js render). */
export function unwrapJson(text) {
  let body = text;
  const pre = text.match(/<pre[^>]*>([\s\S]*?)<\/pre>/i);
  if (pre) {
    body = pre[1]
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>');
  }
  const a = body.indexOf('{');
  const b = body.lastIndexOf('}');
  return a >= 0 && b > a ? body.slice(a, b + 1) : null;
}

/** session_id numérico estável a partir de uma string (ex.: merchantId). */
export function stableSession(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h % 1000000;
}

/** Classifica erro de crédito/autenticação do serviço (para abortar a execução). */
export function isAuthError(httpStatus, text = '') {
  return (
    [401, 402, 403].includes(httpStatus) ||
    (httpStatus === 429 && /credit|quota|exceeded|insufficient|limit reached/i.test(text)) ||
    /REQS00[0-9]|AUTH00[0-9]|not enough credits|out of credits/i.test(text)
  );
}

/** merchantId (UUID) a partir da URL pública do produto iFood. */
export function merchantIdFromUrl(url) {
  const m = url.match(/\/([0-9a-f-]{36})\?/i) || url.match(/\/([0-9a-f-]{36})(?:[/?#]|$)/i);
  return m ? m[1] : null;
}
