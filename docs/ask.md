# Natural-language `/ask` endpoint (NLWeb) and Markdown headers/footers

[Overview](../README.md) · [Static sites](./static.md) · [Netlify](./netlify.md) · [Next.js](./next.md) · [Existing servers](./runtime.md)

Expose an NLWeb-compatible `/ask` endpoint on your site's own origin and automatically
advertise it in generated Markdown pages and `llms.txt`. You can also inject plain
site-wide Markdown headers and footers independently of `/ask`.

`agent-readable` works with any NLWeb-compatible `/ask` backend you run yourself. If you
would rather not build and host your own indexing and query backend, you can create a
hosted Website Agent with [Gauge](https://www.withgauge.com/agents) and point
`ask.endpoint` at the hosted URL.

## Non-interactive CLI setup (static sites)

Run these commands without interactive prompts from your site root. Replace
`https://example.com`, `out`, and `https://ask.example.com/ask` with your site origin,
static export directory, and upstream NLWeb endpoint URL.

### New setup

```sh
npm install --save-dev agent-readable
npx --no-install agent-readable init \
  --site https://example.com \
  --input out \
  --ask-endpoint https://ask.example.com/ask
```

Optionally customize the public route path (defaults to `/ask`):

```sh
npx --no-install agent-readable init \
  --site https://example.com \
  --input out \
  --ask-endpoint https://ask.example.com/ask \
  --ask-path /docs/ask
```

### Add or update `/ask` on an existing `agent-readable.json`

```sh
npx --no-install agent-readable setup-ask \
  --endpoint https://ask.example.com/ask
```

Optional custom route path:

```sh
npx --no-install agent-readable setup-ask \
  --endpoint https://ask.example.com/ask \
  --path /docs/ask
```

Then rebuild your site and Markdown output as usual (`npm run build && npx --no-install agent-readable build`).

## Smoke test after deploying

Run `agent-readable check` against the live origin. When `ask` is configured in
`agent-readable.json` or the build manifest (or passed explicitly via
`--ask-path /ask`), it verifies both your Markdown pages and the live `/ask`
endpoint (`200` with `text/markdown`, `application/json`, or
`text/event-stream`):

```sh
npx --no-install agent-readable check https://example.com
```

You can also verify the deployed endpoint directly with `curl`:

```sh
curl "https://example.com/ask?format=markdown&query=How+do+I+get+started"
```

Or inspect response headers and status:

```sh
curl -i https://example.com/ask
```

## Per-host setup

### Static site on Vercel

1. Add `ask` via `setup-ask` (or in `agent-readable.json`):

```json
{
  "site": "https://example.com",
  "input": "out",
  "ask": {
    "endpoint": "https://ask.example.com/ask"
  }
}
```

2. Run `npm run build && npx --no-install agent-readable build`.
3. `agent-readable` emits a native Vercel external rewrite (`^/ask/?$` for `GET`, `POST`, and `HEAD`) followed immediately by declarative `OPTIONS` (`204`) and fallback (`405`) method-guard routes (`Allow: GET, POST, HEAD, OPTIONS`, `Cache-Control: no-store`, empty body) in `.vercel/output/config.json`—all placed after `vercel.json` redirects and before custom headers, Markdown negotiation, and `trailingSlash` `308` redirects. No extra Edge Function is generated, and `ask.path` is automatically excluded from HTML conversion. Because Vercel handles the rewrite natively without running `createAskProxy`, incoming visitor headers and cookies are forwarded directly by Vercel rather than stripped by the JS proxy.

### Static site on Netlify

1. Initialize `agent-readable.json` if you have not already: `npx --no-install agent-readable init --site https://example.com --input out`.
2. Configure `target: "netlify"` with `npx --no-install agent-readable setup-netlify --build-command "npm run build"`, then run `npx --no-install agent-readable setup-ask --endpoint https://ask.example.com/ask`.
3. Run `npm run build && npx --no-install agent-readable build`.
4. `agent-readable` wires the credential-stripping streaming Ask proxy directly into the generated `.netlify/v1/edge-functions/agent-readable.js` ahead of `GET`/`HEAD` negotiation and `context.next()`, handling `GET`, `POST`, `HEAD`, `OPTIONS`, and SSE responses for both `/ask` and `/ask/`.

### Next.js App Router

1. Add `ask` once in your shared `lib/markdown-config.ts`:

```ts
import { defineNextMarkdown } from 'agent-readable/next';

export const markdown = defineNextMarkdown({
  userAgents: true,
  ask: {
    endpoint: 'https://ask.example.com/ask',
  },
});
```

2. **Standalone `proxy.ts` (or `middleware.ts` on Next.js 14/15):** `markdown.proxy(NextResponse)` automatically proxies `/ask` and `/ask/` ahead of Markdown negotiation—no extra code required.
3. **Composed proxy (e.g. with auth middleware):** call `await markdown.handleAsk(request)` before `markdown.rewrite(NextResponse, request)`:

```ts
const askResponse = await markdown.handleAsk(request);
if (askResponse) return askResponse;
```

4. **Optional Node.js route handler (`app/ask/route.ts`):** if you prefer running `/ask` on the Node.js runtime (for example, to avoid Edge Function timeouts), export `markdown.askRoute()` and exclude `/ask` from your proxy `matcher`:

```ts
import { markdown } from '@/lib/markdown-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const GET = markdown.askRoute();
export const POST = GET;
export const HEAD = GET;
export const OPTIONS = GET;
```

5. **`trailingSlash: true` and `skipTrailingSlashRedirect: true`:** Next.js normalizes trailing slashes with a `308` redirect before running middleware or route handlers unless `skipTrailingSlashRedirect: true` is set in `next.config.js`:
   - When `trailingSlash: false` (default): `POST /ask/` (with a trailing slash) redirects with `308` unless `skipTrailingSlashRedirect: true` is set.
   - When `trailingSlash: true`: **all** bare `/ask` requests (`GET`, `POST`, `OPTIONS`, `DELETE`, SSE) redirect with `308` to `/ask/`, **and** internal Markdown rewrites to `/api/markdown?__agent_readable=...` also trigger a public `308` redirect to `/api/markdown/?__agent_readable=...` unless `skipTrailingSlashRedirect: true` is enabled.
   - Note that `skipTrailingSlashRedirect: true` disables Next.js's built-in trailing-slash redirect **site-wide**, so handle canonical HTML trailing-slash redirects in `proxy.ts` if your site relies on them.

### Node.js HTTP server (`agent-readable/node`) and Web runtime (`agent-readable/runtime`)

Pass `ask` (and optional `markdownHeader` / `markdownFooter`) to `createNodeMarkdownHandler` or `createMarkdownHandler`:

```js
import { createNodeMarkdownHandler } from 'agent-readable/node';

const handle = createNodeMarkdownHandler({
  origin: 'https://example.com',
  ask: { endpoint: 'https://ask.example.com/ask' },
  markdownHeader: '> Prefer natural language? Query /ask.',
  resolve: ({ pathname }) => pageMarkdown(pathname),
}, existingAppHandler);
```

The Node adapter streams `POST` request bodies (`Readable.toWeb` with `duplex: 'half'`) and flushes streaming responses (`Readable.fromWeb` + `res.flushHeaders()`) so Server-Sent Events (SSE) stream chunk-by-chunk. You can also import `createAskProxy` and `injectMarkdown` directly from `agent-readable` or `agent-readable/runtime`.

## Configuration reference

```json
{
  "site": "https://example.com",
  "input": "out",
  "ask": {
    "endpoint": "https://ask.example.com/ask",
    "path": "/ask",
    "discovery": {
      "placement": "header",
      "text": "> Ask questions via https://example.com/ask",
      "llms": true
    }
  },
  "markdownHeader": "> Site-wide Markdown header",
  "markdownFooter": "> Site-wide Markdown footer",
  "injectCustomMarkdown": true
}
```

| Field | Default | Description |
| --- | --- | --- |
| `ask.endpoint` | Required when `ask` is set | Upstream HTTP(S) NLWeb endpoint URL (no credentials, query string, or fragment) |
| `ask.path` | `"/ask"` | Non-root site path (no file extension); matches both `/ask` and `/ask/` |
| `ask.discovery` | `true` | `boolean` or `{ placement?: "header" \| "footer" \| "none", text?: string, llms?: boolean }` |
| `markdownHeader` | Unset | Plain Markdown string prepended after YAML frontmatter on Markdown pages |
| `markdownFooter` | Unset | Plain Markdown string appended at the end of Markdown pages |
| `injectCustomMarkdown` | `true` | Static builds only: whether `markdownHeader`, `markdownFooter`, and Ask discovery also apply to custom `.md` override files |

### Markdown injection and `llms.txt` behavior

- **YAML frontmatter:** frontmatter anchored at byte 0 (with optional UTF-8 BOM and LF or CRLF line endings) is always preserved at the top of the file; headers and Ask discovery are inserted immediately below it.
- **Idempotency and deduplication:** if a page body already contains the exact trimmed header/footer or already references the Ask URL, that block is not duplicated.
- **`llms.txt` and `llms-full.txt`:** when `ask.discovery.llms` is not `false`, static builds insert `## Ask` above `## Pages` in generated `llms.txt` and once at the top of `llms-full.txt` (with zero per-page repetition). Custom `llms.txt` files (`llms: false`), runtime `index()` callbacks, and human-facing HTML are served verbatim and are never modified automatically. If you serve `/llms.txt` from a runtime `index()` callback, include an `## Ask` section directly:

```js
index: () => `# Example\n\n## Ask\n\n- [Ask](https://example.com/ask): Query this site via \`GET https://example.com/ask?query=<question>&format=markdown\` or \`POST https://example.com/ask\`.\n\n## Pages\n\n- [Home](https://example.com/index.md)\n`,
```

### Proxy behavior (Netlify, Next.js, Node.js, Web runtime)

- **Allowlisted request headers:** forwards only `accept`, `accept-language`, `content-type`, `content-length`, `user-agent`, and `last-event-id`. Never forwards `Cookie`, `Authorization`, `Host`, or `X-Forwarded-Host`.
- **Response handling:** streams response bodies without buffering (supports Markdown, JSON, and SSE), uses `redirect: 'manual'`, propagates `request.signal` aborts, and strips hop-by-hop headers plus `set-cookie`, `content-encoding`, `content-length`, `nel`, and `report-to`.
- **HTTP methods:** proxies `GET`, `POST`, and `HEAD`; returns `204` with `Allow: GET, POST, HEAD, OPTIONS` for `OPTIONS`; returns `405` JSON for unsupported methods; returns `502` JSON if the upstream cannot be reached.
