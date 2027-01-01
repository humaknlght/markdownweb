# Security Policy

MushinDraft is a client-side Markdown editor. Markdown is rendered in the browser; this project does not run a server that stores or processes document contents.

Accepted Markdown is painted into a sandboxed preview iframe (`allow-same-origin` without `allow-scripts` or `allow-popups`) with its own Content Security Policy that blocks scripts and remote subresources. Leaving links are opened from a parent bridge. The temporary PDF print iframe uses the same base sandbox (plus `allow-modals` so `window.print()` works) and the exported HTML document carries the same CSP. DOMPurify and remote-media stripping remain defense in depth. Same-origin without scripts is intentional so the parent can write/measure the frame; enabling `allow-scripts` on that sandbox would be a security regression. Chrome DevTools may log `Blocked script execution … allow-scripts` for those frames while the inspector is open (it cannot instrument a no-scripts sandbox); that is DevTools-only noise, not an app failure. Main-app CSP names child helpers with `frame-src 'self'` (mermaid-sandbox, url-fetch-helper, preview frames).

The main app document uses `style-src 'self'` only (no `'unsafe-inline'`): runtime layout tokens go through a constructable stylesheet, and static chrome uses classes / linked CSS. Preview, Mermaid sandbox, and helper frames still allow inline styles in their own CSPs where diagram or frame reset CSS requires it.

Mermaid diagrams are rendered in a separate opaque-origin helper (`mermaid-sandbox/`). The helper response CSP is `sandbox allow-scripts` (no `allow-same-origin`). The iframe does not set a `sandbox` attribute, so an offline reload stays a same-origin navigation the service worker can answer; the CSP sandbox directive still gives the loaded document an opaque origin. The app document never `import()`s Mermaid or svg2roughjs; instead it fetches their SRI-pinned CDN graphs through the service worker (precached for offline), then feeds the sources into the helper over `postMessage`. The helper installs a blob: import map and evaluates the libraries only inside the opaque frame (`script-src blob: 'unsafe-inline'`; CSP includes `sandbox allow-scripts`). SVG markup returned over `postMessage` is size-capped, sanitized with DOMPurify (DOM-based `foreignObject` label preserve, allowlisted FO attrs only), and scoped so diagram `<style>` rules cannot restyle app chrome. The zoom surface is a separate `sandbox="allow-same-origin"` iframe (no `allow-scripts`) that re-sanitizes the SVG before display, so a sanitizer miss cannot execute in the app document.

## Supported versions

Security fixes are applied on the default branch and deployed to [https://markdown.ericperret.org/](https://markdown.ericperret.org/). There are no maintained older releases.

| Version                                           | Supported |
| ------------------------------------------------- | --------- |
| Default branch and the hosted instance above      | Yes       |
| Older commits, forks, and locally modified builds | No        |

## Reporting a vulnerability

Please report vulnerabilities privately. Do not open a public GitHub issue for a security problem.

Use GitHub private vulnerability reporting:

[https://github.com/humaknlght/MushinDraft/security/advisories/new](https://github.com/humaknlght/MushinDraft/security/advisories/new)

If that form is unavailable, email [markdown@ericperret.org](mailto:perree@gmail.com) with the subject line `MushinDraft security`.

Include:

- A short description of the issue and the impact
- Steps to reproduce, or a minimal proof of concept
- The commit, build, or hosted URL you tested
- Browser and version, if the behavior depends on them

You should receive an acknowledgement within 7 business days. If a report is accepted, you will get updates as it is fixed. Fixes are developed privately and released on the default branch; a GitHub Security Advisory is published when the fix is available. Please allow a reasonable window before any public disclosure so the hosted instance can be updated.

Reports that are out of scope, duplicates, or not reproducible will be closed with a short explanation.

## Scope

In scope:

- Cross-site scripting or HTML injection that runs in the preview or the page after sanitization
- Content Security Policy bypasses in the shipped headers or production build
- Escape from the sandboxed preview iframe (`allow-same-origin` without `allow-scripts`) into the app chrome, or preview-document CSP bypasses that load remote subresources
- Escape from the Mermaid helper iframe (`allow-scripts` without `allow-same-origin`) into the app document, or delivery of executable markup through Mermaid SVG adoption
- Share-link, open-from-URL, or file-open handling that runs or keeps untrusted Markdown without the external-content prompt
- Main-page Content Security Policy `connect-src` widened to fetch arbitrary hosts (remote URL open must use the isolated `url-fetch-helper/` surface; public Open URL confirms each new host once, rejects localhost / private / link-local / IPv4-mapped targets, trailing-dot names, IPv6-embedded IPv4, and extra non-public IPv4 ranges (CGNAT, IETF protocol assignments, benchmarking, multicast, and broadcast), and does not follow HTTP redirects). Optional Phonon TTS may connect to Hugging Face to download on-device model weights after an explicit user confirmation; speech audio itself stays in the browser. Model files are pinned by commit and SHA-384 (`src/app/speech/phonon-model.js`) and checked on download and on every cache read; loading them any other way is in scope. The Phonon runtime under `vendor/phonon-tts/` is same-origin; every JS module and WASM file is pinned by SHA-384 (`src/app/speech/phonon-runtime-integrity.js`) and checked before load, and verified WASM is handed to the worker as `blob:` URLs.
- Node vs Apache CSP drift (production `.htaccess` must ship the same main CSP as `buildContentSecurityPolicy`, including `frame-src 'self'` and Trusted Types)
- Service worker behavior that can serve attacker-controlled cached content
- Subresource Integrity or import-map checks that allow a script outside the intended allowlist
- Production build or Apache header changes that weaken the controls above

Open URL residual risk: the fetch blocklist is hostname-based. DNS that resolves an approved public name to loopback or LAN (rebinding) cannot be blocked from client JS without a trusted post-DNS proxy; redirects are refused (`redirect: "error"`), but the victim browser still performs the HTTPS request to whatever the resolver returns. Closing this properly needs an edge or host proxy that resolves DNS and rejects private/loopback/link-local results (for example a Cloudflare Worker in front of Open URL) — not available on static origin hosting alone. Until that exists, this residual stays accepted.

Drive Connect uses OAuth 2.0 implicit grant (`response_type=token`) because there is no host-side token-exchange backend. Mitigations: CSRF `state`, immediate hash strip, AES-GCM BroadcastChannel handoff into the COEP app. Authorization-code + PKCE needs a trusted backend for the code exchange and is deferred until one exists. Brief fragment visibility in the helper window remains a residual risk.

Preview / export leaving links open only `https:`, `mailto:`, and `tel:` (cleartext `http:` is rejected by the parent bridge).

Out of scope:

- Markdown a person pastes, uploads, or opens in their own browser, with no path to another person’s session
- Denial of service from very large documents in the local browser
- Hosts or forks that drop the shipped `.htaccess` or the Node server’s security headers
- Attacks that need a modified build, disabled browser protections, or an accepted invalid TLS certificate
- Issues in a dependency or CDN that this app does not expose; report those to the upstream project
- DNS rebinding that maps an allowlisted hostname to a private IP in the victim’s resolver (no post-DNS check in-browser)
- Migrating Drive OAuth to authorization-code + PKCE without adding a token-exchange backend

## Production ops checklist (Cloudflare + Apache origin)

Shipped `dist/` Apache rules assume Cloudflare proxies the hostname and Apache serves the origin. Confirm these outside the repo after each deploy or edge change:

1. **Origin access:** Prefer Cloudflare Authenticated Origin Pulls and/or firewall rules that allow only [Cloudflare IP ranges](https://www.cloudflare.com/ips/) to the origin. Probe the bare origin IP/hostname without going through Cloudflare and expect denial.
2. **SSL/TLS mode:** Cloudflare **Full (strict)** — not Flexible. Flexible can cause redirect loops or cleartext origin hops.
3. **Always Use HTTPS** and apex/`www` redirects: align with Apache so chains stay ≤1 hop (including trailing-slash normalization for the app mount).
4. **Header uniqueness:** `curl -sI https://markdown.ericperret.org/` (and each helper path) should show a single CSP, COEP, HSTS (`includeSubDomains; preload`), and `Cache-Control: no-cache` on shell HTML — no leftover parent `public_html` Speculation-Rules / Link / CSP. Mermaid sandbox HTML must include `sandbox allow-scripts` in CSP (opaque origin); without it diagrams hang. After `.htaccess`-only deploys, purge Cloudflare for `/mermaid-sandbox/*` — hashed sandbox docs are `immutable` and can keep stale header-less responses. The service worker also refuses CSP-less precache hits while online and revalidates (same failure mode if an old SW cache survives).
5. **Sensitive artifacts:** `curl -sI …/csp.json` and `…/.htaccess` → 403. Do not upload source maps or VCS metadata into `public_html`.
6. **Edge cache:** Do not override origin `no-cache` / `no-store` for HTML, `sw.js`, helpers, or JSON at Cloudflare.
7. **HSTS preload:** After production serves `Strict-Transport-Security: max-age=31536000; includeSubDomains; preload` on the apex and HTTPS-only subdomains, submit at [hstspreload.org](https://hstspreload.org/) (ops step; not automated by the build).
