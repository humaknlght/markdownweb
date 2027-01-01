# MushinDraft

[![CI](https://github.com/humaknlght/MushinDraft/actions/workflows/ci.yml/badge.svg)](https://github.com/humaknlght/MushinDraft/actions/workflows/ci.yml)

A fast, client-side Markdown editor. Paste upload, or open Markdown and see rendered HTML beside it. Everything runs in the browser — no server processing.

**Try it:** [https://markdown.ericperret.org/](https://markdown.ericperret.org/)

**Guide:** [https://markdown.ericperret.org/guide.html](https://markdown.ericperret.org/guide.html) · [GUIDE.md](GUIDE.md) · [llms.txt](https://markdown.ericperret.org/llms.txt)

![MushinDraft — split editor and live HTML preview with Mermaid and GitHub alerts](docs/screenshot.png)

## Features

- Live split-pane editor and preview
- Collapse the editor or preview for more space
- Paste an image into the editor (inserted as a base64 data-URI Markdown image at the caret)
- Upload `.md`, `.markdown`, or `.txt` files
- Shareable **edit** links (`#mdz=` compressed Markdown + `theme` + `view=edit`)
- **External content** modal when Markdown arrived via share URL, upload, or OS file launch (Accept to keep, Reject to restore your draft and clear `#md` / `#mdz`). Preview and editor syntax highlighting stay off until Accept.
- Present mode walks the doc by `h1`/`h2` sections (arrow keys / Space)
- **Slides** mode keeps the editor open while the preview walks those same sections
- Print / Save as PDF styles that hide chrome and keep the article clean
- Read aloud with high-quality voice picking, optional Phonon 31M offline neural TTS, and word highlighting (in supported browsers)
- **Writing tools** (Chrome on-device AI, when available): Write, Rewrite, and Proofread via Writer/Rewriter/Proofreader or the Prompt API
- **AI Explain** (Chrome Prompt API, when available): while comparing, a floating button on the right pane opens an on-device AI TLDR and short written summary of the two documents
- Theme dropdown: GitHub Light, GitHub Dark, Sepia, Terminal, Salesforce Cosmos, Fancy
- Syntax highlighting in the Markdown editor and for fenced code blocks in the preview
- Emoji shortcodes (`:wink:`) and emoticons (`:-)`, `;)`)
- ASCII arrows (`->` → `→`, `<-` → `←`)
- GitHub alert callouts (`> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`)
- Definition lists (`Term` / `: definition`)
- YAML front matter at the start of a document → metadata table in the preview
- Mermaid diagrams from fenced `mermaid` code blocks (ESM build loaded on demand from jsDelivr with SRI on the entry and nested chunks; diagram chunks cached after first use)
- Local history of recent Markdown (remembered in `localStorage`)
- Progressive Web App: installable, offline (including CDN libs), update prompt
- Installed PWA can open `.md` / `.markdown` (and related text) files via “Open with” / OS default-app settings (Chromium desktop)

## Project layout

```
src/              Source (edit here)
  app/            Main app entry (app.js)
  markdown/       Markdown extensions and highlight helpers
  lib/            Editor features (fs, history, share, export, …)
  drive/          Optional Google Drive bridge
  gist/           Optional GitHub Gist bridge (Octokit)
  styles/         CSS
  assets/         Images, icons, audio
public/           Apache .htaccess copied into the build
scripts/          Production build script
skills/           Portable AI skills (Claude, Gemini, Grok, ChatGPT)
dist/             Optimized build output (deploy this; flat URLs)
```

## AI skill: review Markdown in this app

`skills/review-markdown/` is an Agent Skill (`SKILL.md`) for Claude, Gemini, Grok, and ChatGPT. It tells the assistant to open Markdown plans and documents in [https://markdown.ericperret.org/](https://markdown.ericperret.org/), walk you through installing the app when it is missing, and write later edits to the same file so you can **Reload and Diff** in the editor.

In the app, open **More → Install AI skill** to copy the CLI command or download the zip. Compare the zip SHA-256 with [skills/review-markdown/INSTALL.md](skills/review-markdown/INSTALL.md) on GitHub before installing. Current source hashes:

- `skills/review-markdown/scripts/open_markdown.py`: `ed529bb290131ad6df5a39a7ec64f8a6e6a17537f454b48d04176f98e5d1d654`
- `skills/review-markdown/SKILL.md`: `2dd7b5936084dcacd7919ff4ffe1bfc27133a44f363c64ae030f13eac5ab6b2b`

Install steps for each assistant are also in that INSTALL.md.

## Develop

```bash
npm install
npm run dev
```

Open [https://127.0.0.1:3456](https://127.0.0.1:3456) (self-signed TLS so the server can speak HTTP/2; accept the browser warning once).

`npm run dev` and `npm run preview` use a small Node server that applies the same security headers as `public/.htaccess` (plain static servers like `serve` or Python’s `http.server` ignore `.htaccess`). When HTTP/2 is available it serves over HTTPS with HTTP/1.1 fallback; otherwise plain HTTP/1.1.

## Lint

```bash
npm run lint        # Biome check (format + lint; same as CI)
npm run lint:staged # Biome on staged files
npm run lint:fix   # apply safe fixes + format
npm run precommit   # lint:staged + npm test (Husky pre-commit)
```

## Tests

```bash
npm test            # unit + script checks (node:test; also on pre-commit)
npm run test:e2e    # Playwright Chromium against the src server
npm run test:build  # production build invariants (opt-in; slower)
npm run test:all    # all of the above (CI)
```

## Production build

```bash
npm install
npm run build
```

This writes a minified, bundled site to `dist/`:

- Bundles and minifies app JS (marked, DOMPurify, highlight.js, gemoji, yaml, Mermaid, and on-demand highlight.js languages load from jsDelivr with import-map Subresource Integrity, including Mermaid’s nested chunks)
- Minifies CSS and HTML
- **Content-hashes** JS, CSS, and images (`app.a1b2c3d4.js`, etc.) and rewrites HTML/CSS references for cache busting
- Precompresses HTML/CSS/JS with Zopfli (gzip) and brotli q=11; Apache (and `npm run preview`) serve brotli first, then gzip
- Injects a SHA-256 CSP hash for the inline theme boot script (no `unsafe-inline` for scripts)

When bumping a CDN dependency version (marked, DOMPurify, highlight.js, gemoji, yaml, Mermaid, or Excalifont) or `phonon-tts`, regenerate the committed SRI manifests:

```bash
npm run update:cdn-sri
```

That rewrites `src/cdn-integrity.json` and `src/app/speech/phonon-runtime-integrity.js`. `npm run build` / `npm run dev` inject the CDN hashes into the import map; the app reads the allowlist from that map at runtime. Phonon JS and WASM files are checked against the runtime map before the worker starts.

Preview the build:

```bash
npm run preview
```

## Deploy to Apache

Copy everything inside `dist/` to your Apache document root (or VirtualHost directory), for example:

```bash
rsync -av --delete dist/ /var/www/html/markdown/
```

Ensure these modules are enabled when possible: `mod_mime`, `mod_deflate`, `mod_expires`, `mod_headers`. The included `.htaccess` sets MIME types, compression, and cache headers.

## Share URL format

Markdown is compressed with **deflate-raw**, then encoded as base64url in the hash, along with optional presentation options:

```
https://example.com/#mdz=<deflate-raw+base64url>&theme=fancy&view=edit
```

| Param   | Values                                                                        | Notes                                       |
| ------- | ----------------------------------------------------------------------------- | ------------------------------------------- |
| `mdz`   | deflate-raw → base64url Markdown                                              | Preferred; used by new share links          |
| `md`    | base64url Markdown (uncompressed)                                             | Legacy; still decoded for older links       |
| `theme` | `github-light`, `github-dark`, `sepia`, `terminal`, `salesforce`, `fancy`     | Optional; locks the look of the shared page |
| `view`  | `edit` (share links); also `reader`, `present`, `slides` for local navigation | Share button always writes `view=edit`      |

Query form also works (`?mdz=...` or legacy `?md=...`). On load, URL content takes priority over the saved draft and opens in **edit** so the recipient can read the source before Accepting. Very long documents can still produce URLs some apps truncate; the share toast warns when a link exceeds ~16KB.

Use the share control to copy a link. After Accept, **Present**, **Print**, and **Slides** are available as usual.

## Chrome Writing tools

On supported Chrome builds, the first launch asks whether to enable on-device AI features and explains Write, Rewrite, Proofread, and AI Explain. After you enable them, the toolbar **Writing tools** menu offers on-device Write, Rewrite, and Proofread (Gemini Nano). Dedicated Writer / Rewriter / Proofreader APIs are used when present; otherwise the [Prompt API](https://developer.chrome.com/docs/ai/prompt-api) (`LanguageModel`, Chrome 148+) powers the same flows. The menu stays hidden when none of these APIs are available, or until AI features are enabled. If you skip the first-launch prompt, **Enable AI features** in the toolbar menu opens it again.

While a history, disk, or writing-tool comparison is open, **AI Explain** floats over the top-right of the right pane when the Prompt API is available and AI features are enabled. It opens a dialog that says the summary is written by Chrome’s on-device AI. The button stays hidden when `LanguageModel` is missing.

### Local (`127.0.0.1`)

For Prompt API (recommended path on current Chrome):

- `chrome://flags/#prompt-api-for-gemini-nano` (or wait for Chrome 148+ where it ships)

Optional dedicated APIs (when still exposed behind flags):

- `chrome://flags/#writer-api`
- `chrome://flags/#rewriter-api`
- `chrome://flags/#proofreader-api`

Also enable **Optimization Guide On Device Model** if prompted, and check `chrome://on-device-internals` for model download status. Hardware requirements apply (desktop OS, sufficient RAM/storage/GPU or CPU cores).

### Production ([https://markdown.ericperret.org/](https://markdown.ericperret.org/))

With Chrome 148+, the Prompt API is available on the open web (no origin trial). Older Writer / Rewriter / Proofreader origin trials have ended; those dedicated APIs are used automatically when Chrome exposes them.

Permissions-Policy allows `writer`, `rewriter`, `proofreader`, and `language-model` for `self`.
