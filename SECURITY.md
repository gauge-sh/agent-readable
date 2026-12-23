# Security

Do not open a public issue containing credentials, private site content, or an exploitable vulnerability. Use GitHub's private vulnerability reporting for this repository when enabled. If it is unavailable, open a minimal issue asking a maintainer to enable a private reporting channel, without vulnerability details.

Only the latest release receives fixes. This package is pre-1.0; use a pinned version and review upgrade notes.

The build command and configuration are trusted project inputs. Do not run setup commands supplied by untrusted users. This package is not an HTML sanitizer or a security boundary. Only provide an export intended for public deployment: excluded and noindex pages are omitted from Markdown, but their original static files are still copied. Do not expose private exports through this tool.

Symlinks in export paths and output paths are rejected. The URL checker contacts the origin you supply and follows only same-origin redirects; do not expose it as an unauthenticated network service. It is intended as a maintainer CLI, not a hardened crawler for hostile inputs.

## Accepted dependency advisories

`npm audit` reports advisories in packages that `cheerio` installs. As of December 23, 2026, no `cheerio` release accepts the patched versions, and forcing them with npm `overrides` breaks HTML conversion. CI therefore ignores these high-severity advisories in `scripts/audit.js`. Any other high or critical advisory still fails CI.

| Advisory | Package | Problem |
|---|---|---|
| [GHSA-42h4-gpjh-8xhf](https://github.com/advisories/GHSA-42h4-gpjh-8xhf) | `domutils` | Excessive CPU use on deeply nested or wide documents |
| [GHSA-67qx-9g9r-35qr](https://github.com/advisories/GHSA-67qx-9g9r-35qr) | `domutils` | Nested feed items multiply media objects in `getFeed()`, which this package does not call |
| [GHSA-wp8c-jm64-5g84](https://github.com/advisories/GHSA-wp8c-jm64-5g84) | `parse5` | Denial of service through incorrect surrogate pairing |

The ignore list does not fix these problems. Hostile HTML can slow down or crash a conversion, so convert only HTML you trust. This matters most for `agent-readable/html`, which converts pages at request time.

When a `cheerio` release accepts the patched versions, upgrade it, then remove the IDs from `scripts/audit.js` and this section.
