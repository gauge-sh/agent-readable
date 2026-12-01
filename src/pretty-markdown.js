// Shared by runtime handlers and generated static hosting adapters.
// Explicit Markdown media types always keep the raw representation.
export const browserAcceptPattern = String.raw`^(?!.*[tT][eE][xX][tT]/(?:[xX]-)?[mM][aA][rR][kK][dD][oO][wW][nN])(?:[^,]*,)*\s*[tT][eE][xX][tT]/[hH][tT][mM][lL]\s*(?:;\s*[qQ]\s*=\s*(?:1(?:\.0{0,3})?|0\.(?!0{1,3}(?:\s*,|\s*$))\d{1,3})\s*)?(?:,.*)?$`;
export const wantsPrettyMarkdown = accept => new RegExp(browserAcceptPattern).test(accept || '');
export const viewerPath = markdown => `/_agent-readable/pretty-markdown${markdown}.html`;

export function validateBrowserView(value) {
  if (value !== undefined && value !== false && value !== 'pretty-markdown') {
    throw new TypeError('browserView must be false or "pretty-markdown".');
  }
}

/** Small, script-free HTML viewer. Markdown syntax stays visible except links and tables. */
export function renderPrettyMarkdown(markdown) {
  const escape = text => text.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const inline = text => {
    // Keep inline code literal, and never interpret embedded HTML.
    return text.split(/(`+[^`]*`+)/g).map(part => {
      if (part.startsWith('`')) return escape(part);
      const re = /(?<!!)\[([^\]\n]+)\]\(([^\s()]+)\)/g;
      let html = '', start = 0;
      for (const match of part.matchAll(re)) {
        html += escape(part.slice(start, match.index));
        const href = match[2];
        // Reject executable schemes, control characters, and backslash URL tricks.
        const safe = !/[\x00-\x20\\]/.test(href) && (!/^[a-z][a-z\d+.-]*:/i.test(href) || /^(https?:|mailto:)/i.test(href));
        html += safe ? `<a href="${escape(href)}">${escape(match[1])}</a>` : escape(match[0]);
        start = match.index + match[0].length;
      }
      return html + escape(part.slice(start));
    }).join('');
  };
  const lines = markdown.split('\n');
  const cells = line => line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map(cell => cell.trim());
  let output = '', plain = [], fence = null;
  const flush = () => { if (plain.length) { output += `<pre>${plain.join('\n')}</pre>`; plain = []; } };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      plain.push(escape(line));
      if (marker && marker[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) fence = null;
      continue;
    }
    if (marker) { fence = marker; plain.push(escape(line)); continue; }
    if (/^(?: {4}|\t)/.test(line)) { plain.push(escape(line)); continue; }
    const divider = lines[i + 1];
    const headings = cells(line);
    if (line.includes('|') && divider && cells(divider).length === headings.length && cells(divider).every(cell => /^:?-{3,}:?$/.test(cell))) {
      flush();
      output += `<div class="table-scroll"><table><thead><tr>${headings.map(cell => `<th scope="col">${inline(cell)}</th>`).join('')}</tr></thead><tbody>`;
      i += 2;
      for (; i < lines.length && lines[i].includes('|') && cells(lines[i]).length === headings.length; i++) {
        output += `<tr>${cells(lines[i]).map(cell => `<td>${inline(cell)}</td>`).join('')}</tr>`;
      }
      i--;
      output += '</tbody></table></div>';
    } else plain.push(inline(line));
  }
  flush();
  const title = /^#\s+(.+)$/m.exec(markdown)?.[1] || 'Markdown';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)}</title>
<style>
:root{color-scheme:dark}body{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;max-width:80ch;margin:2rem auto;padding:0 1rem;line-height:1.6;color:#e0e0e0;background:#0a0a0a}pre{font:inherit;white-space:pre-wrap;overflow-wrap:anywhere;margin:0}a{color:#7cacf8}a:hover{color:#a8c8ff}a:focus-visible{outline:2px solid currentColor;outline-offset:3px}.table-scroll{overflow-x:auto;margin:.5rem 0}table{border-collapse:collapse;width:100%;font:inherit}th,td{border:1px solid #333;padding:.35rem .75rem;text-align:left}th{color:#a0a0a0}
</style></head><body><main>${output}</main></body></html>`;
}
