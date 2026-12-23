import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse } from 'smol-toml';
import { init, build, checkLocal, setupNetlify, setupVercel } from '../src/index.js';
async function fixture(t) {
  const cwd = await mkdtemp(path.join(tmpdir(), 'ar-netlify-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await init(cwd, 'https://example.com');
  await mkdir(path.join(cwd, 'out/docs'), { recursive: true });
  await writeFile(path.join(cwd, 'out/index.html'), '<main><h1>Heading\n    with whitespace</h1><p data-agent-only hidden>Agent copy</p></main>');
  await writeFile(path.join(cwd, 'out/docs/index.html'), '<main><h1>Documentation</h1></main>');
  await writeFile(path.join(cwd, 'out/private.html'), '<meta name="robots" content="noindex"><main>Private</main>');
  return cwd;
}
test('Netlify build converts pages and executes generated edge function over HTTP', async t => {
  const cwd = await fixture(t);
  const configPath = path.join(cwd, 'agent-readable.json');
  const config = JSON.parse(await readFile(configPath, 'utf8'));
  await writeFile(configPath, JSON.stringify({ ...config, userAgents: { exclude: ['curl/'] } }, null, 2));
  await writeFile(path.join(cwd, 'out/_redirects'), '/old /docs 301\n');
  // An unrelated Vercel config must not affect Netlify builds.
  await writeFile(path.join(cwd, 'vercel.json'), '{"rewrites":[]}');
  const manifest = await build(cwd, { target: 'netlify' });
  assert.equal(manifest.target, 'netlify'); assert.deepEqual(manifest.skipped, ['/private']);
  assert.equal(await readFile(path.join(cwd, '.netlify/agent-readable/output/static/_redirects'), 'utf8'), '/old /docs 301\n');
  const result = await checkLocal(cwd, { target: 'netlify' });
  assert.equal(result.ok, true, JSON.stringify(result));
  // Verify userAgents.exclude in the generated Netlify edge function.
  const source = await readFile(path.join(cwd, '.netlify/v1/edge-functions/agent-readable.js'), 'utf8');
  const { default: handler } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
  const htmlNext = async () => new Response('<html>Docs</html>', { headers: { 'Content-Type': 'text/html' } });
  const curlRes = await handler(new Request('https://example.com/docs', { headers: { 'User-Agent': 'curl/8.7.1' } }), { next: htmlNext });
  assert.match(curlRes.headers.get('content-type'), /text\/html/);
  await build(cwd, { target: 'netlify' });
});
test('setup preserves Netlify settings and refuses conflicting context commands', async t => {
  const cwd = await fixture(t);
  await writeFile(path.join(cwd, 'netlify.toml'), '[build]\ncommand="old"\npublish="out"\n[build.environment]\nNODE_VERSION="22"\n[[redirects]]\nfrom="/old"\nto="/new"\nstatus=301\n');
  await setupNetlify(cwd, 'npm run build:site');
  const config = parse(await readFile(path.join(cwd, 'netlify.toml'), 'utf8'));
  assert.equal(config.redirects[0].to, '/new'); assert.equal(config.build.environment.NODE_VERSION, '22');
  assert.match(config.build.command, /--target netlify/);
  assert.equal(config.build.publish, '.netlify/agent-readable/output/static');
  await build(cwd); assert.equal((await checkLocal(cwd)).ok, true);
  await assert.rejects(setupVercel(cwd, 'npm run build'), /targets Netlify/);
  const conflicting = '[context.production]\ncommand="custom"\n';
  await writeFile(path.join(cwd, 'netlify.toml'), conflicting);
  await assert.rejects(setupNetlify(cwd, 'npm run build'), /Context-specific/);
  assert.equal(await readFile(path.join(cwd, 'netlify.toml'), 'utf8'), conflicting);
});
test('Netlify build refuses unowned edge functions and symlinked output', async t => {
  const cwd = await fixture(t);
  await mkdir(path.join(cwd, '.netlify/v1/edge-functions'), { recursive: true });
  const edge = path.join(cwd, '.netlify/v1/edge-functions/agent-readable.js');
  await writeFile(edge, '// custom');
  await assert.rejects(build(cwd, { target: 'netlify' }), /Refusing to replace/);
  await rm(edge);
  await symlink(path.join(cwd, 'out'), path.join(cwd, '.netlify/agent-readable'));
  await assert.rejects(build(cwd, { target: 'netlify' }), /Symlinks/);
});


test('Netlify handler honors agents, explicit rejection, methods, HEAD and existing redirects', async t => {
  const { createNetlifyHandler } = await import('../src/netlify-edge.js');
  const { prefersMarkdown } = await import('../src/runtime.js');
  const { markdownRejection } = await import('../src/user-agents.js');
  const handler = createNetlifyHandler([{ route: '/', markdown: '/index.md' }], [['TestAgent', 'i']], [], markdownRejection, prefersMarkdown, true);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => { calls.push([url.href, options]); return new Response(options.method === 'HEAD' ? null : '# Content', { headers: { 'Content-Type': 'text/plain' } }); });
  const context = { next: async () => new Response('<main>Content</main>', { headers: { 'Content-Type': 'text/html', Vary: 'Origin', Link: '</style.css>; rel="preload"' } }) };
  const request = (url = '/', headers = {}, method = 'GET') => new Request('https://site.example' + url, { headers, method });
  const response = await handler(request('/?q=1', { 'User-Agent': 'testagent' }), context);
  assert.match(response.headers.get('content-type'), /text\/markdown/);
  assert.match(response.headers.get('vary'), /User-Agent/);
  assert.match(response.headers.get('link'), /<https:\/\/site\.example\/>; rel="canonical"/);
  assert.equal(calls[0][0], 'https://site.example/index.md?q=1');
  const direct = await handler(request('/index.md'), { next: async () => new Response('# Content', { headers: { 'Content-Type': 'text/markdown' } }) });
  assert.equal(direct.headers.get('link'), '<https://site.example/>; rel="canonical"');
  const rejected = await handler(request('/', { Accept: 'text/html, text/markdown;q=0', 'User-Agent': 'TestAgent' }), context);
  assert.match(rejected.headers.get('content-type'), /text\/html/);
  assert.match(rejected.headers.get('vary'), /Origin/);
  assert.match(rejected.headers.get('link'), /preload/);
  assert.match(rejected.headers.get('link'), /alternate/);
  assert.equal(calls.length, 1);
  const head = await handler(request('/', { Accept: 'text/markdown' }, 'HEAD'), context);
  assert.equal(await head.text(), '');
  for (const url of ['/private', '/missing.md', '/asset.js']) assert.equal(await handler(request(url), context), undefined);
  assert.equal(await handler(request('/', {}, 'POST'), context), undefined);
  const redirect = new Response(null, { status: 301, headers: { Location: '/new' } });
  assert.equal(await handler(request('/', { Accept: 'text/markdown' }), { next: async () => redirect }), redirect);
});


test('local checker explains missing static artifacts to runtime app users', async t => {
  const cwd = await fixture(t);
  await assert.rejects(checkLocal(cwd), /running server URL/);
  await assert.rejects(checkLocal(cwd, { target: 'netlify' }), /running server URL/);
});


test('pretty-markdown Netlify generated edge serves viewer only on browser .md requests', async t => {
  const cwd = await fixture(t);
  const configFile = path.join(cwd, 'agent-readable.json');
  const config = JSON.parse(await readFile(configFile, 'utf8'));
  await writeFile(configFile, JSON.stringify({ ...config, browserView: 'pretty-markdown' }));
  await build(cwd, { target: 'netlify' });
  const source = await readFile(path.join(cwd, '.netlify/v1/edge-functions/agent-readable.js'), 'utf8');
  const { default: handler } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(url.pathname);
    const body = await readFile(path.join(cwd, '.netlify/agent-readable/output/static', url.pathname), 'utf8');
    return new Response(options.method === 'HEAD' ? null : body);
  });
  const next = async () => new Response('# Docs');
  const req = (accept, method = 'GET') => new Request('https://example.com/docs.md', { headers: { accept }, method });
  const html = await handler(req('text/html'), { next });
  assert.match(html.headers.get('content-type'), /text\/html/);
  assert.match(await html.text(), /<!doctype html>/);
  assert.deepEqual(calls, ['/_agent-readable/pretty-markdown/docs.md.html']);
  assert.equal(html.headers.get('cache-control'), 'private, no-store');
  assert.match(html.headers.get('vary'), /Accept/);
  const raw = await handler(req('text/markdown,text/html'), { next });
  assert.equal(await raw.text(), '# Docs');
  assert.equal(calls.length, 1);
  const head = await handler(req('text/html', 'HEAD'), { next });
  assert.equal(await head.text(), '');
  assert.match(head.headers.get('content-type'), /text\/html/);
});

test('Netlify generated edge function proxies Ask GET/POST/HEAD/OPTIONS/SSE ahead of negotiation and strips credentials', async t => {
  const { createServer } = await import('node:http');
  const { once } = await import('node:events');
  const received = [];
  const upstream = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    received.push({ method: req.method, url: req.url, headers: req.headers, body });
    if (req.url.includes('stream=1')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Set-Cookie': 'nope=1' });
      res.write('data: first\n\n');
      res.write('data: second\n\n');
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Set-Cookie': 'secret=1' });
    res.end(req.method === 'HEAD' ? undefined : `# Ask ${req.method} ${body}`);
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  t.after(() => { upstream.closeAllConnections(); upstream.close(); });
  const endpoint = `http://127.0.0.1:${upstream.address().port}/nlweb/ask`;

  const cwd = await fixture(t);
  const configFile = path.join(cwd, 'agent-readable.json');
  const config = JSON.parse(await readFile(configFile, 'utf8'));
  await writeFile(configFile, JSON.stringify({
    ...config,
    markdownHeader: '> Netlify header',
    ask: { endpoint, path: '/docs/ask' },
  }));
  await build(cwd, { target: 'netlify' });

  // Generated Markdown & llms.txt contain Ask discovery and header; checkLocal still passes.
  const docsMd = await readFile(path.join(cwd, '.netlify/agent-readable/output/static/docs.md'), 'utf8');
  assert.match(docsMd, /> Netlify header/);
  assert.match(docsMd, /https:\/\/example\.com\/docs\/ask/);
  const llms = await readFile(path.join(cwd, '.netlify/agent-readable/output/static/llms.txt'), 'utf8');
  assert.ok(llms.indexOf('## Ask') < llms.indexOf('## Pages'));
  assert.equal((await checkLocal(cwd, { target: 'netlify' })).ok, true);

  // Import and invoke the generated self-contained edge function directly.
  const source = await readFile(path.join(cwd, '.netlify/v1/edge-functions/agent-readable.js'), 'utf8');
  const { default: handler } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
  let nextCalls = 0;
  const context = { next: async () => { nextCalls++; return new Response('<html>next</html>', { headers: { 'Content-Type': 'text/html' } }); } };

  // POST /docs/ask/ with JSON body and sensitive headers does not call context.next().
  const postRes = await handler(new Request('https://example.com/docs/ask/?format=markdown', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: 'session=secret', Authorization: 'Bearer tok' },
    body: JSON.stringify({ query: 'hello' }),
  }), context);
  assert.equal(postRes.status, 200);
  assert.equal(postRes.headers.get('set-cookie'), null);
  assert.equal(await postRes.text(), '# Ask POST {"query":"hello"}');
  assert.equal(nextCalls, 0);
  assert.equal(received[0].headers.cookie, undefined);
  assert.equal(received[0].headers.authorization, undefined);
  assert.equal(received[0].url, '/nlweb/ask?format=markdown');

  // SSE streaming over GET /docs/ask.
  const sseRes = await handler(new Request('https://example.com/docs/ask?stream=1'), context);
  assert.equal(sseRes.status, 200);
  assert.match(sseRes.headers.get('content-type'), /text\/event-stream/);
  assert.match(await sseRes.text(), /data: first\n\ndata: second/);

  // HEAD, OPTIONS, and unsupported method.
  const headRes = await handler(new Request('https://example.com/docs/ask', { method: 'HEAD' }), context);
  assert.equal(headRes.status, 200);
  assert.equal(await headRes.text(), '');
  const optsRes = await handler(new Request('https://example.com/docs/ask', { method: 'OPTIONS' }), context);
  assert.equal(optsRes.status, 204);
  const delRes = await handler(new Request('https://example.com/docs/ask', { method: 'DELETE' }), context);
  assert.equal(delRes.status, 405);
  assert.equal(nextCalls, 0);
});
