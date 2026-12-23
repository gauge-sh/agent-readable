// Shared Edge-safe NLWeb /ask configuration, discovery formatting, and proxy helpers.
// Uses only Web standard APIs (URL, Request, Response, Headers, fetch).

const allowedAskKeys = new Set(['endpoint', 'path', 'discovery']);
const allowedDiscoveryKeys = new Set(['placement', 'text', 'llms']);
const validPlacements = new Set(['header', 'footer', 'none']);

export function validateAskConfig(ask) {
  if (ask === undefined) return null;
  if (!ask || typeof ask !== 'object' || Array.isArray(ask)) {
    throw new TypeError('ask must be an object with an endpoint URL (e.g. { "endpoint": "https://ask.example.com/ask" }).');
  }
  for (const key of Object.keys(ask)) {
    if (!allowedAskKeys.has(key)) {
      throw new Error(`Unknown ask configuration option: ${key}. Allowed options: endpoint, path, discovery.`);
    }
  }
  if (typeof ask.endpoint !== 'string' || !ask.endpoint.trim() || /[\r\n\s]/.test(ask.endpoint)) {
    throw new Error('ask.endpoint must be an HTTP(S) URL without whitespace (e.g. "https://ask.example.com/ask").');
  }
  let parsedEndpoint;
  try {
    parsedEndpoint = new URL(ask.endpoint);
  } catch {
    throw new Error('ask.endpoint must be a valid HTTP(S) URL (e.g. "https://ask.example.com/ask").');
  }
  if (!['http:', 'https:'].includes(parsedEndpoint.protocol) || parsedEndpoint.username || parsedEndpoint.password || parsedEndpoint.search || parsedEndpoint.hash) {
    throw new Error('ask.endpoint must be an HTTP(S) URL without credentials, query parameters, or fragments (e.g. "https://ask.example.com/ask").');
  }

  let normalizedPath = '/ask';
  if (ask.path !== undefined) {
    if (typeof ask.path !== 'string' || !ask.path.startsWith('/') || ask.path.includes('//') || /[?#%\\<>\s]/.test(ask.path)) {
      throw new Error('ask.path must be a non-root absolute URL path without queries, fragments, or whitespace (e.g. "/ask").');
    }
    normalizedPath = ask.path.replace(/\/+$/, '');
    if (!normalizedPath || normalizedPath.split('/').some(segment => segment === '.' || segment === '..')) {
      throw new Error('ask.path must be a non-root absolute URL path without dot segments (e.g. "/ask").');
    }
    if (normalizedPath.split('/').pop().includes('.')) {
      throw new Error('ask.path must not end with a file extension (e.g. use "/ask", not "/ask.md").');
    }
    if (new URL(normalizedPath, 'https://example.com').pathname !== normalizedPath) {
      throw new Error('ask.path must be a normalized absolute URL path (e.g. "/ask").');
    }
  }

  let discovery = { placement: 'header', llms: true };
  if (ask.discovery !== undefined) {
    if (typeof ask.discovery === 'boolean') {
      discovery = ask.discovery
        ? { placement: 'header', llms: true }
        : { placement: 'none', llms: false };
    } else if (ask.discovery && typeof ask.discovery === 'object' && !Array.isArray(ask.discovery)) {
      for (const key of Object.keys(ask.discovery)) {
        if (!allowedDiscoveryKeys.has(key)) {
          throw new Error(`Unknown ask.discovery option: ${key}. Allowed options: placement, text, llms.`);
        }
      }
      const placement = ask.discovery.placement ?? 'header';
      if (!validPlacements.has(placement)) {
        throw new Error('ask.discovery.placement must be "header", "footer", or "none".');
      }
      let text;
      if (ask.discovery.text !== undefined) {
        if (typeof ask.discovery.text !== 'string' || !ask.discovery.text.trim()) {
          throw new Error('ask.discovery.text must be a nonempty Markdown string.');
        }
        text = ask.discovery.text.trim();
      }
      const llms = ask.discovery.llms ?? true;
      if (typeof llms !== 'boolean') {
        throw new Error('ask.discovery.llms must be a boolean.');
      }
      discovery = { placement, ...(text !== undefined ? { text } : {}), llms };
    } else {
      throw new TypeError('ask.discovery must be a boolean or an object with optional placement ("header" | "footer" | "none"), text, and llms.');
    }
  }

  return {
    endpoint: parsedEndpoint.href,
    path: normalizedPath,
    discovery,
  };
}

export function matchesAskPath(pathname, askPath = '/ask') {
  return pathname === askPath || pathname === `${askPath}/`;
}

export function formatAskUrl(ask, origin) {
  return origin ? new URL(ask.path, origin).href : ask.path;
}

export function formatAskDiscoveryText(ask, origin) {
  if (ask.discovery.text) return ask.discovery.text;
  const askUrl = formatAskUrl(ask, origin);
  return `> Ask questions about this site in natural language: \`GET ${askUrl}?query=<your+question>&format=markdown\` or \`POST ${askUrl}\` with JSON \`{"query": "..."}\`.`;
}

export function formatAskLlmsSection(ask, origin) {
  if (ask.discovery.text) {
    return `## Ask\n\n${ask.discovery.text}\n`;
  }
  const askUrl = formatAskUrl(ask, origin);
  return `## Ask\n\n- [Ask](${askUrl}): Query this site in natural language via \`GET ${askUrl}?query=<your+question>&format=markdown\` or \`POST ${askUrl}\` with JSON \`{"query": "..."}\`.\n`;
}

// Self-contained so it can also be embedded directly in generated Netlify Edge Functions.
export async function proxyAskRequest(request, ask, fetchImpl) {
  const allowHeader = 'GET, POST, HEAD, OPTIONS';
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: { Allow: allowHeader, 'Cache-Control': 'no-store' },
    });
  }
  if (!['GET', 'POST', 'HEAD'].includes(request.method)) {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        Allow: allowHeader,
        'Cache-Control': 'no-store',
      },
    });
  }
  const allowedRequestHeaders = [
    'accept',
    'accept-language',
    'content-type',
    'content-length',
    'user-agent',
    'last-event-id',
  ];
  const forwardedHeaders = new Headers();
  for (const name of allowedRequestHeaders) {
    if (request.method !== 'POST' && (name === 'content-type' || name === 'content-length')) continue;
    const value = request.headers.get(name);
    if (value !== null) forwardedHeaders.set(name, value);
  }
  const incomingUrl = new URL(request.url);
  const targetUrl = new URL(ask.endpoint);
  targetUrl.search = incomingUrl.search;
  const init = {
    method: request.method,
    headers: forwardedHeaders,
    redirect: 'manual',
    signal: request.signal,
  };
  if (request.method === 'POST' && request.body !== null) {
    init.body = request.body;
    init.duplex = 'half';
  }
  const fetcher = fetchImpl || globalThis.fetch;
  let upstream;
  try {
    upstream = await fetcher(targetUrl, init);
  } catch {
    return new Response(JSON.stringify({ error: 'Upstream ask endpoint unavailable' }), {
      status: 502,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }
  const strippedResponseHeaders = new Set([
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailer',
    'transfer-encoding',
    'upgrade',
    'set-cookie',
    'content-encoding',
    'content-length',
    'nel',
    'report-to',
  ]);
  const connectionHeader = upstream.headers.get('connection');
  if (connectionHeader) {
    for (const token of connectionHeader.split(',')) {
      const name = token.trim().toLowerCase();
      if (name) strippedResponseHeaders.add(name);
    }
  }
  const responseHeaders = new Headers();
  for (const [key, value] of upstream.headers.entries()) {
    if (!strippedResponseHeaders.has(key.toLowerCase())) {
      responseHeaders.append(key, value);
    }
  }
  if (request.method === 'HEAD') {
    await upstream.body?.cancel();
    return new Response(null, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders,
    });
  }
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}

export function createAskProxy(ask, options = {}) {
  const normalized = validateAskConfig(ask);
  if (!normalized) {
    throw new TypeError('createAskProxy requires an ask configuration object with an endpoint URL.');
  }
  return async function handleAsk(request) {
    if (!matchesAskPath(new URL(request.url).pathname, normalized.path)) return null;
    return proxyAskRequest(request, normalized, options.fetch);
  };
}
