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
test('viewer preserves Markdown verbatim and escapes embedded HTML', () => {
  const source = '\n' + markdown + '<script>alert(1)</script>&amp;\n```html\n<img src=x>\n```';
  const $ = load(renderPrettyMarkdown(source));
  assert.equal($('pre').text(), source);
  assert.equal($('script,img,a,table').length, 0);
});
test('runtime viewer is opt-in and preserves raw Markdown and cache variation', async () => {
  const resolve = () => markdown;
  const handle = createMarkdownHandler({ resolve, browserView: 'pretty-markdown' });
  const html = await handle(request('/pricing.md', 'text/html'));
  assert.match(html.headers.get('content-type'), /text\/html/);
  assert.equal(load(await html.text())('pre').text(), markdown);
  assert.equal(html.headers.get('vary'), 'Accept');
  for (const accept of ['*/*', 'text/markdown', 'text/markdown,text/html']) assert.equal(await (await handle(request('/pricing.md', accept))).text(), markdown);
  assert.equal(await (await createMarkdownHandler({ resolve })(request('/pricing.md', 'text/html'))).text(), markdown);
});
