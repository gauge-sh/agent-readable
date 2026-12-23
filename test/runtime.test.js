import test from 'node:test';
import assert from 'node:assert/strict';
import { createMarkdownHandler, resolveMarkdownRequest, prefersMarkdown, markdownDiscovery, applyMarkdownHeaders } from '../src/runtime.js';

const request = (path, accept = '*/*', method = 'GET') => new Request(`https://example.com${path}`, { method, headers: { Accept: accept } });

test('runtime negotiation preserves explicit Markdown preferences and rejects malformed quality values', () => {
  for (const accept of ['text/markdown', 'text/x-markdown', 'text/markdown; charset=utf-8', 'text/html;q=0.4, text/markdown;q=0.8', 'text/markdown, text/html', 'TEXT/MARKDOWN', 'text/*;q=1,text/html;q=0,text/markdown;q=0.5']) assert.equal(prefersMarkdown(accept), true, accept);
  for (const accept of ['', '*/*', 'text/*', 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'text/markdown;q=0', 'text/markdown;q=0.5,text/html', 'text/markdown;q=bad', 'text/markdown;q=2', 'text/x-component', 'text/markdown;q=', 'text/markdown;q=-1', 'text/markdown;q=0.1234', 'text/markdown;q=1;q=0', 'text/markdown;q=0.5,application/xhtml+xml;q=0.8']) assert.equal(prefersMarkdown(accept), false, accept);
});

test('runtime keeps methods, assets, APIs and HTML requests with the host app', () => {
  for (const path of ['/logo.svg', '/styles.css', '/api/markdown', '/api/og', '/_next/data']) assert.equal(resolveMarkdownRequest(request(path, 'text/markdown')), null);
  for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) assert.equal(resolveMarkdownRequest(request('/docs.md', 'text/markdown', method)), null);
  assert.equal(resolveMarkdownRequest(request('/docs', 'text/html')), null);
  assert.equal(resolveMarkdownRequest(request('/private.md'), { exclude: ['/private.md'] }), null);
});

test('runtime handles suffix aliases, async custom content, query filters and discovery', async () => {
  const handle = createMarkdownHandler({ resolve: async ({ pathname, searchParams }) => pathname === '/' ? `# Directory\n\nFilter: ${searchParams.get('q') || 'all'}\n` : pathname === '/docs' ? '# Entirely custom\n' : null, index: () => '# Site index\n' });
  for (const url of ['/index.md?q=surge', '/.md?q=surge', '/?q=surge']) {
    const response = await handle(request(url, 'text/markdown'));
    assert.equal(response.status, 200);
    assert.equal(await response.text(), '# Directory\n\nFilter: surge\n');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('vary'), 'Accept');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('link'), '</index.md?q=surge>; rel="alternate"; type="text/markdown", </?q=surge>; rel="canonical"');
  }
  for (const path of ['/docs.md', '/docs/']) {
    const res = await handle(request(path, 'text/x-markdown'));
    assert.equal(await res.text(), '# Entirely custom\n');
    assert.equal(res.headers.get('link'), '</docs.md>; rel="alternate"; type="text/markdown", </docs>; rel="canonical"');
  }
  const withOrigin = createMarkdownHandler({ origin: 'https://docs.example', resolve: () => '# Docs\n' });
  assert.equal((await withOrigin(request('/docs.md'))).headers.get('link'), '</docs.md>; rel="alternate"; type="text/markdown", <https://docs.example/docs>; rel="canonical"');
  assert.throws(() => createMarkdownHandler({ origin: 'https://docs.example/sub', resolve: () => '# Docs\n' }), /origin/);
  for (const path of ['/lm.txt', '/llms.txt']) {
    const res = await handle(request(path));
    assert.equal(await res.text(), '# Site index\n');
    assert.equal(res.headers.get('link'), null);
  }
  assert.equal(markdownDiscovery('https://example.com/docs/?q=hello'), '</docs.md?q=hello>; rel="alternate"; type="text/markdown"');
});

test('runtime preserves HEAD/404 behavior and leaves index attribution opt-in', async () => {
  const handle = createMarkdownHandler({ resolve: ({ pathname }) => pathname === '/' ? '# Root\n' : null });
  for (const path of ['/missing.md', '/missing']) {
    const response = await handle(request(path, 'text/markdown'));
    assert.equal(response.status, 404);
    assert.match(response.headers.get('content-type'), /^text\/markdown/);
    assert.equal(await response.text(), '# Page not found\n');
  }
  for (const path of ['/index.md', '/missing.md', '/llms.txt']) {
    const response = await handle(request(path, '*/*', 'HEAD'));
    assert.equal(response.status, path === '/index.md' ? 200 : 404);
    assert.equal(await response.text(), '');
  }
  const attributed = createMarkdownHandler({ resolve: () => '# Original\n', index: () => '# Index\n', attribution: true });
  assert.match(await (await attributed(request('/llms.txt'))).text(), /\[Gauge\]/);
  assert.equal(await (await attributed(request('/docs.md'))).text(), '# Original\n');
  assert.equal(await handle(request('/')), null);
});

test('runtime propagates resolver failures instead of disguising them as missing pages', async () => {
  assert.throws(() => createMarkdownHandler(), /resolve/);
  const fail = createMarkdownHandler({ resolve: () => { throw new Error('database unavailable'); } });
  await assert.rejects(fail(request('/docs.md')), /database unavailable/);
  await assert.rejects(createMarkdownHandler({ resolve: () => ({ invalid: true }) })(request('/docs.md')), /string or null/);
});

test('runtime supports match predicate, index opt-out, cacheControl, and custom notFound', async () => {
  const handle = createMarkdownHandler({
    match: pathname => pathname.startsWith('/posts/'),
    userAgents: true,
    index: false,
    cacheControl: 'public, s-maxage=3600, stale-while-revalidate=86400',
    notFound: ({ pathname }) => `# Missing: ${pathname}\n`,
    resolve: ({ pathname }) => pathname === '/posts/hello' ? '# Hello\n' : null,
  });

  // Uncovered pages delegate to the host app, even for matching user agents and explicit .md URLs.
  for (const req of [
    new Request('https://example.com/', { headers: { 'User-Agent': 'curl/8.0' } }),
    new Request('https://example.com/', { headers: { Accept: 'text/markdown' } }),
    new Request('https://example.com/index.md'),
    new Request('https://example.com/about.md'),
    new Request('https://example.com/llms.txt'),
    new Request('https://example.com/lm.txt'),
  ]) {
    assert.equal(await handle(req), null, req.url);
  }

  // Covered pages get Markdown with custom Cache-Control.
  const ok = await handle(new Request('https://example.com/posts/hello', { headers: { 'User-Agent': 'claude-code/2.0' } }));
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), '# Hello\n');
  assert.equal(ok.headers.get('cache-control'), 'public, s-maxage=3600, stale-while-revalidate=86400');
  assert.equal(ok.headers.get('vary'), 'Accept, User-Agent');

  // Covered but missing pages return custom 404 body and keep Cache-Control: no-store.
  const missing = await handle(new Request('https://example.com/posts/missing.md'));
  assert.equal(missing.status, 404);
  assert.equal(await missing.text(), '# Missing: /posts/missing\n');
  assert.equal(missing.headers.get('cache-control'), 'no-store');

  // Dynamic cacheControl callback can return a header or fall back to no-store.
  const dynamic = createMarkdownHandler({
    resolve: ({ pathname }) => `# ${pathname}`,
    cacheControl: ({ pathname }) => pathname === '/public' ? 'public, max-age=60' : null,
    notFound: '# Custom 404\n',
  });
  assert.equal((await dynamic(request('/public.md'))).headers.get('cache-control'), 'public, max-age=60');
  assert.equal((await dynamic(request('/private.md'))).headers.get('cache-control'), 'no-store');

  // Validation guards.
  assert.throws(() => createMarkdownHandler({ resolve: () => '', match: '/posts' }), /match/);
  assert.throws(() => createMarkdownHandler({ resolve: () => '', index: true }), /index/);
  assert.throws(() => createMarkdownHandler({ resolve: () => '', cacheControl: '' }), /cacheControl/);
  assert.throws(() => createMarkdownHandler({ resolve: () => '', cacheControl: 'public\r\nX-Bad: 1' }), /cacheControl/);
  assert.throws(() => createMarkdownHandler({ resolve: () => '', notFound: 123 }), /notFound/);
});

test('applyMarkdownHeaders merges Vary and Link only for eligible covered responses', () => {
  const options = { match: pathname => pathname.startsWith('/posts/'), userAgents: true };

  // Covered 200 response gets Vary (deduped) and Link (preserving existing).
  const ok = new Response('<html></html>', { status: 200, headers: { Vary: 'RSC', Link: '</app.js>; rel="preload"' } });
  applyMarkdownHeaders(request('/posts/hello?tab=1', 'text/html'), ok, options);
  assert.equal(ok.headers.get('vary'), 'RSC, Accept, User-Agent');
  assert.equal(ok.headers.get('link'), '</app.js>; rel="preload", </posts/hello.md?tab=1>; rel="alternate"; type="text/markdown"');
  // Calling twice does not duplicate Link or Vary entries.
  applyMarkdownHeaders(request('/posts/hello?tab=1', 'text/html'), ok, options);
  assert.equal(ok.headers.get('vary'), 'RSC, Accept, User-Agent');
  assert.equal(ok.headers.get('link'), '</app.js>; rel="preload", </posts/hello.md?tab=1>; rel="alternate"; type="text/markdown"');

  // Uncovered page is untouched.
  const uncovered = new Response('<html></html>', { status: 200, headers: { Vary: 'RSC' } });
  applyMarkdownHeaders(request('/', 'text/html'), uncovered, options);
  assert.equal(uncovered.headers.get('vary'), 'RSC');
  assert.equal(uncovered.headers.get('link'), null);

  // Redirect response does not get alternate Link header.
  const redirect = new Response(null, { status: 307, headers: { Location: '/sign-in' } });
  applyMarkdownHeaders(request('/posts/private', 'text/html'), redirect, options);
  assert.equal(redirect.headers.get('vary'), 'Accept, User-Agent');
  assert.equal(redirect.headers.get('link'), null);

  // Wildcard Vary is preserved as-is.
  const wildcard = new Response('<html></html>', { status: 200, headers: { Vary: '*' } });
  applyMarkdownHeaders(request('/posts/hello', 'text/html'), wildcard, options);
  assert.equal(wildcard.headers.get('vary'), '*');

  // Null/undefined response passes through safely.
  assert.equal(applyMarkdownHeaders(request('/posts/hello'), null, options), null);
});

test('runtime handles ask proxy ahead of GET/HEAD, injects Markdown header/footer/Ask, and excludes ask.path', async t => {
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    seen.push({ href: url.href, method: init.method, headers: Object.fromEntries(init.headers.entries()) });
    return new Response(`proxied:${init.method}`, { status: 200, headers: { 'Content-Type': 'text/markdown', 'Set-Cookie': 'drop=1' } });
  });

  const ask = { endpoint: 'https://ask.example.com/ask', path: '/ask' };
  const handle = createMarkdownHandler({
    origin: 'https://example.com',
    ask,
    markdownHeader: '> Runtime header',
    markdownFooter: '> Runtime footer',
    resolve: ({ pathname }) => pathname === '/docs' ? '# Docs\n\nBody.\n' : null,
    index: () => '# Custom index\n',
  });

  // Ask intercepts POST, GET, HEAD, OPTIONS, and rejects PUT.
  const post = await handle(new Request('https://example.com/ask?query=hi', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: 'a=1', Authorization: 'Bearer x' },
    body: '{"query":"hi"}',
  }));
  assert.equal(post.status, 200);
  assert.equal(post.headers.get('set-cookie'), null);
  assert.equal(await post.text(), 'proxied:POST');
  assert.equal(seen[0].href, 'https://ask.example.com/ask?query=hi');
  assert.equal(seen[0].headers.cookie, undefined);
  assert.equal(seen[0].headers.authorization, undefined);

  assert.equal((await handle(new Request('https://example.com/ask/', { method: 'OPTIONS' }))).status, 204);
  assert.equal((await handle(new Request('https://example.com/ask', { method: 'PUT' }))).status, 405);

  // Markdown page gets header, Ask discovery, and footer; index and 404 stay untouched.
  const docs = await (await handle(request('/docs.md'))).text();
  assert.match(docs, /^> Runtime header\n\n> Ask questions about this site.*https:\/\/example\.com\/ask.*\n\n# Docs\n\nBody\.\n\n> Runtime footer\n$/);
  assert.equal(await (await handle(request('/llms.txt'))).text(), '# Custom index\n');
  assert.equal(await (await handle(request('/missing.md'))).text(), '# Page not found\n');

  // resolveMarkdownRequest and applyMarkdownHeaders exclude exact ask.path (and /ask.md) without excluding descendants.
  assert.equal(resolveMarkdownRequest(request('/ask', 'text/markdown'), { ask }), null);
  assert.equal(resolveMarkdownRequest(request('/ask/', 'text/markdown'), { ask }), null);
  assert.equal(resolveMarkdownRequest(request('/ask.md'), { ask }), null);
  assert.equal(resolveMarkdownRequest(request('/ask/faq', 'text/markdown'), { ask })?.pathname, '/ask/faq');
  assert.equal(resolveMarkdownRequest(request('/ask/faq.md'), { ask })?.pathname, '/ask/faq');
  const res = new Response('<html></html>', { status: 200 });
  applyMarkdownHeaders(request('/ask', 'text/html'), res, { ask });
  assert.equal(res.headers.get('link'), null);
  const childRes = new Response('<html></html>', { status: 200 });
  applyMarkdownHeaders(request('/ask/faq', 'text/html'), childRes, { ask });
  assert.equal(childRes.headers.get('link'), '</ask/faq.md>; rel="alternate"; type="text/markdown"');
});
