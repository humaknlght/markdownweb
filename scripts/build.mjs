import { createHash } from "node:crypto";
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { brotliCompressSync, constants as zlibConstants } from "node:zlib";
import { gzip as zopfliGzip } from "@gfx/zopfli";
import * as esbuild from "esbuild";
import { minify as minifyHtml } from "html-minifier-terser";
import sharp from "sharp";
import { applyCdnIntegrity, loadCdnIntegrity } from "./cdn-integrity.mjs";
import {
  buildContentSecurityPolicy,
  buildDriveHelperContentSecurityPolicy,
  buildDriveHelperScriptSrc,
  buildMermaidSandboxContentSecurityPolicy,
  buildScriptSrc,
  buildUrlFetchHelperContentSecurityPolicy,
  buildUrlFetchHelperScriptSrc,
  inlineScriptHashes,
} from "./csp.mjs";
import { flattenCssFileSync } from "./css-entry.mjs";
import { createStateHooksManglePlugin } from "./mangle-state-hooks.mjs";
import {
  MERMAID_SANDBOX_DIR,
  renderMermaidSandboxHtml,
} from "./mermaid-sandbox.mjs";
import { minifyJsonLdScripts } from "./minify-json-ld.mjs";
import { minifyPreviewFrameDocWrite } from "./minify-preview-frame-html.mjs";
import {
  buildManifest,
  buildServiceWorker,
  CDN_PRECACHE,
  mermaidSandboxCdnGraphUrls,
  precacheVersion,
} from "./pwa.mjs";
import { copySkillPackTo } from "./skill-pack.mjs";
import { copyGuideTo } from "./sync-guide.mjs";
import { copyPhononVendor } from "./vendor-phonon.mjs";

const zopfliGzipAsync = promisify(zopfliGzip);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const srcDir = path.join(root, "src");
const distDir = path.join(root, "dist");

const COMPRESS_EXTENSIONS = new Set([
  ".html",
  ".css",
  ".js",
  ".webmanifest",
  ".md",
]);
const MAIN_CSP_PLACEHOLDER = "__MAIN_CSP__";
const GUIDE_URL_PLACEHOLDER = "__GUIDE_URL__";
const PHONON_URL_PLACEHOLDER = "__PHONON_URL__";
const MERMAID_URL_PLACEHOLDER = "__MERMAID_URL__";
const FILES_URL_PLACEHOLDER = "__FILES_URL__";
const SW_URL_PLACEHOLDER = "__SW_URL__";
const DRIVE_HELPER_CSP_PLACEHOLDER = "__DRIVE_HELPER_CSP__";
const URL_FETCH_HELPER_CSP_PLACEHOLDER = "__URL_FETCH_HELPER_CSP__";
const MERMAID_SANDBOX_CSP_PLACEHOLDER = "__MERMAID_SANDBOX_CSP__";
const MERMAID_SANDBOX_URL_PLACEHOLDER = "__MERMAID_SANDBOX_URL__";

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function contentHash(buffer) {
  return createHash("sha256").update(buffer).digest("hex").slice(0, 8);
}

/**
 * Start the hashed app graph while the HTML body is still parsing.
 * @param {string} html
 * @param {string[]} hrefs
 */
function injectProductionModulePreloads(html, hrefs) {
  if (!Array.isArray(hrefs) || !hrefs.length) {
    throw new Error("production HTML needs app modulepreload hrefs");
  }
  const links = hrefs
    .map((href) => `  <link rel="modulepreload" href="${href}" />`)
    .join("\n");
  if (!html.includes("</head>")) {
    throw new Error("index.html missing </head> for modulepreload injection");
  }
  return html.replace("</head>", `${links}\n</head>`);
}

function hashedName(base, ext, hash) {
  return `${base}.${hash}${ext}`;
}

async function fileSize(filePath) {
  try {
    return (await stat(filePath)).size;
  } catch {
    return 0;
  }
}

async function cleanDist() {
  await rm(distDir, { recursive: true, force: true });
  await mkdir(distDir, { recursive: true });
}

async function optimizeImage() {
  const input = path.join(srcDir, "assets", "fancy.avif");
  const before = await fileSize(input);
  if (!before) {
    throw new Error("Missing background image: src/assets/fancy.avif");
  }

  const buffer = await readFile(input);
  const hash = contentHash(buffer);
  const name = hashedName("fancy", ".avif", hash);
  await writeFile(path.join(distDir, name), buffer);
  return { before, after: buffer.length, name, hash };
}

async function copyDropsAudio() {
  const input = path.join(srcDir, "assets", "drops.mp3");
  const before = await fileSize(input);
  if (!before) {
    throw new Error("Missing droplet sound: src/assets/drops.mp3");
  }
  const buffer = await readFile(input);
  const hash = contentHash(buffer);
  const name = hashedName("drops", ".mp3", hash);
  await writeFile(path.join(distDir, name), buffer);
  return { bytes: buffer.length, name, hash };
}

async function buildOgImage() {
  const input = path.join(srcDir, "assets", "og-image.png");
  const before = await fileSize(input);
  const buffer = await sharp(input)
    .resize({
      width: 1200,
      height: 630,
      fit: "cover",
      position: "centre",
    })
    .png({ compressionLevel: 9 })
    .toBuffer();

  const hash = contentHash(buffer);
  const name = hashedName("og-image", ".png", hash);
  await writeFile(path.join(distDir, name), buffer);
  return { before, after: buffer.length, name, hash };
}

async function buildIcons() {
  const results = [];
  for (const base of ["icon-192", "icon-512"]) {
    const input = path.join(srcDir, "assets", `${base}.png`);
    const before = await fileSize(input);
    if (!before) {
      throw new Error(`Missing PWA icon: src/assets/${base}.png`);
    }
    const buffer = await readFile(input);
    const hash = contentHash(buffer);
    const name = hashedName(base, ".png", hash);
    await writeFile(path.join(distDir, name), buffer);
    results.push({
      name,
      base: `${base}.png`,
      bytes: buffer.length,
      before,
      hash,
    });
  }
  return results;
}

async function minifyCssFile(fileName, { rewriteFancy } = {}) {
  let css = flattenCssFileSync(path.join(srcDir, "styles", fileName));
  if (rewriteFancy) {
    for (const pattern of [
      'url("../assets/fancy.avif")',
      "url('../assets/fancy.avif')",
      "url(../assets/fancy.avif)",
      'url("fancy.avif")',
      "url('fancy.avif')",
      "url(fancy.avif)",
    ]) {
      const quote = pattern.includes('"')
        ? '"'
        : pattern.includes("'")
          ? "'"
          : "";
      const next = quote
        ? `url(${quote}${rewriteFancy}${quote})`
        : `url(${rewriteFancy})`;
      css = css.replaceAll(pattern, next);
    }
  }

  const result = await esbuild.transform(css, {
    loader: "css",
    minify: true,
    target: ["es2020"],
  });

  const buffer = Buffer.from(result.code, "utf8");
  const hash = contentHash(buffer);
  const base = path.basename(fileName, ".css");
  const name = hashedName(base, ".css", hash);
  await writeFile(path.join(distDir, name), buffer);
  return { bytes: buffer.length, name, hash };
}

async function buildCss(fancyFileName) {
  const styles = await minifyCssFile("styles.css", {
    rewriteFancy: fancyFileName,
  });
  const print = await minifyCssFile("print.css");
  const zen = await minifyCssFile("zen.css");
  const privacy = await minifyCssFile("privacy.css");
  return { styles, print, zen, privacy };
}

async function buildJs(guideUrl, dropsUrl, zenCssUrl) {
  const mangleStateHooks = await createStateHooksManglePlugin(
    path.join(srcDir, "app"),
    {
      postprocess: async (file, contents) => {
        if (path.basename(file) !== "preview-frame.js") return contents;
        return minifyPreviewFrameDocWrite(contents);
      },
    },
  );
  const result = await esbuild.build({
    entryPoints: [
      path.join(srcDir, "app", "app.js"),
      path.join(srcDir, "drive", "drive-helper.js"),
      path.join(srcDir, "url-fetch", "url-fetch-helper.js"),
    ],
    bundle: true,
    minify: true,
    format: "esm",
    splitting: true,
    target: ["es2020"],
    write: false,
    outdir: distDir,
    entryNames: "[name]",
    chunkNames: "chunk-[hash]",
    legalComments: "none",
    treeShaking: true,
    metafile: true,
    plugins: [mangleStateHooks],
    external: [
      "marked",
      "dompurify",
      "highlight.js",
      "gemoji",
      "yaml",
      "phonon-tts",
    ],
    define: {
      __GUIDE_URL__: JSON.stringify(guideUrl),
      __DROPS_URL__: JSON.stringify(dropsUrl),
      __ZEN_CSS_URL__: JSON.stringify(zenCssUrl),
    },
  });

  const chunks = [];
  let entry = null;
  let driveHelper = null;
  let urlFetchHelper = null;
  /** @type {Set<string>} */
  const lazyChunkNames = new Set();
  let phononChunk = null;
  let mermaidChunk = null;
  let filesChunk = null;

  for (const [outPath, meta] of Object.entries(
    result.metafile?.outputs || {},
  )) {
    const inputs = Object.keys(meta.inputs || {});
    if (inputs.some((input) => input.includes("theme-zen"))) {
      lazyChunkNames.add(path.basename(outPath));
    }
    if (
      typeof meta.entryPoint === "string" &&
      meta.entryPoint.replaceAll("\\", "/").endsWith("speech/phonon.js")
    ) {
      phononChunk = path.basename(outPath);
    }
    if (
      typeof meta.entryPoint === "string" &&
      meta.entryPoint.replaceAll("\\", "/").endsWith("mermaid/host.js")
    ) {
      mermaidChunk = path.basename(outPath);
    }
    if (
      typeof meta.entryPoint === "string" &&
      meta.entryPoint.replaceAll("\\", "/").endsWith("files/host.js")
    ) {
      filesChunk = path.basename(outPath);
    }
  }
  if (!phononChunk) {
    throw new Error("esbuild produced no Phonon playback chunk");
  }
  if (!mermaidChunk) {
    throw new Error("esbuild produced no Mermaid host chunk");
  }
  if (!filesChunk) {
    throw new Error("esbuild produced no Files host chunk");
  }

  for (const output of result.outputFiles) {
    const buffer = Buffer.from(output.contents);
    const base = path.basename(output.path);
    if (base === "app.js") {
      const hash = contentHash(buffer);
      const name = hashedName("app", ".js", hash);
      await writeFile(path.join(distDir, name), buffer);
      entry = { bytes: buffer.length, name, hash };
    } else if (base === "drive-helper.js") {
      const hash = contentHash(buffer);
      const name = hashedName("drive-helper", ".js", hash);
      await writeFile(path.join(distDir, name), buffer);
      driveHelper = { bytes: buffer.length, name, hash };
    } else if (base === "url-fetch-helper.js") {
      const hash = contentHash(buffer);
      const name = hashedName("url-fetch-helper", ".js", hash);
      await writeFile(path.join(distDir, name), buffer);
      urlFetchHelper = { bytes: buffer.length, name, hash };
    } else {
      const name = base;
      await writeFile(path.join(distDir, name), buffer);
      chunks.push({
        bytes: buffer.length,
        name,
        lazy: lazyChunkNames.has(name),
      });
    }
  }

  if (!entry) {
    throw new Error("esbuild produced no app.js entry");
  }
  if (!driveHelper) {
    throw new Error("esbuild produced no drive-helper.js entry");
  }
  if (!urlFetchHelper) {
    throw new Error("esbuild produced no url-fetch-helper.js entry");
  }

  const bundledInputs = Object.keys(result.metafile?.inputs || {}).length;
  return {
    bytes: entry.bytes,
    name: entry.name,
    hash: entry.hash,
    chunks,
    bundledInputs,
    driveHelper,
    urlFetchHelper,
    phononUrl: `./${phononChunk}`,
    mermaidUrl: `./${mermaidChunk}`,
    filesUrl: `./${filesChunk}`,
    staticModulePreloads: collectStaticAppModulePreloads(
      result.metafile,
      entry.name,
    ),
  };
}

/**
 * Hashed app entry plus chunks reached by static `import` from that entry.
 * Dynamic hosts (Files, Mermaid, Phonon) stay off this list.
 * @param {import("esbuild").Metafile | undefined} metafile
 * @param {string} appName
 * @returns {string[]}
 */
function collectStaticAppModulePreloads(metafile, appName) {
  const outputs = metafile?.outputs || {};
  /** @type {string | null} */
  let entryPath = null;
  for (const [outPath, meta] of Object.entries(outputs)) {
    const entryPoint = meta.entryPoint?.replaceAll("\\", "/") || "";
    if (entryPoint.endsWith("app/app.js")) {
      entryPath = outPath;
      break;
    }
  }
  if (!entryPath) {
    throw new Error("esbuild metafile missing app entry for modulepreload");
  }

  /** @type {Set<string>} */
  const seen = new Set();
  /** @type {string[]} */
  const queue = [entryPath];
  while (queue.length) {
    const current = queue.pop();
    if (!current || seen.has(current)) continue;
    seen.add(current);
    const meta = outputs[current];
    if (!meta) continue;
    for (const imp of meta.imports || []) {
      if (imp.external || imp.kind !== "import-statement") continue;
      queue.push(imp.path);
    }
  }

  const names = [...seen]
    .map((outPath) => path.basename(outPath))
    .filter((name) => name.endsWith(".js") && name !== "app.js")
    .sort((a, b) => a.localeCompare(b));
  return [appName, ...names];
}

async function buildHtml({
  cssName,
  printCssName,
  jsName,
  staticModulePreloads,
  ogImageName,
  icon192Name,
  icon512Name,
  swUrl,
  mermaidSandboxUrl,
}) {
  let html = await readFile(path.join(srcDir, "index.html"), "utf8");
  const cdnIntegrity = await loadCdnIntegrity();
  html = applyCdnIntegrity(html, cdnIntegrity);
  html = html.replace(/href="styles\/styles\.css"/, `href="${cssName}"`);
  html = html.replace(/href="styles\/print\.css"/, `href="${printCssName}"`);
  html = html.replace(/src="app\/app\.js"/, `src="${jsName}"`);
  html = html.replaceAll("assets/og-image.png", ogImageName);
  html = html.replaceAll("og-image.png", ogImageName);
  html = html.replaceAll("assets/icon-192.png", icon192Name);
  html = html.replaceAll("assets/icon-512.png", icon512Name);
  html = html.replaceAll("icon-192.png", icon192Name);
  html = html.replaceAll("icon-512.png", icon512Name);
  if (!html.includes(SW_URL_PLACEHOLDER)) {
    throw new Error(`src/index.html missing ${SW_URL_PLACEHOLDER} placeholder`);
  }
  if (!html.includes(MERMAID_SANDBOX_URL_PLACEHOLDER)) {
    throw new Error(
      `src/index.html missing ${MERMAID_SANDBOX_URL_PLACEHOLDER} placeholder`,
    );
  }
  html = html.replaceAll(SW_URL_PLACEHOLDER, swUrl);
  html = html.replaceAll(MERMAID_SANDBOX_URL_PLACEHOLDER, mermaidSandboxUrl);
  html = injectProductionModulePreloads(html, staticModulePreloads);

  const minified = await minifyHtml(html, {
    collapseBooleanAttributes: true,
    collapseWhitespace: true,
    conservativeCollapse: true,
    decodeEntities: true,
    minifyCSS: true,
    minifyJS: true,
    removeComments: true,
    removeRedundantAttributes: true,
    removeScriptTypeAttributes: false,
    removeStyleLinkTypeAttributes: true,
    useShortDoctype: true,
  });
  const compacted = minifyJsonLdScripts(minified);

  const buffer = Buffer.from(compacted, "utf8");
  await writeFile(path.join(distDir, "index.html"), buffer);

  const hashes = inlineScriptHashes(compacted);
  if (!hashes.length) {
    throw new Error("Expected at least one inline script for CSP hashing");
  }

  return {
    bytes: buffer.length,
    scriptSrc: buildScriptSrc(hashes),
    hashes,
  };
}

/**
 * @param {{ jsName: string }} opts
 */
async function minifyStaticHtml(html) {
  return minifyHtml(html, {
    collapseBooleanAttributes: true,
    collapseWhitespace: true,
    conservativeCollapse: true,
    decodeEntities: true,
    minifyCSS: true,
    minifyJS: true,
    removeComments: true,
    removeRedundantAttributes: true,
    removeScriptTypeAttributes: false,
    removeStyleLinkTypeAttributes: true,
    useShortDoctype: true,
  });
}

async function buildDriveHelperHtml({ jsName }) {
  let html = await readFile(
    path.join(srcDir, "drive-helper", "index.html"),
    "utf8",
  );
  html = html.replace(
    /src="\.\.\/drive\/drive-helper\.js"/,
    `src="../${jsName}"`,
  );

  const minified = await minifyStaticHtml(html);
  const buffer = Buffer.from(minified, "utf8");
  const outDir = path.join(distDir, "drive-helper");
  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(outDir, "index.html"), buffer);

  const hashes = inlineScriptHashes(minified);
  const scriptSrc = buildDriveHelperScriptSrc(hashes);
  const csp = buildDriveHelperContentSecurityPolicy(scriptSrc);
  return { bytes: buffer.length, scriptSrc, csp };
}

async function buildUrlFetchHelperHtml({ jsName }) {
  let html = await readFile(
    path.join(srcDir, "url-fetch-helper", "index.html"),
    "utf8",
  );
  html = html.replace(
    /src="\.\.\/url-fetch\/url-fetch-helper\.js"/,
    `src="../${jsName}"`,
  );

  const minified = await minifyStaticHtml(html);
  const buffer = Buffer.from(minified, "utf8");
  const outDir = path.join(distDir, "url-fetch-helper");
  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(outDir, "index.html"), buffer);

  const hashes = inlineScriptHashes(minified);
  const scriptSrc = buildUrlFetchHelperScriptSrc(hashes);
  const csp = buildUrlFetchHelperContentSecurityPolicy(scriptSrc);
  return { bytes: buffer.length, scriptSrc, csp };
}

async function buildMermaidSandboxHtml() {
  const html = await renderMermaidSandboxHtml(srcDir, await loadCdnIntegrity());
  const minified = await minifyStaticHtml(html);
  const buffer = Buffer.from(minified, "utf8");
  const hash = contentHash(buffer);
  const name = hashedName("index", ".html", hash);
  const outDir = path.join(distDir, MERMAID_SANDBOX_DIR);
  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(outDir, name), buffer);

  const csp = buildMermaidSandboxContentSecurityPolicy(
    inlineScriptHashes(minified),
  );
  return {
    bytes: buffer.length,
    csp,
    hash,
    name,
    url: `./${MERMAID_SANDBOX_DIR}/${name}`,
  };
}

async function buildStaticDocHtml(fileName, privacyCssName) {
  let html = await readFile(path.join(srcDir, fileName), "utf8");
  html = html.replace(
    /href="styles\/privacy\.css"/,
    `href="${privacyCssName}"`,
  );
  const minified = await minifyStaticHtml(html);
  const buffer = Buffer.from(minified, "utf8");
  await writeFile(path.join(distDir, fileName), buffer);
  return { bytes: buffer.length };
}

async function buildPwa({
  cssName,
  printCssName,
  privacyCssName,
  jsName,
  jsChunks,
  driveHelperJsName,
  urlFetchHelperJsName,
  fancyName,
  guideName,
  iconResults,
  mermaidSandboxUrl,
}) {
  const icon192 = iconResults.find((icon) => icon.base === "icon-192.png");
  const icon512 = iconResults.find((icon) => icon.base === "icon-512.png");
  const iconNames = {
    icon192: `./${icon192.name}`,
    icon512: `./${icon512.name}`,
  };
  // Skip Zen WebGL chunk — loaded on unlock (SW still runtime-caches it).
  const chunkUrls = (jsChunks || [])
    .filter((chunk) => !chunk.lazy)
    .map((chunk) => `./${chunk.name}`);
  const localPrecache = [
    "./",
    "./index.html",
    // drive-helper/, url-fetch-helper/: network-only (SW bypass) for helper CSP.
    // The content-hashed sandbox document is immutable; index.html names it.
    mermaidSandboxUrl,
    "./privacy.html",
    "./guide.html",
    `./${cssName}`,
    `./${printCssName}`,
    `./${privacyCssName}`,
    `./${jsName}`,
    `./${driveHelperJsName}`,
    `./${urlFetchHelperJsName}`,
    ...chunkUrls,
    `./${fancyName}`,
    `./${guideName}`,
    "./manifest.webmanifest",
    iconNames.icon192,
    iconNames.icon512,
  ];
  const precacheUrls = [
    ...new Set([
      ...localPrecache,
      ...CDN_PRECACHE,
      ...mermaidSandboxCdnGraphUrls(await loadCdnIntegrity()),
    ]),
  ];
  const version = precacheVersion(precacheUrls);

  const manifest = buildManifest(iconNames);
  await writeFile(path.join(distDir, "manifest.webmanifest"), manifest);
  // Dev uses unhashed icon filenames; do not overwrite src/ with dist hashes.
  await writeFile(path.join(srcDir, "manifest.webmanifest"), buildManifest());

  // Stable ./sw.js URL so registration.update() can see new bytes after deploy.
  // Cache-Control: no-cache + ETag/Last-Modified (304) are set by .htaccess / serve.
  // Dev SW is synthesized by scripts/serve.mjs — never write src/sw.js from build.
  const sw = buildServiceWorker({ precacheUrls, version });
  const swName = "sw.js";
  const swUrl = "./sw.js";
  await writeFile(path.join(distDir, swName), sw);

  return {
    version,
    precacheCount: precacheUrls.length,
    icons: iconResults,
    swName,
    swUrl,
  };
}

async function precompressAssets() {
  const results = [];

  /** @param {string} dir @param {string} prefix */
  async function walk(dir, prefix) {
    const entries = await readdir(dir);
    for (const name of entries) {
      const filePath = path.join(dir, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      const st = await stat(filePath);
      if (st.isDirectory()) {
        // Skip precompressed siblings; .htaccess is not compressed.
        if (name === "node_modules") continue;
        await walk(filePath, rel);
        continue;
      }
      const ext = path.extname(name).toLowerCase();
      if (!COMPRESS_EXTENSIONS.has(ext)) continue;

      const source = await readFile(filePath);

      const gzipped = await zopfliGzipAsync(source, {
        numiterations: 15,
        blocksplitting: true,
      });
      await writeFile(`${filePath}.gz`, gzipped);

      const brotli = brotliCompressSync(source, {
        params: {
          [zlibConstants.BROTLI_PARAM_QUALITY]: 11,
          [zlibConstants.BROTLI_PARAM_SIZE_HINT]: source.length,
        },
      });
      await writeFile(`${filePath}.br`, brotli);

      results.push({
        name: rel,
        raw: source.length,
        gzip: gzipped.length,
        brotli: brotli.length,
      });
    }
  }

  await walk(distDir, "");
  return results;
}

async function writeApacheConfig(
  scriptSrc,
  guideUrl,
  phononUrl,
  mermaidUrl,
  filesUrl,
  driveHelperCsp,
  urlFetchHelperCsp,
  mermaidSandboxCsp,
) {
  let htaccess = await readFile(path.join(root, "public", ".htaccess"), "utf8");
  if (!htaccess.includes(MAIN_CSP_PLACEHOLDER)) {
    throw new Error(
      `public/.htaccess missing ${MAIN_CSP_PLACEHOLDER} placeholder`,
    );
  }
  if (!htaccess.includes(GUIDE_URL_PLACEHOLDER)) {
    throw new Error(
      `public/.htaccess missing ${GUIDE_URL_PLACEHOLDER} placeholder`,
    );
  }
  if (!htaccess.includes(PHONON_URL_PLACEHOLDER)) {
    throw new Error(
      `public/.htaccess missing ${PHONON_URL_PLACEHOLDER} placeholder`,
    );
  }
  if (!htaccess.includes(MERMAID_URL_PLACEHOLDER)) {
    throw new Error(
      `public/.htaccess missing ${MERMAID_URL_PLACEHOLDER} placeholder`,
    );
  }
  if (!htaccess.includes(FILES_URL_PLACEHOLDER)) {
    throw new Error(
      `public/.htaccess missing ${FILES_URL_PLACEHOLDER} placeholder`,
    );
  }
  for (const [label, placeholder] of [
    ["mermaid-sandbox", MERMAID_SANDBOX_CSP_PLACEHOLDER],
    ["url-fetch-helper", URL_FETCH_HELPER_CSP_PLACEHOLDER],
    ["drive-helper", DRIVE_HELPER_CSP_PLACEHOLDER],
  ]) {
    if (!htaccess.includes(placeholder)) {
      throw new Error(
        `public/.htaccess missing ${placeholder} for ${label} (parent FilesMatch must re-apply helper CSP after unset)`,
      );
    }
  }
  const mainCsp = buildContentSecurityPolicy(scriptSrc);
  htaccess = htaccess.replaceAll(MAIN_CSP_PLACEHOLDER, mainCsp);
  htaccess = htaccess.replaceAll(GUIDE_URL_PLACEHOLDER, guideUrl);
  htaccess = htaccess.replaceAll(PHONON_URL_PLACEHOLDER, phononUrl);
  htaccess = htaccess.replaceAll(MERMAID_URL_PLACEHOLDER, mermaidUrl);
  htaccess = htaccess.replaceAll(FILES_URL_PLACEHOLDER, filesUrl);
  // Parent FilesMatch unsets CSP for helpers, then re-applies these (subdirectory
  // Header set loses to that unset — see public/.htaccess).
  htaccess = htaccess.replaceAll(
    MERMAID_SANDBOX_CSP_PLACEHOLDER,
    mermaidSandboxCsp,
  );
  htaccess = htaccess.replaceAll(
    URL_FETCH_HELPER_CSP_PLACEHOLDER,
    urlFetchHelperCsp,
  );
  htaccess = htaccess.replaceAll(DRIVE_HELPER_CSP_PLACEHOLDER, driveHelperCsp);
  await writeFile(path.join(distDir, ".htaccess"), htaccess);

  let helperHt = await readFile(
    path.join(root, "public", "drive-helper", ".htaccess"),
    "utf8",
  );
  if (!helperHt.includes(DRIVE_HELPER_CSP_PLACEHOLDER)) {
    throw new Error(
      `public/drive-helper/.htaccess missing ${DRIVE_HELPER_CSP_PLACEHOLDER} placeholder`,
    );
  }
  helperHt = helperHt.replaceAll(DRIVE_HELPER_CSP_PLACEHOLDER, driveHelperCsp);
  await mkdir(path.join(distDir, "drive-helper"), { recursive: true });
  await writeFile(path.join(distDir, "drive-helper", ".htaccess"), helperHt);

  let urlFetchHt = await readFile(
    path.join(root, "public", "url-fetch-helper", ".htaccess"),
    "utf8",
  );
  if (!urlFetchHt.includes(URL_FETCH_HELPER_CSP_PLACEHOLDER)) {
    throw new Error(
      `public/url-fetch-helper/.htaccess missing ${URL_FETCH_HELPER_CSP_PLACEHOLDER} placeholder`,
    );
  }
  urlFetchHt = urlFetchHt.replaceAll(
    URL_FETCH_HELPER_CSP_PLACEHOLDER,
    urlFetchHelperCsp,
  );
  await mkdir(path.join(distDir, "url-fetch-helper"), { recursive: true });
  await writeFile(
    path.join(distDir, "url-fetch-helper", ".htaccess"),
    urlFetchHt,
  );

  let mermaidSandboxHt = await readFile(
    path.join(root, "public", MERMAID_SANDBOX_DIR, ".htaccess"),
    "utf8",
  );
  if (!mermaidSandboxHt.includes(MERMAID_SANDBOX_CSP_PLACEHOLDER)) {
    throw new Error(
      `public/${MERMAID_SANDBOX_DIR}/.htaccess missing ${MERMAID_SANDBOX_CSP_PLACEHOLDER} placeholder`,
    );
  }
  mermaidSandboxHt = mermaidSandboxHt.replaceAll(
    MERMAID_SANDBOX_CSP_PLACEHOLDER,
    mermaidSandboxCsp,
  );
  await mkdir(path.join(distDir, MERMAID_SANDBOX_DIR), { recursive: true });
  await writeFile(
    path.join(distDir, MERMAID_SANDBOX_DIR, ".htaccess"),
    mermaidSandboxHt,
  );

  await writeFile(
    path.join(distDir, "csp.json"),
    `${JSON.stringify(
      {
        scriptSrc,
        guideUrl,
        phononUrl,
        mermaidUrl,
        filesUrl,
        driveHelperCsp,
        urlFetchHelperCsp,
        mermaidSandboxCsp,
      },
      null,
      2,
    )}\n`,
  );

  await copyFile(
    path.join(root, "public", "robots.txt"),
    path.join(distDir, "robots.txt"),
  );
  await copyFile(
    path.join(root, "public", "sitemap.xml"),
    path.join(distDir, "sitemap.xml"),
  );
  await copyFile(
    path.join(root, "public", "llms.txt"),
    path.join(distDir, "llms.txt"),
  );
  await copyPhononVendor(distDir);
}

async function main() {
  console.log("Building production assets → dist/\n");
  await cleanDist();

  const guide = await copyGuideTo(distDir, { hash: true });
  const skillPack = await copySkillPackTo(distDir);

  const image = await optimizeImage();
  const drops = await copyDropsAudio();
  const ogImage = await buildOgImage();
  const icons = await buildIcons();
  const css = await buildCss(image.name);
  const js = await buildJs(guide.url, `./${drops.name}`, `./${css.zen.name}`);
  const icon192 = icons.find((icon) => icon.base === "icon-192.png");
  const icon512 = icons.find((icon) => icon.base === "icon-512.png");
  const mermaidSandboxHtml = await buildMermaidSandboxHtml();
  const pwa = await buildPwa({
    cssName: css.styles.name,
    printCssName: css.print.name,
    privacyCssName: css.privacy.name,
    jsName: js.name,
    jsChunks: js.chunks,
    driveHelperJsName: js.driveHelper.name,
    urlFetchHelperJsName: js.urlFetchHelper.name,
    fancyName: image.name,
    guideName: guide.name,
    iconResults: icons,
    mermaidSandboxUrl: mermaidSandboxHtml.url,
  });
  const html = await buildHtml({
    cssName: css.styles.name,
    printCssName: css.print.name,
    jsName: js.name,
    staticModulePreloads: js.staticModulePreloads,
    ogImageName: ogImage.name,
    icon192Name: icon192.name,
    icon512Name: icon512.name,
    swUrl: pwa.swUrl,
    mermaidSandboxUrl: mermaidSandboxHtml.url,
  });
  const driveHelperHtml = await buildDriveHelperHtml({
    jsName: js.driveHelper.name,
  });
  const urlFetchHelperHtml = await buildUrlFetchHelperHtml({
    jsName: js.urlFetchHelper.name,
  });
  const privacyHtml = await buildStaticDocHtml(
    "privacy.html",
    css.privacy.name,
  );
  const guideHtml = await buildStaticDocHtml("guide.html", css.privacy.name);
  await writeApacheConfig(
    html.scriptSrc,
    guide.url,
    js.phononUrl,
    js.mermaidUrl,
    js.filesUrl,
    driveHelperHtml.csp,
    urlFetchHelperHtml.csp,
    mermaidSandboxHtml.csp,
  );
  // Optional host credentials — never required; gitignored when present under src/.
  try {
    await copyFile(
      path.join(srcDir, "google-drive-config.json"),
      path.join(distDir, "google-drive-config.json"),
    );
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
  }
  try {
    await copyFile(
      path.join(srcDir, "github-gist-config.json"),
      path.join(distDir, "github-gist-config.json"),
    );
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
  }
  const compressed = await precompressAssets();

  console.log("Assets (content-hashed for cache busting)");
  console.log(`  index.html     ${formatBytes(html.bytes)}`);
  console.log(`  drive-helper/     ${formatBytes(driveHelperHtml.bytes)}`);
  console.log(`  url-fetch-helper/ ${formatBytes(urlFetchHelperHtml.bytes)}`);
  console.log(
    `  ${mermaidSandboxHtml.name.padEnd(22)} ${formatBytes(mermaidSandboxHtml.bytes)}  (mermaid sandbox)`,
  );
  console.log(`  privacy.html  ${formatBytes(privacyHtml.bytes)}`);
  console.log(`  guide.html    ${formatBytes(guideHtml.bytes)}`);
  console.log(
    `  skills/${"review-markdown.zip".padEnd(14)} ${formatBytes(skillPack.bytes)}`,
  );
  console.log(
    `  ${css.styles.name.padEnd(22)} ${formatBytes(css.styles.bytes)}`,
  );
  console.log(`  ${css.print.name.padEnd(22)} ${formatBytes(css.print.bytes)}`);
  console.log(
    `  ${css.privacy.name.padEnd(22)} ${formatBytes(css.privacy.bytes)}`,
  );
  console.log(
    `  ${css.zen.name.padEnd(22)} ${formatBytes(css.zen.bytes)}  (lazy Zen theme)`,
  );
  console.log(
    `  ${js.name.padEnd(22)} ${formatBytes(js.bytes)}  (${js.bundledInputs} modules bundled)`,
  );
  console.log(
    `  ${js.driveHelper.name.padEnd(22)} ${formatBytes(js.driveHelper.bytes)}  (Drive helper)`,
  );
  console.log(
    `  ${js.urlFetchHelper.name.padEnd(22)} ${formatBytes(js.urlFetchHelper.bytes)}  (URL fetch helper)`,
  );
  for (const chunk of js.chunks || []) {
    const tag = chunk.lazy ? "lazy Zen chunk" : "lazy chunk";
    console.log(
      `  ${chunk.name.padEnd(22)} ${formatBytes(chunk.bytes)}  (${tag})`,
    );
  }
  console.log(`  ${guide.name.padEnd(22)} ${formatBytes(guide.bytes)}`);
  console.log(
    `  ${image.name.padEnd(22)} ${formatBytes(image.after)}  (from ${formatBytes(image.before)})`,
  );
  console.log(`  ${drops.name.padEnd(22)} ${formatBytes(drops.bytes)}`);
  console.log(
    `  ${ogImage.name.padEnd(22)} ${formatBytes(ogImage.after)}  (from ${formatBytes(ogImage.before)})`,
  );
  for (const icon of icons) {
    console.log(
      `  ${icon.name.padEnd(22)} ${formatBytes(icon.bytes)}  (from ${formatBytes(icon.before)})`,
    );
  }
  console.log(`  manifest.webmanifest`);
  console.log(
    `  ${pwa.swName.padEnd(22)} cache ${pwa.version} (${pwa.precacheCount} urls)`,
  );
  console.log(`\nCSP script-src: ${html.scriptSrc}`);
  console.log("\nPrecompressed (zopfli gzip + brotli)");
  for (const item of compressed) {
    console.log(
      `  ${item.name.padEnd(22)} raw ${formatBytes(item.raw)} → gzip ${formatBytes(item.gzip)} / br ${formatBytes(item.brotli)}`,
    );
  }
  console.log("  .htaccess              written with script hash");
  console.log(
    "\nDone. Deploy the contents of dist/ to your Apache document root.",
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
