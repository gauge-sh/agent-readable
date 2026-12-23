import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createNodeMarkdownHandler } from '../src/node.js';

test('Node adapter preserves downstream APIs and merges final framework headers', async t => {
  let appRequests = 0;
  const handle = createNodeMarkdownHandler({
    origin: 'http://localhost',
    resolve: ({ pathname, searchParams, request }) => pathname === '/docs' ? `# ${searchParams.get('q')} ${request.headers.get('cookie') || ''}` : null,
  }, (req, res) => {
    appRequests++;
    if (req.url.startsWith('/api/')) { res.setHeader('Content-Type', 'application/json'); res.end('{"ok":true}'); return; }
    if (req.url === '/style.css') { res.setHeader('Content-Type', 'text/css'); res.end('body{}'); return; }
    res.setHeader('Vary', 'rsc, Accept-Encoding'); // Reproduces framework replacement.
    res.setHeader('Content-Type', 'text/plain');
    res.setHeader('Link', '</style.css>; rel="preload"');
    if (req.url === '/array') res.writeHead(200, ['Content-Type', 'text/html', 'Set-Cookie', 'a=1', 'Set-Cookie', 'b=2']);
    else res.writeHead(200, { 'Content-Type': 'text/html', Vary: 'rsc, Accept-Encoding' });
    res.end('<html>Page</html>');
  });
  const server = createServer((req, res) => { handle(req, res).catch(() => { res.writeHead(500); res.end(); }); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const path of ['/docs', '/array']) {
    const response = await fetch(base + path, { headers: { Accept: 'text/html' } });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^text\/html$/);
    const vary = response.headers.get('vary').toLowerCase().split(',').map(v => v.trim());
    for (const token of ['rsc', 'accept-encoding', 'accept']) assert.ok(vary.includes(token));
    assert.match(response.headers.get('link'), /preload/);
    assert.match(response.headers.get('link'), /text\/markdown/);
    if (path === '/array') assert.equal(response.headers.getSetCookie().length, 2);
  }
  const before = appRequests;
  const markdown = await fetch(base + '/docs?q=filter', { headers: { Accept: 'text/x-markdown', Cookie: 'session=abc' } });
  assert.equal(await markdown.text(), '# filter session=abc');
  assert.equal(appRequests, before);
  assert.equal((await fetch(base + '/missing.md')).status, 404);
  assert.equal(await (await fetch(base + '/docs.md', { method: 'HEAD' })).text(), '');
  const api = await fetch(base + '/api/og', { headers: { Accept: 'text/markdown' } });
  assert.deepEqual(await api.json(), { ok: true });
  assert.equal(api.headers.get('vary'), null);
  assert.equal((await fetch(base + '/style.css')).headers.get('content-type'), 'text/css');
  assert.equal((await fetch(base + '/docs', { method: 'POST' })).status, 200);
});

test('Node adapter respects match, index: false, cacheControl, and custom notFound', async t => {
  const handle = createNodeMarkdownHandler({
    origin: 'http://localhost',
    match: pathname => pathname.startsWith('/posts/'),
    userAgents: true,
    index: false,
    cacheControl: 'public, s-maxage=3600',
    notFound: '# Not here\n',
    resolve: ({ pathname }) => pathname === '/posts/a' ? '# Post A\n' : null,
  }, (req, res) => {
    res.writeHead(200, { 'Content-Type': req.url === '/llms.txt' ? 'text/plain' : 'text/html' });
    res.end(req.url === '/llms.txt' ? '# Existing llms' : '<html>App</html>');
  });
  const server = createServer((req, res) => { handle(req, res).catch(() => { res.writeHead(500); res.end(); }); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;

  // Uncovered home page serves HTML even for curl, with no Link/Vary added.
  const home = await fetch(base + '/', { headers: { 'User-Agent': 'curl/8.0' } });
  assert.equal(await home.text(), '<html>App</html>');
  assert.equal(home.headers.get('link'), null);
  assert.equal(home.headers.get('vary'), null);

  // Existing /llms.txt is preserved.
  assert.equal(await (await fetch(base + '/llms.txt')).text(), '# Existing llms');

  // Covered HTML page gets Vary and Link.
  const postHtml = await fetch(base + '/posts/a', { headers: { Accept: 'text/html' } });
  assert.equal(postHtml.headers.get('vary'), 'Accept, User-Agent');
  assert.match(postHtml.headers.get('link'), /\/posts\/a\.md/);

  // Covered Markdown page gets custom Cache-Control; missing covered post gets custom 404 + no-store.
  const postMd = await fetch(base + '/posts/a', { headers: { 'User-Agent': 'curl/8.0' } });
  assert.equal(await postMd.text(), '# Post A\n');
  assert.equal(postMd.headers.get('cache-control'), 'public, s-maxage=3600');
  const missing = await fetch(base + '/posts/missing.md');
  assert.equal(missing.status, 404);
  assert.equal(await missing.text(), '# Not here\n');
  assert.equal(missing.headers.get('cache-control'), 'no-store');
});

test('Node adapter streams Ask POST and SSE chunk-by-chunk, strips credentials, and decorates Markdown', async t => {
  const received = [];
  let releaseSecond;
  const secondGate = new Promise(resolve => { releaseSecond = resolve; });

  const upstream = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    received.push({ method: req.method, url: req.url, headers: req.headers, body });
    if (req.url.includes('sse=1')) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        'Set-Cookie': 'upstream=secret',
      });
      res.write('data: event-1\n\n');
      await secondGate;
      res.write('data: event-2\n\n');
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': 'drop=1' });
    res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ method: req.method, body }));
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  const endpoint = `http://127.0.0.1:${upstream.address().port}/nlweb`;

  let appPostCount = 0;
  const handle = createNodeMarkdownHandler({
    origin: 'http://localhost',
    ask: { endpoint },
    markdownHeader: '> Node header',
    markdownFooter: '> Node footer',
    resolve: ({ pathname }) => pathname === '/docs' ? '# Docs\n\nContent.\n' : null,
  }, (req, res) => {
    if (req.method === 'POST') appPostCount++;
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html>App</html>');
  });
  const server = createServer((req, res) => { handle(req, res).catch(() => { res.writeHead(500); res.end(); }); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;

  // POST /ask with JSON body + SSE streaming receives chunk 1 before chunk 2 is emitted.
  const sseRes = await fetch(`${base}/ask/?sse=1`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: 'session=secret', Authorization: 'Bearer nope' },
    body: JSON.stringify({ query: 'how does it work?' }),
  });
  assert.equal(sseRes.status, 200);
  assert.match(sseRes.headers.get('content-type'), /text\/event-stream/);
  assert.equal(sseRes.headers.get('set-cookie'), null);
  const reader = sseRes.body.getReader();
  const decoder = new TextDecoder();
  const first = await reader.read();
  assert.equal(first.done, false);
  assert.match(decoder.decode(first.value), /data: event-1/);
  releaseSecond();
  let rest = '';
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    rest += decoder.decode(chunk.value, { stream: true });
  }
  assert.match(rest, /data: event-2/);
  assert.equal(received[0].method, 'POST');
  assert.equal(received[0].body, JSON.stringify({ query: 'how does it work?' }));
  assert.equal(received[0].headers.cookie, undefined);
  assert.equal(received[0].headers.authorization, undefined);
  assert.equal(appPostCount, 0);

  // GET, HEAD, OPTIONS, and 405 on /ask.
  const getRes = await fetch(`${base}/ask?query=ping`);
  assert.deepEqual(await getRes.json(), { method: 'GET', body: '' });
  const headRes = await fetch(`${base}/ask`, { method: 'HEAD' });
  assert.equal(headRes.status, 200);
  assert.equal(await headRes.text(), '');
  assert.equal((await fetch(`${base}/ask`, { method: 'OPTIONS' })).status, 204);
  assert.equal((await fetch(`${base}/ask`, { method: 'DELETE' })).status, 405);

  // Non-ask POST still goes directly to downstream app.
  const appPost = await fetch(`${base}/docs`, { method: 'POST', body: 'ok' });
  assert.equal(appPost.status, 200);
  assert.equal(appPostCount, 1);

  // Markdown responses are decorated with header, Ask discovery, and footer.
  const md = await (await fetch(`${base}/docs.md`)).text();
  assert.match(md, /^> Node header\n\n> Ask questions about this site.*http:\/\/localhost\/ask.*\n\n# Docs\n\nContent\.\n\n> Node footer\n$/);

  // Descendant HTML routes beneath ask.path still receive Markdown discovery headers.
  const askChildHtml = await fetch(`${base}/ask/faq`, { headers: { Accept: 'text/html' } });
  assert.equal(askChildHtml.status, 200);
  assert.equal(askChildHtml.headers.get('link'), '</ask/faq.md>; rel="alternate"; type="text/markdown"');
});
