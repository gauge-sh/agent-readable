import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import {
  validateAskConfig,
  matchesAskPath,
  formatAskUrl,
  formatAskDiscoveryText,
  formatAskLlmsSection,
  createAskProxy,
} from '../src/ask.js';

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
