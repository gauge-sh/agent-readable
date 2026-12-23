# Verify the served site

[Overview](../README.md) · [Static sites](./static.md) · [Existing servers](./runtime.md)

Run the verifier against a running local server or deployed site. A successful
build proves files were generated; this checks the responses a client receives.

## Static builds

Verify the built artifact locally before deploying (`check --local --target netlify` for an explicit Netlify target):

```sh
npx --no-install agent-readable check --local
```

After deployment, use its origin and the manifest from the matching build (pass `--header` if the preview uses Vercel Deployment Protection):

```sh
npx --no-install agent-readable check https://example.com \
  --manifest .vercel/output/.agent-readable

npx --no-install agent-readable check https://preview.vercel.app \
  --manifest .vercel/output/.agent-readable \
  --header "x-vercel-protection-bypass: $VERCEL_BYPASS_SECRET"
```

The manifest identifies custom Markdown pages, so their headings are not required
to match HTML. All HTTP checks still apply.

## Runtime content

Choose representative routes explicitly. Use `--skip-heading-check` when the
Markdown is intentionally authored differently from the HTML:

```sh
npx --no-install agent-readable check https://example.com \
  --path / --path /pricing --path /docs/getting-started \
  --skip-heading-check
```

Without paths or a manifest, the CLI checks only `/`. **It does not crawl your site.**
Omit `--skip-heading-check` if matching HTML headings are part of your contract.

## What the checker verifies

For each page, checks cover HTML and alternate-format discovery, direct Markdown
and negotiated Markdown status/content type, canonical `Link` (`rel="canonical"`) pointing back to the HTML page on direct Markdown responses, nonempty content that is not an HTML
document, agreement between the two Markdown bodies, HTML cache safety (`Vary: Accept` or `Cache-Control: no-store`), Markdown `Vary: Accept`, and rejection
of `text/markdown;q=0`. Unless skipped, it also compares the HTML's main heading
with the Markdown, ignoring differences in whitespace.

When checking a live site URL with `/ask` configured (via `--manifest`,
`agent-readable.json`, or an explicit `--ask-path /ask`), the checker also
probes `<siteOrigin><askPath>` with `HEAD` (falling back to `GET` when `HEAD`
returns `400`, `404`, `405`, or `501`, and retrying `GET` with `?query=hello`
when a bare `GET` returns `400` because the NLWeb backend requires `query`),
follows only same-origin redirects, and verifies an HTTP `200` status with a
`Content-Type` of `text/markdown`, `application/json`, or `text/event-stream`.
`check --local` stays strictly offline and skips live `/ask` probing.

Use `--json` for machine-readable results. Use `--cwd` to select a different
project directory when resolving local files.

Keep application tests for behavior outside this shared check: query-dependent
content, runtime aliases, the full Accept quality matrix, auth, APIs, RSC,
streaming, and social images. Index content should also be checked separately.
The verifier is not a complete framework or security test suite.

## Common failures

| Symptom | What to check |
| --- | --- |
| `.md` returns 404 after a successful static build | Confirm Vercel deployed `.vercel/output`; run `setup-vercel` and review conflicting project settings |
| `.md` returns HTML | Check rewrites, fallback routing, and whether the Markdown handler runs before the HTML handler |
| Markdown is empty or mostly navigation | Inspect exported HTML and `contentSelector`; client-rendered content needs a real export or runtime resolver |
| Discovery points at a different origin | Build with the intended `site` origin or set runtime canonical metadata for the tested origin |
| Custom Markdown fails heading comparison | Use the matching static manifest, or `--skip-heading-check` for runtime content |
| Runtime HTML lacks `Vary: Accept` | Merge headers at the final response step; an early middleware header may be overwritten |
| Runtime Markdown returns 404 | Check the resolver's normalized pathname and return value; `null` means missing content |
| Static build rejects an output collision | Explicitly map an existing `.md` file if it is the intended source; otherwise remove the conflicting generator |
| `/ask` returns 404, 502, or `text/html` | Confirm `ask.endpoint` is reachable and the `/ask` rewrite or proxy runs before HTML fallback routing |

Preview deployments need particular care: the verifier does not follow cross-origin
redirects or treat another origin as the site under test. Generate links and
canonical metadata for the origin you intend to verify.
