import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAskConfig } from '../src/ask.js';
import { injectMarkdown } from '../src/markdown-inject.js';

test('injectMarkdown returns input byte-for-byte unchanged when nothing is injected', () => {
  const crlf = '---\r\ntitle: "Docs"\r\n---\r\n\r\n# Docs\r\n';
  assert.equal(injectMarkdown(crlf), crlf);
  assert.equal(injectMarkdown(crlf, { ask: validateAskConfig({ endpoint: 'https://ask.example.com/ask', discovery: false }) }), crlf);
});

test('injectMarkdown preserves YAML frontmatter at byte 0, UTF-8 BOM, and CRLF', () => {
  const doc = '\uFEFF---\r\ntitle: "Guide"\r\n---\r\n\r\n# Guide\r\n\r\nHello.\r\n';
  const result = injectMarkdown(doc, {
    header: '> Site header',
    footer: '---\nSite footer',
  });
  assert.ok(result.startsWith('\uFEFF---\r\ntitle: "Guide"\r\n---\r\n\r\n> Site header\r\n\r\n# Guide\r\n\r\nHello.\r\n\r\n---\r\nSite footer\r\n'));
  // Strictly idempotent on repeated calls.
  assert.equal(injectMarkdown(result, { header: '> Site header', footer: '---\nSite footer' }), result);
});

test('injectMarkdown does not treat mid-document horizontal rules as YAML frontmatter', () => {
  const doc = '# Intro\n\nFirst section.\n\n---\n\nSecond section.\n\n---\n\nThird section.\n';
  const result = injectMarkdown(doc, { header: '> Top note' });
  assert.ok(result.startsWith('> Top note\n\n# Intro\n'));
});

test('injectMarkdown places Ask discovery in header or footer and deduplicates Ask URLs', () => {
  const askHeader = validateAskConfig({ endpoint: 'https://ask.example.com/ask' });
  const doc = '---\ntitle: "Docs"\n---\n\n# Docs\n\nRead the guide.\n';

  const withHeader = injectMarkdown(doc, {
    header: '> Notice',
    footer: '> End',
    ask: askHeader,
    origin: 'https://example.com',
  });
  assert.match(withHeader, /^---\ntitle: "Docs"\n---\n\n> Notice\n\n> Ask questions about this site.*https:\/\/example\.com\/ask.*\n\n# Docs\n\nRead the guide\.\n\n> End\n$/);
  // Idempotent.
  assert.equal(injectMarkdown(withHeader, { header: '> Notice', footer: '> End', ask: askHeader, origin: 'https://example.com' }), withHeader);

  // Footer placement puts Ask before markdownFooter.
  const askFooter = validateAskConfig({
    endpoint: 'https://ask.example.com/ask',
    discovery: { placement: 'footer', text: 'Ask via https://example.com/ask' },
  });
  const withFooter = injectMarkdown(doc, {
    footer: '> End',
    ask: askFooter,
    origin: 'https://example.com',
  });
  assert.match(withFooter, /Read the guide\.\n\nAsk via https:\/\/example\.com\/ask\n\n> End\n$/);

  // Deduplicates when body already references full Ask URL or root-relative /ask.
  const alreadyFull = '# Docs\n\nAsk questions at https://example.com/ask.\n';
  assert.equal(injectMarkdown(alreadyFull, { ask: askHeader, origin: 'https://example.com' }), alreadyFull);

  const alreadyRelative = '# Docs\n\nSend queries to `GET /ask?query=hello`.\n';
  assert.equal(injectMarkdown(alreadyRelative, { ask: askHeader, origin: 'https://example.com' }), alreadyRelative);

  const alreadyTrailingSlash = '# Docs\n\nVisit [Ask](/ask/) or `GET https://example.com/ask/?query=hello`.\n';
  assert.equal(injectMarkdown(alreadyTrailingSlash, { ask: askHeader, origin: 'https://example.com' }), alreadyTrailingSlash);

  // Does not false-positive on similar paths, child routes, or unrelated origins.
  const unrelated = '# Docs\n\nSee /ask-guide, /ask/faq, https://example.com/ask/faq, or https://other.example/docs/ask for details.\n';
  const injectedUnrelated = injectMarkdown(unrelated, { ask: askHeader, origin: 'https://example.com' });
  assert.match(injectedUnrelated, /^> Ask questions about this site.*https:\/\/example\.com\/ask\?query=/);

  // Deduplicates Ask discovery when custom markdownHeader already mentions the Ask URL.
  const headerMentionsAsk = injectMarkdown(doc, {
    header: '> Use https://example.com/ask for Q&A.',
    ask: askHeader,
    origin: 'https://example.com',
  });
  assert.equal(headerMentionsAsk.match(/https:\/\/example\.com\/ask/g).length, 1);

  // Deduplicates exact trimmed header/footer even when EOL differs.
  const crlfBody = '# Docs\r\n\r\nLine 1\r\nLine 2\r\n';
  assert.equal(injectMarkdown(crlfBody, { header: 'Line 1\nLine 2' }), crlfBody);
});
