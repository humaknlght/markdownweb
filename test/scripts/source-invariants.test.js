import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  applyCdnIntegrity,
  loadCdnIntegrity,
} from "../../scripts/cdn-integrity.mjs";
import {
  buildContentSecurityPolicy,
  buildMermaidSandboxContentSecurityPolicy,
  inlineScriptHashes,
} from "../../scripts/csp.mjs";
import { collectCssGraphSync } from "../../scripts/css-entry.mjs";
import { renderMermaidSandboxHtml } from "../../scripts/mermaid-sandbox.mjs";
import {
  CDN_LAZY,
  CDN_PRECACHE,
  MERMAID_SANDBOX_CDN_ENTRIES,
  mermaidSandboxCdnGraphUrls,
} from "../../scripts/pwa.mjs";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const srcDir = path.join(root, "src");

/** Strip line and block comments without touching string literals. */
function stripJsComments(source) {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    const n = source[i + 1];
    if (c === '"' || c === "'" || c === "`") {
      const quote = c;
      out += c;
      i += 1;
      while (i < source.length) {
        const ch = source[i];
        out += ch;
        if (ch === "\\" && quote !== "`") {
          i += 1;
          if (i < source.length) out += source[i];
        } else if (ch === quote) {
          i += 1;
          break;
        } else if (quote === "`" && ch === "$" && source[i + 1] === "{") {
          out += "{";
          i += 2;
          let depth = 1;
          while (i < source.length && depth > 0) {
            const t = source[i];
            out += t;
            if (t === "{") depth += 1;
            else if (t === "}") depth -= 1;
            i += 1;
          }
          continue;
        }
        i += 1;
      }
      continue;
    }
    if (c === "/" && n === "/") {
      i += 2;
      while (i < source.length && source[i] !== "\n") i += 1;
      continue;
    }
    if (c === "/" && n === "*") {
      i += 2;
      while (
        i < source.length &&
        !(source[i] === "*" && source[i + 1] === "/")
      ) {
        i += 1;
      }
      i += 2;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

function isBareModuleSpecifier(spec) {
  if (!spec) return false;
  if (spec.startsWith("./") || spec.startsWith("../")) return false;
  if (
    spec.startsWith("/") ||
    spec.startsWith("http:") ||
    spec.startsWith("https:")
  ) {
    return false;
  }
  return true;
}

/** Runtime bare imports in a JS source string (JSDoc type imports excluded via comment strip). */
function collectBareImports(source) {
  const code = stripJsComments(source);
  const found = new Set();
  for (const match of code.matchAll(
    /\bfrom\s*["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  )) {
    const spec = match[1] || match[2];
    if (isBareModuleSpecifier(spec)) found.add(spec);
  }
  return found;
}

async function walkJsFiles(dir) {
  /** @type {string[]} */
  const files = [];
  for (const ent of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (ent.name === "node_modules") continue;
      files.push(...(await walkJsFiles(full)));
    } else if (ent.isFile() && ent.name.endsWith(".js")) {
      files.push(full);
    }
  }
  return files;
}

function parseImportMap(html) {
  const body = html.match(
    /<script\b[^>]*\btype=["']importmap["'][^>]*>([\s\S]*?)<\/script>/i,
  )?.[1];
  assert.ok(body, "import map missing");
  return JSON.parse(body);
}

describe("static source invariants", () => {
  it("maps every src bare import and precaches import-map CDN URLs", async () => {
    const html = await fs.readFile(path.join(srcDir, "index.html"), "utf8");
    const map = parseImportMap(html);
    const mapped = new Set(Object.keys(map.imports || {}));
    assert.ok(mapped.size > 0, "import map has no imports");

    const bare = new Set();
    for (const file of await walkJsFiles(srcDir)) {
      const source = await fs.readFile(file, "utf8");
      for (const spec of collectBareImports(source)) bare.add(spec);
    }
    assert.ok(bare.size > 0, "expected at least one bare import under src/");

    const missingMap = [...bare].filter((spec) => !mapped.has(spec)).sort();
    assert.deepEqual(
      missingMap,
      [],
      `bare imports missing from import map (breaks npm run dev / e2e src serve):\n  ${missingMap.join("\n  ")}`,
    );

    const integrity = await loadCdnIntegrity();
    const precache = new Set(CDN_PRECACHE);
    for (const [bareName, url] of Object.entries(map.imports)) {
      // Phonon must be same-origin: COEP blocks cross-origin module workers.
      if (bareName === "phonon-tts") {
        assert.match(
          url,
          /^\.\/vendor\/phonon-tts\//,
          `import map "${bareName}" should be same-origin vendor`,
        );
        continue;
      }
      assert.match(
        url,
        /^https:\/\/cdn\.jsdelivr\.net\//,
        `import map "${bareName}" should point at jsDelivr`,
      );
      assert.ok(
        precache.has(url),
        `import map "${bareName}" URL missing from CDN_PRECACHE: ${url}`,
      );
      assert.equal(
        typeof integrity[url],
        "string",
        `import map "${bareName}" URL missing SRI: ${url}`,
      );
      assert.match(integrity[url], /^sha384-/);
    }
  });

  it("keeps import map, CDN_PRECACHE, and THEMES in sync", async () => {
    const html = await fs.readFile(path.join(root, "src/index.html"), "utf8");
    assert.match(html, /type="importmap"/);
    // Firefox speculative loading ignores import maps that appear after
    // classic scripts or modulepreload (bare CDN imports then fail).
    const importMapAt = html.indexOf('type="importmap"');
    const firstScriptAt = html.search(/<script(?![^>]*type="importmap")/i);
    const firstPreloadAt = html.indexOf('rel="modulepreload"');
    assert.ok(importMapAt >= 0, "import map missing");
    assert.ok(
      firstScriptAt < 0 || importMapAt < firstScriptAt,
      "import map must precede other <script> tags",
    );
    assert.ok(
      firstPreloadAt < 0 || importMapAt < firstPreloadAt,
      "import map must precede modulepreload links",
    );
    assert.doesNotMatch(
      html,
      /rel="preconnect"/,
      "jsDelivr preconnect belongs on the HTML Link response header",
    );
    assert.doesNotMatch(
      html,
      /rel="modulepreload"[\s\S]{0,160}gemoji@/,
      "gemoji must stay off the first-load modulepreload list",
    );
    assert.doesNotMatch(
      html,
      /rel="modulepreload"[\s\S]{0,160}yaml@/,
      "yaml must stay off the first-load modulepreload list",
    );
    assert.match(html, /window\.__MD_SW__="__SW_URL__"/);
    assert.match(
      html,
      /window\.__MD_MERMAID_SANDBOX__="__MERMAID_SANDBOX_URL__"/,
    );
    assert.match(
      await fs.readFile(path.join(root, "scripts/build.mjs"), "utf8"),
      /injectProductionModulePreloads/,
    );
    assert.match(html, /__MD_DRIVE_CONFIG_FETCH__/);
    assert.match(html, /google-drive-config\.json/);
    assert.match(html, /__MD_GIST_CONFIG_FETCH__/);
    assert.match(html, /github-gist-config\.json/);
    assert.match(html, /marked@18\.1\.1/);
    assert.match(html, /dompurify@3\.4\.17/);
    assert.match(html, /gemoji@8\.1\.0/);
    assert.match(html, /yaml@2\.9\.1/);
    assert.match(html, /@octokit\/rest@22\.0\.1/);
    assert.match(html, /"phonon-tts": "\.\/vendor\/phonon-tts\/index\.js"/);

    const constants = await fs.readFile(
      path.join(root, "src/app/constants.js"),
      "utf8",
    );
    const lazy = await fs.readFile(
      path.join(root, "src/app/lazy-modules.js"),
      "utf8",
    );
    assert.match(
      constants,
      /THEMES = \[\s*"github-light",\s*"github-dark",\s*"sepia",\s*"terminal",\s*"salesforce",\s*"fancy",\s*"zen",\s*\]/,
    );
    assert.match(lazy, /import\("\.\.\/lib\/export\.js"\)/);
    assert.doesNotMatch(lazy, /from ["']\.\.\/lib\/export\.js["']/);
    assert.match(lazy, /import\("\.\.\/lib\/chrome-ai\.js"\)/);
    assert.doesNotMatch(lazy, /from ["']\.\.\/lib\/chrome-ai\.js["']/);
    assert.match(lazy, /import\("\.\.\/lib\/theme-zen\.js"\)/);
    assert.doesNotMatch(lazy, /from ["']\.\.\/lib\/theme-zen\.js["']/);
    assert.match(lazy, /loadZenCss/);

    const vendorDeps = await fs.readFile(
      path.join(root, "src/app/vendor-deps.js"),
      "utf8",
    );
    const markedSetup = await fs.readFile(
      path.join(root, "src/app/marked-setup.js"),
      "utf8",
    );
    const markdownUtils = await fs.readFile(
      path.join(root, "src/markdown/markdown-utils.js"),
      "utf8",
    );
    const markedExtras = await fs.readFile(
      path.join(root, "src/app/marked-extras.js"),
      "utf8",
    );
    assert.doesNotMatch(
      vendorDeps,
      /markdown\/emoji\.js|markdown\/frontmatter\.js/,
    );
    assert.doesNotMatch(
      markedSetup,
      /from ["'][^"']*markdown\/(?:emoji|frontmatter)\.js["']/,
    );
    assert.doesNotMatch(markdownUtils, /from ["']\.\/frontmatter\.js["']/);
    assert.match(markedExtras, /import\("\.\.\/markdown\/emoji\.js"\)/);
    assert.match(markedExtras, /import\("\.\.\/markdown\/frontmatter\.js"\)/);
    assert.doesNotMatch(
      markedExtras,
      /from ["']\.\.\/markdown\/(?:emoji|frontmatter)\.js["']/,
    );
    assert.match(lazy, /zen\.css/);
    const zenCss = await fs.readFile(
      path.join(root, "src/styles/zen.css"),
      "utf8",
    );
    assert.match(zenCss, /data-theme="zen"/);
    assert.doesNotMatch(
      await fs.readFile(path.join(root, "src/styles/styles.css"), "utf8"),
      /\/\* Secret Zen theme/,
    );
    assert.doesNotMatch(lazy, /cdn-integrity-urls\.js/);
    assert.match(lazy, /cdnIntegrityUrlSet/);
    assert.match(lazy, /script\[type=["']importmap["']\]/);
    // Theme boot script list in HTML must mention the same themes
    for (const theme of [
      "github-light",
      "github-dark",
      "sepia",
      "terminal",
      "salesforce",
      "fancy",
      "zen",
    ]) {
      assert.match(html, new RegExp(theme));
    }
  });

  it("opens JSON through the same editable-name check as the Files drawer", async () => {
    const openDrop = await fs.readFile(
      path.join(srcDir, "app/files/open-drop.js"),
      "utf8",
    );
    assert.match(openDrop, /isEditableFileName/);
    assert.doesNotMatch(openDrop, /TEXT_FILE_RE/);
    const html = await fs.readFile(path.join(srcDir, "index.html"), "utf8");
    assert.match(html, /id="file-input"[\s\S]*?accept="[^"]*\.json/);
  });

  it("keeps main stylesheet feature files at most 300 lines", async () => {
    const entry = path.join(srcDir, "styles", "styles.css");
    const files = collectCssGraphSync(entry).filter(
      (file) => path.resolve(file) !== path.resolve(entry),
    );
    assert.ok(files.length >= 10, "expected feature CSS files");
    const over = [];
    for (const file of files) {
      const text = await fs.readFile(file, "utf8");
      const n = text.split(/\n/).filter((line, i, all) => {
        if (i === all.length - 1 && line === "") return false;
        return true;
      }).length;
      if (n > 300) over.push(`${path.basename(file)}: ${n}`);
    }
    assert.deepEqual(over, [], "feature CSS files must be ≤300 lines");
  });

  it("covers every CDN URL with an SRI hash", async () => {
    const integrity = await loadCdnIntegrity();
    const urls = Object.keys(integrity);
    assert.ok(
      urls.length >= 100,
      `expected a full CDN graph, got ${urls.length}`,
    );

    for (const url of CDN_PRECACHE) {
      assert.equal(typeof integrity[url], "string", `missing SRI for ${url}`);
      assert.match(integrity[url], /^sha384-/);
    }

    assert.ok(CDN_LAZY.length >= 1, "expected at least one CDN_LAZY module");
    for (const url of CDN_LAZY) {
      assert.equal(typeof integrity[url], "string", `missing SRI for ${url}`);
      assert.match(integrity[url], /^sha384-/);
    }
    assert.ok(
      urls.some((u) => u.includes("/npm/roughjs@")),
      "expected svg2roughjs dependency roughjs in the SRI graph",
    );

    const mermaidEntry = CDN_LAZY.find((u) => u.includes("/mermaid@"));
    assert.ok(mermaidEntry);
    assert.ok(
      CDN_PRECACHE.some((u) => u.includes("/mermaid@")),
      "Mermaid entry must be SW-precached so the parent can feed the sandbox offline",
    );
    assert.ok(
      mermaidSandboxCdnGraphUrls().length >= 20,
      "expected full Mermaid/svg2roughjs graph for offline precache",
    );
    assert.deepEqual(CDN_LAZY, MERMAID_SANDBOX_CDN_ENTRIES);
    const mermaidChunks = urls.filter((u) =>
      u.includes("/chunks/mermaid.esm.min/"),
    );
    assert.ok(
      mermaidChunks.length >= 20,
      `expected Mermaid nested chunks, got ${mermaidChunks.length}`,
    );

    const hljsLangs = urls.filter(
      (u) => u.includes("/es/languages/") && u.endsWith(".min.js"),
    );
    assert.ok(
      hljsLangs.length >= 100,
      `expected highlight.js languages, got ${hljsLangs.length}`,
    );
    assert.ok(
      integrity[
        "https://cdn.jsdelivr.net/npm/@highlightjs/cdn-assets@11.12.0/es/languages/javascript.min.js"
      ],
    );
    assert.equal(
      integrity[
        "https://cdn.jsdelivr.net/npm/excalifont@1.0.0/fonts/Excalifont-Regular.woff2"
      ]?.startsWith("sha384-"),
      true,
      "Excalifont woff2 must have an SRI hash",
    );
    assert.equal(
      integrity[
        "https://cdn.jsdelivr.net/npm/excalifont@1.0.0/fonts/Excalifont-Regular.woff"
      ]?.startsWith("sha384-"),
      true,
      "Excalifont woff must have an SRI hash",
    );
    assert.equal(
      Object.keys(integrity).some((url) => url.includes("phonon-tts@")),
      false,
      "Phonon is same-origin; CDN integrity must not list a stale phonon-tts URL",
    );
  });

  it("injects the CDN integrity map into the import map", async () => {
    const html = await fs.readFile(path.join(root, "src/index.html"), "utf8");
    const integrity = await loadCdnIntegrity();
    const injected = applyCdnIntegrity(html, integrity);
    const body = injected.match(
      /<script\b[^>]*\btype=["']importmap["'][^>]*>([\s\S]*?)<\/script>/i,
    )?.[1];
    assert.ok(body, "import map missing after injection");
    const map = JSON.parse(body);
    assert.equal(
      Object.keys(map.integrity).length,
      Object.keys(integrity).length,
    );
    assert.equal(
      map.integrity[
        "https://cdn.jsdelivr.net/npm/mermaid@12.2.0/dist/mermaid.esm.min.mjs"
      ],
      integrity[
        "https://cdn.jsdelivr.net/npm/mermaid@12.2.0/dist/mermaid.esm.min.mjs"
      ],
    );
    assert.match(injected, /languages\/javascript\.min\.js":\s*"sha384-/);

    // App allowlist is derived from this same injected map at runtime.
    assert.deepEqual(
      Object.keys(map.integrity).sort(),
      Object.keys(integrity).sort(),
    );
  });

  it("robots.txt and sitemap.xml list the production indexable URLs", async () => {
    const robots = await fs.readFile(
      path.join(root, "public/robots.txt"),
      "utf8",
    );
    assert.match(robots, /User-agent:\s*\*/);
    assert.match(robots, /Disallow:\s*\/drive-helper\//);
    assert.match(robots, /Disallow:\s*\/url-fetch-helper\//);
    assert.match(robots, /Disallow:\s*\/mermaid-sandbox\//);
    assert.match(robots, /User-agent:\s*GPTBot/);
    assert.match(robots, /User-agent:\s*ClaudeBot/);
    assert.match(
      robots,
      /Sitemap:\s*https:\/\/markdown\.ericperret\.org\/sitemap\.xml/,
    );
    assert.doesNotMatch(robots, /dev\.ericperret\.org/);

    const sitemap = await fs.readFile(
      path.join(root, "public/sitemap.xml"),
      "utf8",
    );
    assert.match(sitemap, /https:\/\/markdown\.ericperret\.org\//);
    assert.match(sitemap, /https:\/\/markdown\.ericperret\.org\/guide\.html/);
    assert.match(sitemap, /https:\/\/markdown\.ericperret\.org\/GUIDE\.md/);
    assert.match(sitemap, /https:\/\/markdown\.ericperret\.org\/privacy\.html/);
    assert.doesNotMatch(sitemap, /drive-helper/);
    assert.doesNotMatch(sitemap, /url-fetch-helper/);
    assert.doesNotMatch(sitemap, /dev\.ericperret\.org/);

    const llms = await fs.readFile(path.join(root, "public/llms.txt"), "utf8");
    assert.match(llms, /^# MushinDraft/m);
    assert.match(llms, /https:\/\/markdown\.ericperret\.org\/guide\.html/);
    assert.match(llms, /https:\/\/markdown\.ericperret\.org\/GUIDE\.md/);
    assert.match(llms, /https:\/\/markdown\.ericperret\.org\/privacy\.html/);

    const index = await fs.readFile(path.join(srcDir, "index.html"), "utf8");
    assert.match(index, /rel="describedby"/);
    assert.match(index, /href="\.\/guide\.html"/);
    const jsonLdMatch = index.match(
      /<script type="application\/ld\+json">([\s\S]*?)<\/script>/,
    );
    assert.ok(jsonLdMatch, "missing JSON-LD structured data");
    const structured = JSON.parse(jsonLdMatch[1]);
    assert.equal(structured["@context"], "https://schema.org");
    const graph = structured["@graph"];
    const ids = graph.map((node) => node["@id"]);
    assert.equal(
      new Set(ids).size,
      ids.length,
      "JSON-LD @id values must be unique",
    );
    const person = graph.find((node) => node["@type"] === "Person");
    const website = graph.find((node) => node["@type"] === "WebSite");
    const app = graph.find((node) => node["@type"] === "WebApplication");
    assert.equal(person["@id"], "https://www.ericperret.org/#person");
    assert.equal(person.url, "https://www.ericperret.org/");
    assert.equal(website["@id"], "https://markdown.ericperret.org/#website");
    assert.equal(website.name, "MushinDraft");
    assert.equal(website.url, "https://markdown.ericperret.org/");
    assert.equal(website.publisher["@id"], person["@id"]);
    assert.equal(app["@id"], "https://markdown.ericperret.org/#app");
    assert.equal(app.url, "https://markdown.ericperret.org/");
    assert.equal(app.author["@id"], person["@id"]);
    assert.equal(app.isPartOf["@id"], website["@id"]);
    const jsonLdAt = index.lastIndexOf('type="application/ld+json"');
    const appScriptAt = index.lastIndexOf('src="app/app.js"');
    assert.ok(jsonLdAt > appScriptAt, "JSON-LD belongs at the end of <body>");
    assert.ok(
      jsonLdAt < index.lastIndexOf("</body>"),
      "JSON-LD must stay inside <body>",
    );

    const guide = await fs.readFile(path.join(srcDir, "guide.html"), "utf8");
    assert.match(
      guide,
      /rel="canonical" href="https:\/\/markdown\.ericperret\.org\/guide\.html"/,
    );
    assert.match(guide, /What is MushinDraft\?/);
  });

  it("htaccess has security and cache rules", async () => {
    const ht = await fs.readFile(path.join(root, "public/.htaccess"), "utf8");
    assert.match(ht, /DirectorySlash On/);
    assert.match(ht, /robots\\.txt\|sitemap\\.xml/);
    assert.match(ht, /__MAIN_CSP__/);
    assert.doesNotMatch(ht, /__SCRIPT_SRC__/);
    assert.match(ht, /__GUIDE_URL__/);
    assert.match(ht, /__PHONON_URL__/);
    assert.match(ht, /__MERMAID_URL__/);
    assert.match(ht, /__FILES_URL__/);
    assert.match(
      ht,
      /SetEnvIf Request_URI "\(\^\|\/\)\(drive-helper\|url-fetch-helper\|mermaid-sandbox\)\(\/\|\$\)" IS_DRIVE_HELPER/,
    );
    assert.match(
      ht,
      /SetEnvIf Request_URI "\(\^\|\/\)mermaid-sandbox\(\/\|\$\)" IS_MERMAID_SANDBOX/,
    );
    assert.match(
      ht,
      /Strict-Transport-Security "max-age=31536000; includeSubDomains; preload"/,
    );
    assert.match(ht, /Require all denied/);
    assert.match(ht, /csp\\.json/);
    assert.match(ht, /FilesMatch "\\.json\$"/);
    assert.match(
      ht,
      /Cross-Origin-Embedder-Policy "require-corp" env=IS_MERMAID_SANDBOX/,
    );
    assert.match(
      ht,
      /Cross-Origin-Embedder-Policy "require-corp" env=IS_URL_FETCH_HELPER/,
    );
    assert.match(
      ht,
      /Cross-Origin-Embedder-Policy "unsafe-none" env=IS_DRIVE_AUTH_HELPER/,
    );
    // Parent FilesMatch must re-apply helper CSPs after unset (subdirectory loses).
    assert.match(
      ht,
      /Content-Security-Policy "__MERMAID_SANDBOX_CSP__" env=IS_MERMAID_SANDBOX/,
    );
    assert.match(
      ht,
      /Content-Security-Policy "__URL_FETCH_HELPER_CSP__" env=IS_URL_FETCH_HELPER/,
    );
    assert.match(
      ht,
      /Content-Security-Policy "__DRIVE_HELPER_CSP__" env=IS_DRIVE_AUTH_HELPER/,
    );
    assert.match(ht, /Referrer-Policy "no-referrer" env=IS_MERMAID_SANDBOX/);
    assert.match(ht, /env=!IS_DRIVE_HELPER/);
    const mermaidSandboxHt = await fs.readFile(
      path.join(root, "public/mermaid-sandbox/.htaccess"),
      "utf8",
    );
    assert.match(mermaidSandboxHt, /__MERMAID_SANDBOX_CSP__/);
    assert.match(mermaidSandboxHt, /X-Frame-Options "SAMEORIGIN"/);
    assert.match(
      mermaidSandboxHt,
      /Cross-Origin-Embedder-Policy "require-corp"/,
    );
    assert.match(mermaidSandboxHt, /Permissions-Policy "/);
    assert.match(mermaidSandboxHt, /publickey-credentials-get=\(\)/);
    assert.match(mermaidSandboxHt, /fullscreen=\(\)/);
    assert.doesNotMatch(mermaidSandboxHt, /publickey-credentials-get=\(self\)/);
    assert.match(
      mermaidSandboxHt,
      /Strict-Transport-Security "max-age=31536000; includeSubDomains; preload"/,
    );
    const helperHt = await fs.readFile(
      path.join(root, "public/drive-helper/.htaccess"),
      "utf8",
    );
    assert.match(helperHt, /__DRIVE_HELPER_CSP__/);
    assert.match(helperHt, /Cross-Origin-Embedder-Policy "unsafe-none"/);
    assert.match(helperHt, /Permissions-Policy "/);
    assert.match(helperHt, /publickey-credentials-get=\(\)/);
    assert.doesNotMatch(helperHt, /publickey-credentials-get=\(self\)/);
    assert.match(
      helperHt,
      /Strict-Transport-Security "max-age=31536000; includeSubDomains; preload"/,
    );
    const urlFetchHt = await fs.readFile(
      path.join(root, "public/url-fetch-helper/.htaccess"),
      "utf8",
    );
    assert.match(urlFetchHt, /__URL_FETCH_HELPER_CSP__/);
    assert.match(urlFetchHt, /X-Frame-Options "SAMEORIGIN"/);
    assert.match(urlFetchHt, /Cross-Origin-Embedder-Policy "require-corp"/);
    assert.match(urlFetchHt, /Permissions-Policy "/);
    assert.match(urlFetchHt, /publickey-credentials-get=\(\)/);
    assert.doesNotMatch(urlFetchHt, /writer=\(self\)/);
    assert.match(
      urlFetchHt,
      /Strict-Transport-Security "max-age=31536000; includeSubDomains; preload"/,
    );
    assert.match(ht, /rel=prefetch/);
    assert.match(ht, /rel=preload;as=script;crossorigin/);
    assert.match(
      ht,
      /<https:\/\/cdn\.jsdelivr\.net>;rel=preconnect;crossorigin/,
    );
    assert.match(
      await fs.readFile(path.join(root, "scripts/serve.mjs"), "utf8"),
      /<https:\/\/cdn\.jsdelivr\.net>;rel=preconnect;crossorigin/,
    );
    assert.match(ht, /web-share=\(\)/);
    assert.match(ht, /autoplay=\(self\)/);
    assert.match(ht, /fullscreen=\(self\)/);
    assert.match(ht, /writer=\(self\)/);
    assert.match(ht, /rewriter=\(self\)/);
    assert.match(ht, /proofreader=\(self\)/);
    assert.match(ht, /language-model=\(self\)/);
    assert.match(ht, /publickey-credentials-create=\(self\)/);
    assert.match(ht, /publickey-credentials-get=\(self\)/);
    assert.match(ht, /Origin-Trial/);
    assert.match(ht, /og-image/);
    assert.match(ht, /Cross-Origin-Resource-Policy/);
    assert.match(ht, /FileETag MTime Size/);
    assert.match(ht, /FilesMatch "\^sw\\.js/);
    assert.match(ht, /Cross-Origin-Embedder-Policy "require-corp"/);
    // Main CSP body lives in csp.mjs (injected as __MAIN_CSP__ at build).
    const mainCsp = buildContentSecurityPolicy(
      "'self' 'wasm-unsafe-eval' 'sha256-test'",
    );
    assert.match(mainCsp, /www\.googleapis\.com/);
    assert.match(mainCsp, /api\.github\.com/);
    assert.match(mainCsp, /huggingface\.co/);
    assert.match(mainCsp, /wasm-unsafe-eval/);
    assert.match(mainCsp, /frame-src 'self'/);
    assert.match(mainCsp, /trusted-types md-editor/);
    assert.doesNotMatch(mainCsp, /dompurify/);
    assert.doesNotMatch(mainCsp, /allow-duplicates/);
    assert.match(mainCsp, /require-trusted-types-for 'script'/);
    assert.match(mainCsp, /img-src 'self' data: blob:/);
    assert.doesNotMatch(mainCsp, /img-src 'self' data: blob: https:/);
    assert.match(mainCsp, /style-src 'self'(?:;|$)/);
    assert.doesNotMatch(mainCsp, /style-src 'self' 'unsafe-inline'/);
  });

  it("loads Mermaid and svg2roughjs only inside the opaque-origin sandbox", async () => {
    const allowCdnName = new Set([
      "app/constants.js",
      "app/mermaid/sandbox.js",
      "lib/esm-cdn-graph.js",
    ]);
    for (const file of [
      ...(await walkJsFiles(path.join(srcDir, "app"))),
      ...(await walkJsFiles(path.join(srcDir, "lib"))),
    ]) {
      const rel = path.relative(srcDir, file);
      if (allowCdnName.has(rel)) continue;
      const code = stripJsComments(await fs.readFile(file, "utf8"));
      assert.doesNotMatch(
        code,
        /npm\/(?:mermaid|svg2roughjs)@/,
        `${rel} must not name Mermaid/svg2roughjs CDN URLs`,
      );
    }

    const runtime = await fs.readFile(
      path.join(srcDir, "mermaid-sandbox/runtime.js"),
      "utf8",
    );
    const cdnUrls = [
      ...runtime.matchAll(/"(https:\/\/cdn\.jsdelivr\.net\/[^"]+)"/g),
    ].map((m) => m[1]);
    assert.equal(cdnUrls.length, 2, cdnUrls.join("\n"));
    assert.deepEqual(cdnUrls, MERMAID_SANDBOX_CDN_ENTRIES);

    const constants = await fs.readFile(
      path.join(srcDir, "app/constants.js"),
      "utf8",
    );
    assert.match(
      constants,
      /MERMAID_SANDBOX_FRAME_SANDBOX = "allow-scripts";/,
      "sandbox frame must not get allow-same-origin",
    );
    const sandboxClient = await fs.readFile(
      path.join(srcDir, "app/mermaid/sandbox.js"),
      "utf8",
    );
    assert.doesNotMatch(
      sandboxClient,
      /setAttribute\(\s*["']sandbox["']/,
      "iframe sandbox attribute makes offline navigations fail before the service worker",
    );

    const html = await renderMermaidSandboxHtml(
      srcDir,
      await loadCdnIntegrity(),
    );
    // No static remote/module tags in the shell. Bootstrap may assign
    // `.type = "importmap"` dynamically after the parent feeds modules.
    assert.doesNotMatch(html, /<script\b[^>]*\bsrc=/i);
    assert.doesNotMatch(html, /<script\b[^>]*\btype=["']importmap["']/i);
    assert.doesNotMatch(html, /__MERMAID_RUNTIME_PLACEHOLDER__/);
    // Placeholder must be substituted with the runtime source (JSON-stringified).
    assert.match(html, /const MESSAGE_TYPE = \\*"md-mermaid-sandbox\\*/);
    assert.match(html, /action:\s*["']boot["']/);

    const csp = buildMermaidSandboxContentSecurityPolicy(
      inlineScriptHashes(html),
    );
    assert.match(csp, /(?:^|; )sandbox allow-scripts(?:;|$)/);
    assert.match(csp, /frame-ancestors 'self'/);
    const scriptSrc = csp.match(/script-src ([^;]+)/)?.[1] || "";
    assert.equal(scriptSrc, "blob: 'unsafe-inline'");
    assert.doesNotMatch(scriptSrc, /cdn\.jsdelivr\.net|'self'|sha256/);
  });
});
