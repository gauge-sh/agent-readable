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

/** Script-free presentation only: preserve Markdown as escaped text. */
export function renderPrettyMarkdown(markdown) {
  const text = markdown.replace(/[&<>]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch]));
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Markdown</title>
<style>
:root{color-scheme:dark}body{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;max-width:80ch;margin:2rem auto;padding:0 1rem;line-height:1.6;color:#e0e0e0;background:#0a0a0a}pre{font:inherit;white-space:pre-wrap;overflow-wrap:anywhere;margin:0}
</style></head><body><main><pre>\n${text}</pre></main></body></html>`;
}
