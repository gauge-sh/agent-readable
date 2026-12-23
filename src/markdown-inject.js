// Frontmatter-preserving, idempotent Markdown header/footer and Ask discovery injection.
// Uses only standard JavaScript (Edge-safe, zero Node.js dependencies).

import { formatAskDiscoveryText, formatAskUrl } from './ask.js';

const frontmatterPattern = /^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;
const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const normalizeEol = value => value.replace(/\r\n/g, '\n');

function splitFrontmatter(markdown) {
  const bom = markdown.startsWith('\uFEFF') ? '\uFEFF' : '';
  const source = bom ? markdown.slice(1) : markdown;
  const match = frontmatterPattern.exec(source);
  if (!match) return { bom, frontmatter: '', body: source };
  const frontmatter = match[0].replace(/(?:\r?\n)+$/, '');
  const body = source.slice(match[0].length).replace(/^(?:\r?\n)+/, '');
  return { bom, frontmatter, body };
}

function containsAskReference(text, askUrl, askPath) {
  const normalized = normalizeEol(text);
  const suffix = '/?(?=$|[?#\\s)"\'>`\\],;]|\\.(?=\\s|$))';
  const urlPrefix = askUrl.startsWith('/') ? '(?<![A-Za-z0-9._-])' : '';
  if (new RegExp(`${urlPrefix}${escapeRegex(askUrl)}${suffix}`).test(normalized)) return true;
  if (askPath && askPath !== askUrl) {
    if (new RegExp(`(?<![A-Za-z0-9._-])${escapeRegex(askPath)}${suffix}`).test(normalized)) return true;
  }
  return false;
}

/**
 * Inject optional header, footer, and Ask discovery note into a Markdown document.
 * Preserves YAML frontmatter anchored at byte 0 (with optional UTF-8 BOM) and
 * deduplicates blocks or Ask URLs already present in the page body.
 */
export function injectMarkdown(markdown, { header, footer, ask, origin } = {}) {
  if (typeof markdown !== 'string') throw new TypeError('markdown must be a string.');
  const trimmedHeader = typeof header === 'string' ? header.trim() : '';
  const trimmedFooter = typeof footer === 'string' ? footer.trim() : '';
  const shouldInjectAsk = Boolean(ask && ask.discovery && ask.discovery.placement !== 'none');
  if (!trimmedHeader && !trimmedFooter && !shouldInjectAsk) return markdown;

  const { bom, frontmatter, body } = splitFrontmatter(markdown);
  const normalizedBody = normalizeEol(body);
  const headerBlocks = [];
  const footerBlocks = [];

  if (trimmedHeader && !normalizedBody.includes(normalizeEol(trimmedHeader))) {
    headerBlocks.push(trimmedHeader);
  }
  if (trimmedFooter && !normalizedBody.includes(normalizeEol(trimmedFooter))) {
    footerBlocks.push(trimmedFooter);
  }

  if (shouldInjectAsk) {
    const askUrl = formatAskUrl(ask, origin);
    const askText = formatAskDiscoveryText(ask, origin);
    const combined = [normalizedBody, normalizeEol(trimmedHeader), normalizeEol(trimmedFooter)].join('\n');
    const alreadyPresent = combined.includes(normalizeEol(askText))
      || containsAskReference(combined, askUrl, ask.path);
    if (!alreadyPresent) {
      if (ask.discovery.placement === 'footer') footerBlocks.unshift(askText);
      else headerBlocks.push(askText);
    }
  }

  if (!headerBlocks.length && !footerBlocks.length) return markdown;

  const eol = markdown.includes('\r\n') ? '\r\n' : '\n';
  const toEol = value => eol === '\r\n' ? normalizeEol(value).replace(/\n/g, '\r\n') : normalizeEol(value);
  const trimmedBody = body.replace(/(?:\r?\n)+$/, '');
  const parts = [
    ...headerBlocks.map(toEol),
    ...(trimmedBody ? [trimmedBody] : []),
    ...footerBlocks.map(toEol),
  ];
  const content = parts.join(`${eol}${eol}`);
  if (frontmatter) return `${bom}${frontmatter}${eol}${eol}${content}${eol}`;
  return `${bom}${content}${eol}`;
}
