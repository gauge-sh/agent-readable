import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  validateAskConfig,
  matchesAskPath,
  formatAskUrl,
  formatAskDiscoveryText,
  formatAskLlmsSection,
  createAskProxy,
} from '../src/ask.js';
import { build, check, checkAsk, checkLocal } from '../src/index.js';

const execFileAsync = promisify(execFile);
const cliPath = path.resolve('src/cli.js');

test('validateAskConfig normalizes valid options and rejects invalid or unknown options', () => {
  assert.equal(validateAskConfig(undefined), null);

  const basic = validateAskConfig({ endpoint: 'https://ask.example.com/ask' });
  assert.deepEqual(basic, {
    endpoint: 'https://ask.example.com/ask',
    path: '/ask',
    discovery: { placement: 'header', llms: true },
  });
  // Idempotent on normalized config.
  assert.deepEqual(validateAskConfig(basic), basic);

  const custom = validateAskConfig({
    endpoint: 'http://127.0.0.1:4000/v1/ask',
    path: '/docs/ask/',
    discovery: { placement: 'footer', text: '  Query our docs at /docs/ask  ', llms: false },
  });
  assert.deepEqual(custom, {
    endpoint: 'http://127.0.0.1:4000/v1/ask',
    path: '/docs/ask',
    discovery: { placement: 'footer', text: 'Query our docs at /docs/ask', llms: false },
  });

  const disabled = validateAskConfig({ endpoint: 'https://ask.example.com/ask', discovery: false });
  assert.deepEqual(disabled.discovery, { placement: 'none', llms: false });

  const enabled = validateAskConfig({ endpoint: 'https://ask.example.com/ask', discovery: true });
  assert.deepEqual(enabled.discovery, { placement: 'header', llms: true });

  // Invalid configurations.
  for (const bad of [
    null,
    false,
    [],
    'https://ask.example.com/ask',
    {},
    { endpoint: '' },
    { endpoint: 'ftp://ask.example.com/ask' },
    { endpoint: 'https://user:pass@ask.example.com/ask' },
    { endpoint: 'https://ask.example.com/ask?foo=1' },
    { endpoint: 'https://ask.example.com/ask#frag' },
    { endpoint: 'https://ask.example.com/ask', mode: 'external' },
    { endpoint: 'https://ask.example.com/ask', path: '/' },
    { endpoint: 'https://ask.example.com/ask', path: 'ask' },
    { endpoint: 'https://ask.example.com/ask', path: '//ask' },
    { endpoint: 'https://ask.example.com/ask', path: '/ask?q=1' },
    { endpoint: 'https://ask.example.com/ask', path: '/a/../ask' },
    { endpoint: 'https://ask.example.com/ask', path: '/ask.md' },
    { endpoint: 'https://ask.example.com/ask', discovery: 'header' },
    { endpoint: 'https://ask.example.com/ask', discovery: { placement: 'top' } },
    { endpoint: 'https://ask.example.com/ask', discovery: { text: '   ' } },
    { endpoint: 'https://ask.example.com/ask', discovery: { llms: 'yes' } },
    { endpoint: 'https://ask.example.com/ask', discovery: { unknown: true } },
  ]) {
    assert.throws(() => validateAskConfig(bad), `Expected error for ${JSON.stringify(bad)}`);
  }
});

test('matchesAskPath and formatting helpers handle exact and trailing-slash routes', () => {
  assert.equal(matchesAskPath('/ask'), true);
  assert.equal(matchesAskPath('/ask/'), true);
  assert.equal(matchesAskPath('/asking'), false);
  assert.equal(matchesAskPath('/ask/more'), false);
  assert.equal(matchesAskPath('/v1/ask', '/v1/ask'), true);
  assert.equal(matchesAskPath('/v1/ask/', '/v1/ask'), true);
  assert.equal(matchesAskPath('/ask', '/v1/ask'), false);

  const ask = validateAskConfig({ endpoint: 'https://ask.example.com/ask' });
  assert.equal(formatAskUrl(ask, 'https://example.com'), 'https://example.com/ask');
  assert.equal(formatAskUrl(ask, null), '/ask');
  assert.match(formatAskDiscoveryText(ask, 'https://example.com'), /https:\/\/example\.com\/ask/);
  assert.match(formatAskLlmsSection(ask, 'https://example.com'), /^## Ask\n\n.*https:\/\/example\.com\/ask/);
});

test('createAskProxy strips credentials, preserves GET/POST/HEAD/SSE, handles OPTIONS/405/redirects/502', async t => {
  const received = [];
  let releaseSecondChunk;
  const secondChunkGate = new Promise(resolve => { releaseSecondChunk = resolve; });

  const upstream = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    received.push({ method: req.method, url: req.url, headers: req.headers, body });

    if (req.url.includes('mode=sse')) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        'Set-Cookie': 'upstream_secret=1; HttpOnly',
        'X-Custom-Header': 'keep-me',
        'Connection': 'keep-alive, x-hop-secret',
        'X-Hop-Secret': 'strip-me',
      });
      res.write('data: {"chunk":1}\n\n');
      await secondChunkGate;
      res.write('data: {"chunk":2}\n\n');
      res.end();
      return;
    }
    if (req.url.includes('mode=redirect')) {
      res.writeHead(302, { Location: 'https://other.example/redirected' });
      res.end();
      return;
    }
    if (req.url.includes('mode=degraded')) {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Upstream-Mode': 'list',
        'X-Upstream-Status': 'degraded',
        'X-RateLimit-Reset': '2027-01-01T00:00:00Z',
      });
      res.end(JSON.stringify({ mode: 'list', results: [] }));
      return;
    }
    if (req.url.includes('mode=overloaded')) {
      res.writeHead(503, {
        'Content-Type': 'application/json; charset=utf-8',
        'Retry-After': '1',
        'X-Upstream-Mode': 'list',
      });
      res.end(JSON.stringify({ error: 'Service overloaded' }));
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Set-Cookie': 'session=nope',
      NEL: '{"report_to":"default"}',
      'Report-To': '{"group":"default"}',
      'X-Answer': 'ok',
    });
    res.end(req.method === 'HEAD' ? undefined : `# Answer\n\nMethod: ${req.method}\nBody: ${body}\n`);
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  const endpoint = `http://127.0.0.1:${upstream.address().port}/upstream/ask`;

  const proxy = createAskProxy({ endpoint });

  // Non-matching path returns null without calling upstream.
  assert.equal(await proxy(new Request('https://site.example/docs')), null);
  assert.equal(received.length, 0);

  // OPTIONS returns 204 locally without hitting upstream.
  const optsRes = await proxy(new Request('https://site.example/ask', { method: 'OPTIONS' }));
  assert.equal(optsRes.status, 204);
  assert.equal(optsRes.headers.get('allow'), 'GET, POST, HEAD, OPTIONS');
  assert.equal(received.length, 0);

  // Unsupported method returns 405 JSON without hitting upstream.
  const putRes = await proxy(new Request('https://site.example/ask', { method: 'PUT', body: '{}' }));
  assert.equal(putRes.status, 405);
  assert.equal(putRes.headers.get('allow'), 'GET, POST, HEAD, OPTIONS');
  assert.deepEqual(await putRes.json(), { error: 'Method not allowed' });
  assert.equal(received.length, 0);

  // GET preserves query params, forwards allowlisted headers, strips sensitive headers & Set-Cookie.
  const getRes = await proxy(new Request('https://site.example/ask?query=pricing&format=markdown', {
    method: 'GET',
    headers: {
      Accept: 'text/markdown',
      'Accept-Language': 'en-US',
      'User-Agent': 'test-agent/1.0',
      'Last-Event-ID': 'evt-42',
      Cookie: 'session=secret',
      Authorization: 'Bearer super-secret',
      'X-Forwarded-Host': 'evil.example',
      'X-Secret-Header': 'do-not-forward',
    },
  }));
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get('set-cookie'), null);
  assert.equal(getRes.headers.get('nel'), null);
  assert.equal(getRes.headers.get('report-to'), null);
  assert.equal(getRes.headers.get('x-answer'), 'ok');
  assert.match(await getRes.text(), /Method: GET/);
  assert.equal(received[0].url, '/upstream/ask?query=pricing&format=markdown');
  assert.equal(received[0].headers.accept, 'text/markdown');
  assert.equal(received[0].headers['accept-language'], 'en-US');
  assert.equal(received[0].headers['user-agent'], 'test-agent/1.0');
  assert.equal(received[0].headers['last-event-id'], 'evt-42');
  assert.equal(received[0].headers.cookie, undefined);
  assert.equal(received[0].headers.authorization, undefined);
  assert.equal(received[0].headers['x-forwarded-host'], undefined);
  assert.equal(received[0].headers['x-secret-header'], undefined);

  // HEAD on trailing slash /ask/ returns headers and empty body.
  const headRes = await proxy(new Request('https://site.example/ask/?query=head', { method: 'HEAD' }));
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get('x-answer'), 'ok');
  assert.equal(await headRes.text(), '');

  // POST streams SSE chunk-by-chunk before upstream finishes, strips hop-by-hop & Set-Cookie.
  const sseRes = await proxy(new Request('https://site.example/ask/?mode=sse', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      Cookie: 'secret=1',
      Authorization: 'Bearer nope',
    },
    body: JSON.stringify({ query: 'stream please' }),
  }));
  assert.equal(sseRes.status, 200);
  assert.match(sseRes.headers.get('content-type'), /text\/event-stream/);
  assert.equal(sseRes.headers.get('set-cookie'), null);
  assert.equal(sseRes.headers.get('x-hop-secret'), null);
  assert.equal(sseRes.headers.get('x-custom-header'), 'keep-me');
  const reader = sseRes.body.getReader();
  const decoder = new TextDecoder();
  const first = await reader.read();
  assert.equal(first.done, false);
  assert.match(decoder.decode(first.value), /"chunk":1/);
  // Release second chunk only after verifying first chunk streamed immediately.
  releaseSecondChunk();
  let rest = '';
  while (true) {
    const next = await reader.read();
    if (next.done) break;
    rest += decoder.decode(next.value, { stream: true });
  }
  assert.match(rest, /"chunk":2/);
  const sseReceived = received.at(-1);
  assert.equal(sseReceived.method, 'POST');
  assert.equal(sseReceived.body, JSON.stringify({ query: 'stream please' }));
  assert.equal(sseReceived.headers.cookie, undefined);
  assert.equal(sseReceived.headers.authorization, undefined);

  // Redirects are not followed (redirect: 'manual').
  const redirectRes = await proxy(new Request('https://site.example/ask?mode=redirect'));
  assert.equal(redirectRes.status, 302);
  assert.equal(redirectRes.headers.get('location'), 'https://other.example/redirected');

  // Custom upstream metadata headers pass through verbatim.
  const degradedRes = await proxy(new Request('https://site.example/ask?mode=degraded'));
  assert.equal(degradedRes.status, 200);
  assert.equal(degradedRes.headers.get('x-upstream-mode'), 'list');
  assert.equal(degradedRes.headers.get('x-upstream-status'), 'degraded');
  assert.equal(degradedRes.headers.get('x-ratelimit-reset'), '2027-01-01T00:00:00Z');
  assert.deepEqual(await degradedRes.json(), { mode: 'list', results: [] });

  // Upstream 503 preserves status, Retry-After, custom headers, and body without remapping to 502.
  const overloadedRes = await proxy(new Request('https://site.example/ask?mode=overloaded'));
  assert.equal(overloadedRes.status, 503);
  assert.equal(overloadedRes.headers.get('retry-after'), '1');
  assert.equal(overloadedRes.headers.get('x-upstream-mode'), 'list');
  assert.deepEqual(await overloadedRes.json(), { error: 'Service overloaded' });

  // Network failure returns 502 JSON.
  const failingProxy = createAskProxy(
    { endpoint: 'https://ask.example.com/ask' },
    { fetch: async () => { throw new TypeError('fetch failed'); } },
  );
  const badGateway = await failingProxy(new Request('https://site.example/ask?query=down'));
  assert.equal(badGateway.status, 502);
  assert.equal(badGateway.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await badGateway.json(), { error: 'Upstream ask endpoint unavailable' });

  // Client abort signal propagates to upstream fetch.
  const controller = new AbortController();
  let observedSignal;
  const abortingProxy = createAskProxy(
    { endpoint: 'https://ask.example.com/ask' },
    {
      fetch: async (_url, init) => {
        observedSignal = init.signal;
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        });
      },
    },
  );
  const pending = abortingProxy(new Request('https://site.example/ask?query=abort', { signal: controller.signal }));
  controller.abort();
  const abortedRes = await pending;
  assert.equal(observedSignal.aborted, true);
  assert.equal(abortedRes.status, 502);
});

test('checkAsk probes with HEAD, falls back to GET on 405/501 (including SSE), and rejects bad status, HTML, or cross-origin redirects', async t => {
  const seen = [];
  const sseSockets = new Set();
  const server = createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, bypass: req.headers['x-preview-bypass'] });

    if (req.url === '/ask-md') {
      res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' });
      res.end(req.method === 'HEAD' ? undefined : '# Ask endpoint\n');
      return;
    }
    if (req.url === '/ask-json-get-only') {
      if (req.method === 'HEAD') {
        res.writeHead(405, { Allow: 'GET, POST' });
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === '/ask-sse-501') {
      if (req.method === 'HEAD') {
        res.writeHead(501);
        res.end();
        return;
      }
      sseSockets.add(req.socket);
      req.socket.once('close', () => sseSockets.delete(req.socket));
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.write('data: {"ready":true}\n\n');
      // Intentionally keep the SSE stream open to verify checkAsk cancels the body without hanging.
      return;
    }
    if (req.url === '/ask-head-404') {
      if (req.method === 'HEAD') {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' });
      res.end('# Ask Ready\n');
      return;
    }
    if (req.url.startsWith('/ask-requires-query')) {
      const parsed = new URL(req.url, 'http://127.0.0.1');
      if (!parsed.searchParams.get('query')) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Missing required query parameter' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ answer: 'ok' }));
      return;
    }
    if (req.url.startsWith('/ask-always-400')) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Bad request' }));
      return;
    }
    if (req.url === '/ask-redirect') {
      res.writeHead(308, { Location: '/ask-md' });
      res.end();
      return;
    }
    if (req.url === '/ask-cross-origin') {
      res.writeHead(302, { Location: 'https://other.example/ask' });
      res.end();
      return;
    }
    if (req.url === '/ask-html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><h1>Fallback HTML</h1>');
      return;
    }
    if (req.url === '/ask-502') {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Upstream ask endpoint unavailable' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    for (const socket of sseSockets) socket.destroy();
    server.close();
  });
  const origin = `http://127.0.0.1:${server.address().port}`;

  // HEAD 200 text/markdown passes without issuing a GET, forwarding custom headers.
  const mdRes = await checkAsk(`${origin}/ask-md`, { headers: { 'x-preview-bypass': 'token-123' } });
  assert.equal(mdRes.ok, true);
  assert.equal(mdRes.url, `${origin}/ask-md`);
  assert.deepEqual(seen.at(-1), { method: 'HEAD', url: '/ask-md', bypass: 'token-123' });

  // HEAD 405 falls back to GET 200 application/json.
  seen.length = 0;
  const jsonRes = await checkAsk(`${origin}/ask-json-get-only`);
  assert.equal(jsonRes.ok, true);
  assert.deepEqual(seen.map(s => s.method), ['HEAD', 'GET']);

  // HEAD 501 falls back to GET 200 text/event-stream and cancels the open stream immediately.
  seen.length = 0;
  const sseRes = await checkAsk(`${origin}/ask-sse-501`);
  assert.equal(sseRes.ok, true);
  assert.deepEqual(seen.map(s => s.method), ['HEAD', 'GET']);

  // HEAD 404 falls back to GET 200 for routers that do not register HEAD handlers.
  seen.length = 0;
  const head404Res = await checkAsk(`${origin}/ask-head-404`);
  assert.equal(head404Res.ok, true);
  assert.deepEqual(seen.map(s => s.method), ['HEAD', 'GET']);

  // Strict NLWeb backend returning 400 on bare HEAD/GET succeeds when retried with ?query=hello.
  seen.length = 0;
  const queryRequiredRes = await checkAsk(`${origin}/ask-requires-query`);
  assert.equal(queryRequiredRes.ok, true);
  assert.deepEqual(seen.map(s => `${s.method} ${s.url}`), [
    'HEAD /ask-requires-query',
    'GET /ask-requires-query',
    'GET /ask-requires-query?query=hello',
  ]);

  // Endpoint that still returns 400 with ?query=hello fails cleanly.
  const always400 = await checkAsk(`${origin}/ask-always-400`);
  assert.equal(always400.ok, false);
  assert.match(always400.checks[0].detail, /GET .*query=hello.*HTTP 400/);

  // Missing route (404 on both HEAD and GET) fails cleanly without retrying with ?query=hello.
  seen.length = 0;
  const missingRes = await checkAsk(`${origin}/missing-ask`);
  assert.equal(missingRes.ok, false);
  assert.deepEqual(seen.map(s => `${s.method} ${s.url}`), ['HEAD /missing-ask', 'GET /missing-ask']);
  assert.match(missingRes.checks[0].detail, /HTTP 404/);

  // Same-origin redirect succeeds.
  const sameOriginRedirect = await checkAsk(`${origin}/ask-redirect`);
  assert.equal(sameOriginRedirect.ok, true);

  // Cross-origin redirect fails cleanly.
  const crossOrigin = await checkAsk(`${origin}/ask-cross-origin`);
  assert.equal(crossOrigin.ok, false);
  assert.match(crossOrigin.checks[0].detail, /Redirect leaves the supplied origin/);

  // 200 with text/html fails content-type check with clear detail.
  const htmlFallback = await checkAsk(`${origin}/ask-html`);
  assert.equal(htmlFallback.ok, false);
  const ctCheck = htmlFallback.checks.find(c => c.name === 'Ask response content type');
  assert.equal(ctCheck.ok, false);
  assert.match(ctCheck.detail, /text\/html/);

  // 502 fails status check while reporting status code.
  const badGateway = await checkAsk(`${origin}/ask-502`);
  assert.equal(badGateway.ok, false);
  const statusCheck = badGateway.checks.find(c => c.name === 'Ask endpoint response');
  assert.equal(statusCheck.ok, false);
  assert.match(statusCheck.detail, /HTTP 502/);
});

test('check and CLI verify live /ask from --manifest, agent-readable.json, or --ask-path, while --local stays strictly offline', async t => {
  let askMode = 'ok';
  const liveAskHits = [];
  const server = createServer((req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
    if (pathname === '/' && (req.headers.accept || '').includes('text/markdown') && !/text\/markdown\s*;\s*q=0(?:\.0+)?(?:\s|,|$)/.test(req.headers.accept || '')) {
      res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', Vary: 'Accept' });
      res.end('# Live Home\n\nBody text.\n');
      return;
    }
    if (pathname === '/index.md') {
      res.writeHead(200, {
        'Content-Type': 'text/markdown; charset=utf-8',
        Vary: 'Accept',
        Link: `<http://127.0.0.1:${server.address().port}/>; rel="canonical"`,
      });
      res.end('# Live Home\n\nBody text.\n');
      return;
    }
    if (pathname === '/') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        Vary: 'Accept',
        Link: '</index.md>; rel="alternate"; type="text/markdown"',
      });
      res.end('<!doctype html><html><head><link rel="alternate" type="text/markdown" href="/index.md"></head><body><main><h1>Live Home</h1><p>Body text.</p></main></body></html>');
      return;
    }
    if (pathname === '/ask' || pathname === '/docs/ask') {
      liveAskHits.push({ method: req.method, pathname });
      if (askMode === 'fail') {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<h1>Not found</h1>');
        return;
      }
      if (req.method === 'HEAD') {
        res.writeHead(405, { Allow: 'GET, POST' });
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' });
      res.end('# Ask Ready\n');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;

  // Programmatic check without askPath omits `ask`.
  const withoutAsk = await check(origin, ['/']);
  assert.equal(withoutAsk.ok, true);
  assert.equal('ask' in withoutAsk, false);

  // Programmatic check with manifest.ask checks /ask; askPath: false opts out.
  const viaManifest = await check(origin, ['/'], { manifest: { pages: [], ask: { path: '/ask' } } });
  assert.equal(viaManifest.ok, true);
  assert.equal(viaManifest.ask.url, `${origin}/ask`);
  const optedOut = await check(origin, ['/'], { manifest: { pages: [], ask: { path: '/ask' } }, askPath: false });
  assert.equal(optedOut.ok, true);
  assert.equal('ask' in optedOut, false);

  // Invalid askPath is rejected.
  await assert.rejects(() => check(origin, ['/'], { askPath: '/' }), /askPath/);
  await assert.rejects(() => check(origin, ['/'], { askPath: 'ask' }), /askPath/);
  await assert.rejects(() => check(origin, ['/'], { askPath: '//evil.example/ask' }), /askPath/);
  await assert.rejects(() => check(origin, ['/'], { askPath: '/ask/..' }), /askPath/);
  await assert.rejects(() => check(origin, ['/'], { askPath: '/ask//nested' }), /askPath/);

  // Create a project with ask configured pointing to an unreachable local port (to verify --local never touches it).
  const cwd = await mkdtemp(path.join(tmpdir(), 'agent-readable-check-ask-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(path.join(cwd, 'out'));
  await writeFile(path.join(cwd, 'out/index.html'), '<main><h1>Live Home</h1><p>Body text.</p></main>');
  await writeFile(path.join(cwd, 'agent-readable.json'), JSON.stringify({
    site: origin,
    input: 'out',
    ask: { endpoint: 'http://127.0.0.1:1/unreachable-ask', path: '/docs/ask' },
  }));

  // 1. CLI live check auto-detects ask.path from agent-readable.json in --cwd.
  liveAskHits.length = 0;
  const { stdout: fromConfigOut } = await execFileAsync(process.execPath, [cliPath, 'check', origin, '--cwd', cwd, '--json']);
  const fromConfigJson = JSON.parse(fromConfigOut);
  assert.equal(fromConfigJson.ok, true);
  assert.equal(fromConfigJson.ask.url, `${origin}/docs/ask`);
  assert.equal(liveAskHits.some(h => h.pathname === '/docs/ask'), true);

  // 2. CLI live check with explicit --ask-path overrides config and prints human-readable PASS output.
  const { stdout: humanOut } = await execFileAsync(process.execPath, [cliPath, 'check', origin, '--cwd', cwd, '--ask-path', '/ask']);
  assert.match(humanOut, new RegExp(`PASS ${origin}/ask`));
  assert.match(humanOut, /✓ Ask endpoint response/);
  assert.match(humanOut, /✓ Ask response content type/);

  // 3. CLI live check fails with exit code 1 and clear FAIL output when /ask fails.
  askMode = 'fail';
  await assert.rejects(
    () => execFileAsync(process.execPath, [cliPath, 'check', origin, '--cwd', cwd]),
    err => {
      assert.equal(err.code, 1);
      assert.match(err.stdout, new RegExp(`FAIL ${origin}/docs/ask`));
      assert.match(err.stdout, /✗ Ask endpoint response/);
      assert.match(err.stdout, /✗ Ask response content type/);
      return true;
    },
  );
  askMode = 'ok';

  // 4. Build static Vercel output (which embeds ask in manifest) and verify:
  //    a) `check --local` stays strictly offline and omits `ask` (never hits unreachable upstream).
  //    b) `check --local --ask-path /docs/ask` fails with a clear error.
  //    c) `check <origin> --manifest .vercel/output/.agent-readable` picks up manifest.ask.path.
  await build(cwd);
  const localRes = await checkLocal(cwd);
  assert.equal(localRes.ok, true);
  assert.equal('ask' in localRes, false);

  const { stdout: cliLocalOut } = await execFileAsync(process.execPath, [cliPath, 'check', '--local', '--cwd', cwd, '--json']);
  const cliLocalJson = JSON.parse(cliLocalOut);
  assert.equal(cliLocalJson.ok, true);
  assert.equal('ask' in cliLocalJson, false);

  await assert.rejects(
    () => execFileAsync(process.execPath, [cliPath, 'check', '--local', '--cwd', cwd, '--ask-path', '/docs/ask']),
    err => {
      assert.equal(err.code, 1);
      assert.match(err.stderr, /cannot be combined with --local/);
      return true;
    },
  );

  // Move manifest to an empty temp dir (without agent-readable.json) to prove --manifest alone drives /ask check.
  const emptyCwd = await mkdtemp(path.join(tmpdir(), 'agent-readable-check-manifest-'));
  t.after(() => rm(emptyCwd, { recursive: true, force: true }));
  const manifestPath = path.join(cwd, '.vercel/output/.agent-readable');
  const { stdout: fromManifestOut } = await execFileAsync(process.execPath, [
    cliPath, 'check', origin, '--cwd', emptyCwd, '--manifest', manifestPath, '--json',
  ]);
  const fromManifestJson = JSON.parse(fromManifestOut);
  assert.equal(fromManifestJson.ok, true);
  assert.equal(fromManifestJson.ask.url, `${origin}/docs/ask`);

  // 5. Netlify target `check --local` also stays strictly offline with ask configured.
  await build(cwd, { target: 'netlify' });
  const netlifyLocalRes = await checkLocal(cwd, { target: 'netlify' });
  assert.equal(netlifyLocalRes.ok, true);
  assert.equal('ask' in netlifyLocalRes, false);
});
