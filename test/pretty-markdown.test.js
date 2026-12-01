import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from 'cheerio';
import { renderPrettyMarkdown, wantsPrettyMarkdown } from '../src/pretty-markdown.js';
import { createMarkdownHandler } from '../src/runtime.js';

const markdown = '# Pricing\n\n[Buy](https://example.com/?a=1&b=2)\n\n| Plan | Price |\n| --- | --- |\n| Free | $0 |\n';
const request = (path, accept = '*/*', method = 'GET') => new Request(`https://example.com${path}`, { method, headers: { accept } });
test('viewer negotiates only explicit HTML, keeping Markdown media types raw', () => {
  for (const accept of ['text/html', 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'TEXT/HTML', 'text/html;q=0.8']) assert.equal(wantsPrettyMarkdown(accept), true, accept);
  for (const accept of ['', '*/*', 'text/*', 'text/html;q=0', 'text/html;q=0.000', 'text/html;q=bad', 'text/html;q=2', 'text/html;q=1;q=0', 'text/markdown,text/html', 'text/x-markdown;q=0.5,text/html']) assert.equal(wantsPrettyMarkdown(accept), false, accept);
});
test('viewer preserves content, makes safe links and tables, and escapes active HTML', () => {
  const $ = load(renderPrettyMarkdown(markdown + '\n<script>alert(1)</script>\n[x](javascript:alert)\n[x](data:text/html,evil)\n`[code](https://example.com)`\n```html\n<img src=x onerror=alert(1)>\n[fenced](https://example.com)\n```'));
  assert.equal($('title').text(), 'Pricing');
  assert.equal($('script,img').length, 0);
  assert.equal($('a').length, 1);
  assert.equal($('a').attr('href'), 'https://example.com/?a=1&b=2');
  assert.equal($('th').length, 2);
  assert.equal($('td').last().text(), '$0');
  assert.match($('main').text(), /<script>alert\(1\)<\/script>/);
  assert.match($('main').text(), /\[fenced\]/);
});
test('runtime opt-in preserves raw bytes, index, HEAD, 404 and cache/discovery headers', async () => {
  const resolve = ({ pathname }) => pathname === '/missing' ? null : markdown;
  const handle = createMarkdownHandler({ resolve, browserView: 'pretty-markdown', index: () => '# Index' });
  const html = await handle(request('/pricing.md', 'text/html'));
  assert.match(html.headers.get('content-type'), /text\/html/);
  assert.match(await html.text(), /<table>/);
  assert.equal(html.headers.get('vary'), 'Accept');
  assert.match(html.headers.get('link'), /rel="canonical"/);
  for (const accept of ['*/*', 'text/markdown', 'text/markdown,text/html']) assert.equal(await (await handle(request('/pricing.md', accept))).text(), markdown);
  assert.equal(await (await createMarkdownHandler({ resolve })(request('/pricing.md', 'text/html'))).text(), markdown);
  assert.equal(await handle(request('/pricing', 'text/html')), null);
  assert.equal(await (await handle(request('/llms.txt', 'text/html'))).text(), '# Index');
  const head = await handle(request('/pricing.md', 'text/html', 'HEAD'));
  assert.match(head.headers.get('content-type'), /text\/html/);
  assert.equal(await head.text(), '');
  const missing = await handle(request('/missing.md', 'text/html'));
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /Page not found/);
  assert.equal(await handle(request('/pricing.md', 'text/html', 'POST')), null);
  assert.throws(() => createMarkdownHandler({ resolve, browserView: true }), /browserView/);
});
