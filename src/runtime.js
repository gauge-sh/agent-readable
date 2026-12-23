import { renderPrettyMarkdown, validateBrowserView, wantsPrettyMarkdown } from './pretty-markdown.js';
import { matchesUserAgent, userAgentMatchers } from './user-agents.js';
import { gaugeAttribution } from './attribution.js';
import { createAskProxy, matchesAskPath, proxyAskRequest, validateAskConfig } from './ask.js';
import { injectMarkdown } from './markdown-inject.js';

export { createAskProxy, injectMarkdown };

// Framework-independent runtime support. Uses only Web Request/Response APIs.
// Import this subpath in server adapters to avoid the build-time filesystem stack.

const defaultExclude = ['/api', '/_next'];
const defaultNotFound = '# Page not found\n';
const normalizePathname = pathname => pathname.replace(/\/$/, '') || '/';
const isExcluded = (pathname, exclude) => exclude.some(prefix => pathname === prefix || pathname.startsWith(`${prefix.replace(/\/$/, '')}/`));
const hasFileExtension = pathname => pathname.split('/').pop().includes('.');

function validateOptionalMarkdown(value, name) {
  if (value !== undefined && (typeof value !== 'string' || !value.trim())) {
    throw new TypeError(`${name} must be a nonempty Markdown string.`);
  }
}

function validateMatch(match) {
  if (match !== undefined && typeof match !== 'function') throw new TypeError('match must be a function.');
}

function validateCacheControl(value) {
  if (typeof value !== 'string' || !value.trim() || /[\r\n]/.test(value)) {
    throw new TypeError('cacheControl must be a nonempty header value string.');
  }
  return value;
}

function validateOrigin(origin) {
  if (origin === undefined) return null;
  const parsed = new URL(origin);
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new TypeError('origin must be an HTTP(S) origin.');
  }
  return parsed.origin;
}

/** Explicit Markdown opt-in, with exact media types overriding wildcard ranges. */
export function prefersMarkdown(accept = '') {
  const ranges = String(accept).toLowerCase().split(',').map(part => {
    const [type, ...parameters] = part.trim().split(';');
    const qualities = parameters.map(p => p.trim()).filter(p => /^q\s*=/.test(p));
    const raw = qualities[0]?.replace(/^q\s*=\s*/, '');
    const q = qualities.length === 0 ? 1 : qualities.length === 1 && /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(raw) ? Number(raw) : 0;
    return { type: type.trim(), q };
  });
  const quality = type => {
    for (const match of [type, `${type.split('/')[0]}/*`, '*/*']) {
      const found = ranges.filter(range => range.type === match);
      if (found.length) return Math.max(...found.map(range => range.q));
    }
    return 0;
  };
  const markdown = Math.max(0, ...ranges.filter(range => ['text/markdown', 'text/x-markdown'].includes(range.type)).map(range => range.q));
  return markdown > 0 && markdown >= Math.max(quality('text/html'), quality('application/xhtml+xml'));
}

/** Returns a page target, or null when the request belongs to the existing app. */
export function resolveMarkdownRequest(request, { exclude = defaultExclude, userAgents = false, match, index = true, ask } = {}) {
  validateMatch(match);
  if (typeof index !== 'boolean') throw new TypeError('index must be a boolean.');
  const normalizedAsk = validateAskConfig(ask);
  if (!['GET', 'HEAD'].includes(request.method)) return null;
  const url = new URL(request.url);
  const pathname = normalizePathname(url.pathname);
  if (isExcluded(pathname, exclude) || (normalizedAsk && matchesAskPath(pathname, normalizedAsk.path))) return null;
  const isIndex = ['/lm.txt', '/llms.txt'].includes(pathname);
  if (isIndex) {
    if (!index) return null;
    return { pathname, searchParams: new URLSearchParams(url.searchParams), index: true };
  }
  let page;
  if (['/.md', '/index.md'].includes(pathname)) page = '/';
  else if (pathname.endsWith('.md')) page = pathname.slice(0, -3) || '/';
  else if (!hasFileExtension(pathname) && (prefersMarkdown(request.headers.get('accept') || '') || matchesUserAgent(request, userAgents))) page = pathname;
  else return null;
  if (normalizedAsk && page === normalizedAsk.path) return null;
  if (match && !match(page)) return null;
  return { pathname: page, searchParams: new URLSearchParams(url.searchParams), index: false };
}

/** HTTP discovery header value, retaining query-dependent page variants. */
export function markdownDiscovery(url) {
  const parsed = new URL(url);
  const pathname = normalizePathname(parsed.pathname);
  const markdown = pathname === '/' ? '/index.md' : `${pathname}.md`;
  return `<${markdown}${parsed.search}>; rel="alternate"; type="text/markdown"`;
}

/** Merge Vary and alternate Markdown Link discovery headers onto an eligible HTML response. */
export function applyMarkdownHeaders(request, response, { exclude = defaultExclude, userAgents = false, match, ask } = {}) {
  validateMatch(match);
  const normalizedAsk = validateAskConfig(ask);
  const auto = userAgentMatchers(userAgents).length > 0;
  if (!response?.headers || !['GET', 'HEAD'].includes(request.method)) return response;
  const url = new URL(request.url);
  const pathname = normalizePathname(url.pathname);
  if (isExcluded(pathname, exclude) || (normalizedAsk && matchesAskPath(pathname, normalizedAsk.path)) || hasFileExtension(pathname)) return response;
  if (match && !match(pathname)) return response;
  const vary = String(response.headers.get('Vary') || '').split(',').map(value => value.trim()).filter(Boolean);
  if (!vary.some(value => ['*', 'accept'].includes(value.toLowerCase()))) vary.push('Accept');
  if (auto && !vary.some(value => ['*', 'user-agent'].includes(value.toLowerCase()))) vary.push('User-Agent');
  response.headers.set('Vary', vary.join(', '));
  if (response.status === undefined || (response.status >= 200 && response.status < 300) || response.status === 304) {
    const link = markdownDiscovery(url);
    const previous = response.headers.get('Link');
    if (!previous?.includes(link)) response.headers.set('Link', previous ? `${previous}, ${link}` : link);
  }
  return response;
}

/**
 * resolve({ pathname, searchParams, request }) => string | null | Promise
 * index receives the same context; pass false to delegate /llms.txt and /lm.txt to the app.
 * null/undefined from resolve means 404, never the homepage.
 * null from the returned handler means normal app routing should continue.
 */
export function createMarkdownHandler({
  resolve,
  index,
  attribution = false,
  browserView = false,
  exclude,
  userAgents = false,
  match,
  origin,
  cacheControl = 'no-store',
  notFound = defaultNotFound,
  ask,
  markdownHeader,
  markdownFooter,
} = {}) {
  if (typeof resolve !== 'function') throw new TypeError('resolve must be a Markdown resolver function.');
  if (index !== undefined && index !== false && typeof index !== 'function') throw new TypeError('index must be a function or false.');
  if (typeof attribution !== 'boolean') throw new TypeError('attribution must be a boolean.');
  validateBrowserView(browserView);
  validateMatch(match);
  const canonicalOrigin = validateOrigin(origin);
  const normalizedAsk = validateAskConfig(ask);
  validateOptionalMarkdown(markdownHeader, 'markdownHeader');
  validateOptionalMarkdown(markdownFooter, 'markdownFooter');
  if (typeof cacheControl !== 'function') validateCacheControl(cacheControl);
  if (typeof notFound !== 'string' && typeof notFound !== 'function') throw new TypeError('notFound must be a string or a function.');
  const vary = userAgentMatchers(userAgents).length ? 'Accept, User-Agent' : 'Accept';
  const serveIndex = index !== false;
  const effectiveExclude = exclude ?? defaultExclude;
  return async function handleMarkdown(request) {
    if (normalizedAsk && matchesAskPath(new URL(request.url).pathname, normalizedAsk.path)) {
      return proxyAskRequest(request, normalizedAsk);
    }
    const target = resolveMarkdownRequest(request, { exclude: effectiveExclude, userAgents, match, index: serveIndex, ...(normalizedAsk ? { ask: normalizedAsk } : {}) });
    if (!target) return null;
    const context = { ...target, request };
    let body = target.index ? (typeof index === 'function' ? await index(context) : null) : await resolve(context);
    const missing = body === null || body === undefined;
    if (!missing && typeof body !== 'string') throw new TypeError('Markdown resolvers must return a string or null.');
    if (missing) {
      body = typeof notFound === 'function' ? await notFound(context) : notFound;
      if (typeof body !== 'string') throw new TypeError('notFound must return a string.');
    } else if (target.index && attribution) {
      body += gaugeAttribution;
    } else if (!target.index) {
      body = injectMarkdown(body, {
        header: markdownHeader,
        footer: markdownFooter,
        ask: normalizedAsk,
        origin: canonicalOrigin,
      });
    }
    let resolvedCacheControl = 'no-store';
    if (!missing) {
      if (typeof cacheControl === 'function') {
        const value = await cacheControl(context);
        resolvedCacheControl = value === null || value === undefined ? 'no-store' : validateCacheControl(value);
      } else {
        resolvedCacheControl = cacheControl;
      }
    }
    const headers = {
      'Content-Type': target.index ? 'text/plain; charset=utf-8' : 'text/markdown; charset=utf-8',
      'Cache-Control': resolvedCacheControl,
      Vary: vary,
      'X-Content-Type-Options': 'nosniff',
    };
    if (!target.index && !missing) {
      const canonical = new URL(request.url);
      canonical.pathname = target.pathname;
      const canonicalHref = canonicalOrigin
        ? `${canonicalOrigin}${canonical.pathname}${canonical.search}`
        : `${canonical.pathname}${canonical.search}`;
      headers.Link = `${markdownDiscovery(canonical)}, <${canonicalHref}>; rel="canonical"`;
    }
    if (browserView === 'pretty-markdown' && !target.index && /\.md\/?$/.test(new URL(request.url).pathname) && wantsPrettyMarkdown(request.headers.get('accept'))) {
      body = renderPrettyMarkdown(body);
      headers['Content-Type'] = 'text/html; charset=utf-8';
      headers['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
    }
    return new Response(request.method === 'HEAD' ? null : body, { status: missing ? 404 : 200, headers });
  };
}
