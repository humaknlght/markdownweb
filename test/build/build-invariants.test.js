import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { brotliDecompressSync, gunzipSync } from "node:zlib";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

/** Critical-path entry budgets (HTTP/2 + content-hashed cache). */
const APP_ENTRY_MAX_RAW_BYTES = 300 * 1024;
const APP_ENTRY_MAX_BROTLI_BYTES = 100 * 1024;

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: root,
      env: { ...process.env, ...opts.env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d;
    });
    child.stderr.on("data", (d) => {
      stderr += d;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0)
        reject(
          new Error(`${cmd} ${args.join(" ")} failed (${code}): ${stderr}`),
        );
      else resolve({ stdout, stderr });
    });
  });
}

describe("production build invariants", { timeout: 180_000 }, () => {
  it("emits hashed assets, compression, and CSP hashes", async (t) => {
    // Slow: skip unless explicitly requested
    if (!process.env.RUN_BUILD_TESTS) {
      t.skip("set RUN_BUILD_TESTS=1 to run the full build check");
      return;
    }

    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "md-build-"));
    // Build writes to dist/ in-repo; snapshot then restore
    const dist = path.join(root, "dist");
    const backup = path.join(tmp, "dist-backup");
    try {
      await fs.cp(dist, backup, { recursive: true }).catch(() => {});
      await run("node", ["scripts/build.mjs"]);

      const html = await fs.readFile(path.join(dist, "index.html"), "utf8");
      assert.match(html, /src="app\.[a-f0-9]{8}\.js"/);
      assert.doesNotMatch(html, /src="chunk-/);
      assert.match(html, /type="importmap"/);
      assert.match(
        html,
        /mermaid@12\.2\.0\/dist\/mermaid\.esm\.min\.mjs":\s*"sha384-/,
      );
      assert.match(
        html,
        /@highlightjs\/cdn-assets@11\.12\.0\/es\/languages\/javascript\.min\.js":\s*"sha384-/,
      );
      // Google reads the site name from this block; it must survive minifying.
      const siteName = html.match(
        /<script type="application\/ld\+json">([\s\S]*?)<\/script>/,
      );
      assert.ok(siteName, "missing WebSite structured data");
      assert.doesNotMatch(
        siteName[1],
        /\n/,
        "production JSON-LD must be minified",
      );
      const structured = JSON.parse(siteName[1]);
      assert.equal(structured["@context"], "https://schema.org");
      const ids = structured["@graph"].map((node) => node["@id"]);
      assert.equal(
        new Set(ids).size,
        ids.length,
        "JSON-LD @id values must be unique",
      );
      const website = structured["@graph"].find(
        (node) => node["@type"] === "WebSite",
      );
      assert.equal(website.name, "MushinDraft");
      assert.equal(website.url, "https://markdown.ericperret.org/");
      assert.equal(website["@id"], "https://markdown.ericperret.org/#website");
      const app = structured["@graph"].find(
        (node) => node["@type"] === "WebApplication",
      );
      assert.equal(app["@id"], "https://markdown.ericperret.org/#app");
      assert.equal(app.isPartOf["@id"], website["@id"]);
      assert.match(html, /href="styles\.[a-f0-9]{8}\.css"/);
      assert.match(html, /href="print\.[a-f0-9]{8}\.css"[^>]*media="print"/);

      const ht = await fs.readFile(path.join(dist, ".htaccess"), "utf8");
      assert.doesNotMatch(ht, /__MAIN_CSP__/);
      assert.doesNotMatch(ht, /__SCRIPT_SRC__/);
      assert.doesNotMatch(ht, /__GUIDE_URL__/);
      assert.doesNotMatch(ht, /__PHONON_URL__/);
      assert.doesNotMatch(ht, /__MERMAID_URL__/);
      assert.doesNotMatch(ht, /__FILES_URL__/);
      assert.match(ht, /'sha256-/);
      assert.match(ht, /frame-src 'self'/);
      assert.match(ht, /trusted-types md-editor/);
      assert.match(ht, /require-trusted-types-for 'script'/);
      assert.match(
        ht,
        /Link "<https:\/\/cdn\.jsdelivr\.net>;rel=preconnect;crossorigin,<\.\/GUIDE\.[a-f0-9]{8}\.md>;rel=prefetch,<\.\/chunk-[A-Z0-9]+\.js>;rel=preload;as=script;crossorigin,<\.\/chunk-[A-Z0-9]+\.js>;rel=preload;as=script;crossorigin,<\.\/chunk-[A-Z0-9]+\.js>;rel=preload;as=script;crossorigin"/,
      );
      assert.match(ht, /FileETag MTime Size/);
      assert.match(ht, /FilesMatch "\^sw\\.js/);
      assert.match(ht, /Cache-Control "no-cache"/);
      assert.match(ht, /Cross-Origin-Embedder-Policy "require-corp"/);
      assert.match(
        ht,
        /SetEnvIf Request_URI "\(\^\|\/\)\(drive-helper\|url-fetch-helper\|mermaid-sandbox\)\(\/\|\$\)" IS_DRIVE_HELPER/,
      );
      assert.match(
        ht,
        /Strict-Transport-Security "max-age=31536000; includeSubDomains; preload"/,
      );
      assert.match(ht, /Require all denied/);
      assert.match(ht, /env=!IS_DRIVE_HELPER/);
      // Helper CSPs are filled into the parent FilesMatch (not left as placeholders).
      assert.doesNotMatch(ht, /__MERMAID_SANDBOX_CSP__/);
      assert.doesNotMatch(ht, /__URL_FETCH_HELPER_CSP__/);
      assert.doesNotMatch(ht, /__DRIVE_HELPER_CSP__/);
      assert.match(ht, /sandbox allow-scripts/);
      assert.match(ht, /connect-src 'self' https:/);
      assert.match(ht, /accounts\.google\.com/);
      const helperHt = await fs.readFile(
        path.join(dist, "drive-helper", ".htaccess"),
        "utf8",
      );
      assert.doesNotMatch(helperHt, /__DRIVE_HELPER_CSP__/);
      assert.match(helperHt, /Cross-Origin-Embedder-Policy "unsafe-none"/);
      assert.match(helperHt, /accounts\.google\.com/);
      const urlFetchHt = await fs.readFile(
        path.join(dist, "url-fetch-helper", ".htaccess"),
        "utf8",
      );
      assert.doesNotMatch(urlFetchHt, /__URL_FETCH_HELPER_CSP__/);
      assert.match(urlFetchHt, /connect-src 'self' https:/);
      assert.match(urlFetchHt, /X-Frame-Options "SAMEORIGIN"/);
      assert.match(urlFetchHt, /Cross-Origin-Embedder-Policy "require-corp"/);
      const mermaidSandboxHt = await fs.readFile(
        path.join(dist, "mermaid-sandbox", ".htaccess"),
        "utf8",
      );
      assert.doesNotMatch(mermaidSandboxHt, /__MERMAID_SANDBOX_CSP__/);
      assert.match(mermaidSandboxHt, /sandbox allow-scripts/);
      assert.match(mermaidSandboxHt, /script-src blob: 'unsafe-inline'/);
      const sandboxDir = path.join(dist, "mermaid-sandbox");
      const sandboxFiles = await fs.readdir(sandboxDir);
      const sandboxName = sandboxFiles.find((name) =>
        /^index\.[a-f0-9]{8}\.html$/.test(name),
      );
      assert.ok(sandboxName, "content-hashed mermaid sandbox document");
      assert.ok(!sandboxFiles.includes("index.html"));
      assert.match(
        html,
        new RegExp(
          `window\\.__MD_MERMAID_SANDBOX__="\\./mermaid-sandbox/${sandboxName}"`,
        ),
      );
      assert.doesNotMatch(html, /__MERMAID_SANDBOX_URL__/);
      const mermaidSandboxHtml = await fs.readFile(
        path.join(sandboxDir, sandboxName),
        "utf8",
      );
      assert.match(
        mermaidSandboxHt,
        /Cache-Control "public, max-age=31536000, immutable"/,
      );
      const sw = await fs.readFile(path.join(dist, "sw.js"), "utf8");
      assert.match(sw, new RegExp(`\\./mermaid-sandbox/${sandboxName}`));
      // html-minifier minifyJS may drop the space after `:`.
      assert.match(mermaidSandboxHtml, /action:\s*["']boot["']/);
      assert.match(
        mermaidSandboxHtml,
        /mermaid@12\.2\.0\/dist\/mermaid\.esm\.min\.mjs/,
      );
      // No static remote/module tags in the shell. Dynamic JS may assign
      // `.type = "importmap"` / `.src = blob:` after the parent feeds modules.
      assert.doesNotMatch(mermaidSandboxHtml, /<script\b[^>]*\bsrc=/i);
      assert.doesNotMatch(
        mermaidSandboxHtml,
        /<script\b[^>]*\btype=["']importmap["']/i,
      );

      const csp = JSON.parse(
        await fs.readFile(path.join(dist, "csp.json"), "utf8"),
      );
      assert.match(csp.guideUrl, /^\.\/GUIDE\.[a-f0-9]{8}\.md$/);
      assert.match(csp.driveHelperCsp, /accounts\.google\.com/);
      assert.doesNotMatch(csp.driveHelperCsp, /apis\.google\.com/);
      assert.match(csp.urlFetchHelperCsp, /connect-src[^;]*https:/);
      assert.match(csp.mermaidSandboxCsp, /sandbox allow-scripts/);
      assert.match(csp.mermaidSandboxCsp, /script-src blob:/);
      assert.doesNotMatch(JSON.stringify(csp), /github\.corp/);

      const files = await fs.readdir(dist);
      assert.ok(files.some((f) => /^app\.[a-f0-9]{8}\.js$/.test(f)));
      assert.ok(files.some((f) => /^drive-helper\.[a-f0-9]{8}\.js$/.test(f)));
      assert.ok(
        files.some((f) => /^url-fetch-helper\.[a-f0-9]{8}\.js$/.test(f)),
      );
      assert.ok(files.includes("drive-helper"));
      assert.ok(files.includes("url-fetch-helper"));
      const helperFiles = await fs.readdir(path.join(dist, "drive-helper"));
      assert.ok(helperFiles.includes("index.html"));
      assert.ok(helperFiles.includes(".htaccess"));
      const urlFetchFiles = await fs.readdir(
        path.join(dist, "url-fetch-helper"),
      );
      assert.ok(urlFetchFiles.includes("index.html"));
      assert.ok(urlFetchFiles.includes(".htaccess"));
      assert.ok(!files.includes("google-drive-config.example.json"));
      assert.ok(files.some((f) => /^print\.[a-f0-9]{8}\.css$/.test(f)));
      assert.ok(files.some((f) => /^icon-192\.[a-f0-9]{8}\.png$/.test(f)));
      assert.ok(files.some((f) => /^GUIDE\.[a-f0-9]{8}\.md$/.test(f)));
      assert.ok(files.includes("sw.js"));
      assert.ok(files.includes("robots.txt"));
      assert.ok(files.includes("sitemap.xml"));
      assert.ok(files.includes("llms.txt"));
      assert.ok(files.includes("GUIDE.md"));
      assert.ok(files.includes("guide.html"));
      assert.ok(!files.some((f) => /^sw\.[a-f0-9]{8}\.js$/.test(f)));
      assert.match(html, /window\.__MD_SW__="\.\/sw\.js"/);
      assert.doesNotMatch(html, /__SW_URL__/);

      const robots = await fs.readFile(path.join(dist, "robots.txt"), "utf8");
      assert.match(
        robots,
        /Sitemap:\s*https:\/\/markdown\.ericperret\.org\/sitemap\.xml/,
      );
      const sitemap = await fs.readFile(path.join(dist, "sitemap.xml"), "utf8");
      assert.match(
        sitemap,
        /https:\/\/markdown\.ericperret\.org\/privacy\.html/,
      );
      assert.match(sitemap, /https:\/\/markdown\.ericperret\.org\/guide\.html/);
      const llms = await fs.readFile(path.join(dist, "llms.txt"), "utf8");
      assert.match(llms, /GUIDE\.md/);
      const guideHtml = await fs.readFile(
        path.join(dist, "guide.html"),
        "utf8",
      );
      assert.match(guideHtml, /privacy\.[a-f0-9]{8}\.css/);

      const appFile = files.find((f) => /^app\.[a-f0-9]{8}\.js$/.test(f));
      const original = await fs.readFile(path.join(dist, appFile));
      const appJs = original.toString("utf8");
      // state-bag mangling must not rewrite ServiceWorker.state (update toast).
      assert.match(appJs, /\.state==="installed"/);
      assert.doesNotMatch(appJs, /\.s==="installed"/);
      // Print iframe sandbox (src/lib → src/app) may live in a lazy chunk.
      const jsBundle = (
        await Promise.all(
          files
            .filter((f) => /\.js$/.test(f) && !f.endsWith(".gz"))
            .map((f) => fs.readFile(path.join(dist, f), "utf8")),
        )
      ).join("\n");
      assert.match(jsBundle, /allow-same-origin allow-modals/);
      assert.doesNotMatch(
        jsBundle,
        /allow-same-origin allow-popups allow-modals/,
      );
      const gzBytes = await fs.readFile(path.join(dist, `${appFile}.gz`));
      const brBytes = await fs.readFile(path.join(dist, `${appFile}.br`));
      const gz = gunzipSync(gzBytes);
      const br = brotliDecompressSync(brBytes);
      assert.deepEqual(gz, original);
      assert.deepEqual(br, original);
      assert.ok(
        original.byteLength <= APP_ENTRY_MAX_RAW_BYTES,
        `${appFile} raw ${original.byteLength} exceeds ${APP_ENTRY_MAX_RAW_BYTES} byte budget`,
      );
      assert.ok(
        brBytes.byteLength <= APP_ENTRY_MAX_BROTLI_BYTES,
        `${appFile} brotli ${brBytes.byteLength} exceeds ${APP_ENTRY_MAX_BROTLI_BYTES} byte budget`,
      );

      // Source icons must be untouched by the build
      const icon = await fs.readFile(
        path.join(root, "src/assets/icon-192.png"),
      );
      assert.ok(icon.byteLength > 0);
    } finally {
      // leave dist as built (useful); backup kept in tmp for debugging
    }
  });
});
