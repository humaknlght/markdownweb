#!/usr/bin/env node
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
/**
 * Local static server that mirrors public/.htaccess security headers
 * and serves precompressed .br / .gz assets when available.
 *
 * Uses HTTP/2 over TLS when Node's http2 module and a local TLS cert are
 * available (browsers require TLS for HTTP/2). Prefers a mkcert-issued,
 * locally-trusted certificate so service workers and the HTTP cache work;
 * falls back to a self-signed OpenSSL cert, then to plain HTTP/1.1.
 * HTTP/1.1 clients are still accepted on the TLS server via allowHTTP1.
 *
 * Usage:
 *   node scripts/serve.mjs [rootDir] [port]
 *   npm run preview   → dist on 3456
 *   npm run dev       → src on 3456
 */
import http from "node:http";
import http2 from "node:http2";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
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
import { injectDevLocalModulepreloads } from "./dev-module-graph.mjs";
import {
  MERMAID_SANDBOX_DIR,
  renderMermaidSandboxHtml,
} from "./mermaid-sandbox.mjs";
import { buildDevServiceWorker } from "./pwa.mjs";
import {
  headersFor as buildHeaders,
  CORP,
  isNotModified,
  safeResolve as resolveSafePath,
  resolveWithCompression,
  strongEtag,
  toHttpDate,
} from "./serve-utils.mjs";
import {
  buildSkillZip,
  resolveSkillSourceFile,
  SKILL_ZIP_PUBLIC_PATH,
  SKILL_ZIP_SHA256_PUBLIC_PATH,
  skillZipSha256,
} from "./skill-pack.mjs";
import { guideSourcePath } from "./sync-guide.mjs";
import { PHONON_PACKAGE_DIR, PHONON_VENDOR_REL } from "./vendor-phonon.mjs";

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(process.cwd(), process.argv[2] || "dist");
const port = Number(process.argv[3] || process.env.PORT || 3456);
const repoRoot = path.resolve(__dirname, "..");
const srcIndexPath = path.join(repoRoot, "src", "index.html");
const srcSwPath = path.join(repoRoot, "src", "sw.js");

const MERMAID_SANDBOX_URL_PLACEHOLDER = "__MERMAID_SANDBOX_URL__";

/**
 * In-memory dev build of the sandbox document. The URL includes the content
 * hash, so the iframe can cache it as immutable and reload it while offline.
 * @type {{ hash: string, html: string, name: string, url: string } | null}
 */
let devSandboxBuild = null;

async function devMermaidSandboxBuild() {
  const html = await renderMermaidSandboxHtml(path.dirname(srcIndexPath));
  const hash = createHash("sha256").update(html).digest("hex").slice(0, 8);
  if (devSandboxBuild?.hash === hash) return devSandboxBuild;
  const name = `index.${hash}.html`;
  devSandboxBuild = {
    hash,
    html,
    name,
    url: `./${MERMAID_SANDBOX_DIR}/${name}`,
  };
  return devSandboxBuild;
}

/** Transformed index.html for src/ (CDN SRI injected). Dist is pre-baked.
 *  Re-read on each request so src/ edits show up without restarting the server. */
async function loadSrcIndexHtmlWithSri() {
  const [html, integrity, sandbox] = await Promise.all([
    fs.readFile(srcIndexPath, "utf8"),
    loadCdnIntegrity(),
    devMermaidSandboxBuild(),
  ]);
  if (!html.includes(MERMAID_SANDBOX_URL_PLACEHOLDER)) {
    throw new Error(
      `src/index.html missing ${MERMAID_SANDBOX_URL_PLACEHOLDER} placeholder`,
    );
  }
  const withSandbox = html.replaceAll(
    MERMAID_SANDBOX_URL_PLACEHOLDER,
    sandbox.url,
  );
  const withSri = applyCdnIntegrity(withSandbox, integrity);
  return injectDevLocalModulepreloads(withSri, path.join(repoRoot, "src"));
}

async function resolveCspConfig() {
  try {
    const raw = await fs.readFile(path.join(rootDir, "csp.json"), "utf8");
    const parsed = JSON.parse(raw);
    if (parsed.scriptSrc) {
      return {
        scriptSrc: parsed.scriptSrc,
        guideUrl:
          typeof parsed.guideUrl === "string" ? parsed.guideUrl : "./GUIDE.md",
        phononUrl:
          typeof parsed.phononUrl === "string"
            ? parsed.phononUrl
            : "./app/speech/phonon.js",
        mermaidUrl:
          typeof parsed.mermaidUrl === "string"
            ? parsed.mermaidUrl
            : "./app/mermaid/host.js",
        filesUrl:
          typeof parsed.filesUrl === "string"
            ? parsed.filesUrl
            : "./app/files/host.js",
        driveHelperCsp:
          typeof parsed.driveHelperCsp === "string"
            ? parsed.driveHelperCsp
            : buildDriveHelperContentSecurityPolicy(
                buildDriveHelperScriptSrc([]),
              ),
        urlFetchHelperCsp:
          typeof parsed.urlFetchHelperCsp === "string"
            ? parsed.urlFetchHelperCsp
            : buildUrlFetchHelperContentSecurityPolicy(
                buildUrlFetchHelperScriptSrc([]),
              ),
      };
    }
  } catch {
    /* fall through — compute from index.html (dev / src) */
  }

  const htmlPath = path.join(rootDir, "index.html");
  const html =
    path.resolve(htmlPath) === path.resolve(srcIndexPath)
      ? await loadSrcIndexHtmlWithSri()
      : await fs.readFile(htmlPath, "utf8");
  const hashes = inlineScriptHashes(html);
  if (!hashes.length) {
    throw new Error(`No inline scripts found in ${htmlPath}`);
  }
  return {
    scriptSrc: buildScriptSrc(hashes),
    guideUrl: "./GUIDE.md",
    phononUrl: "./app/speech/phonon.js",
    mermaidUrl: "./app/mermaid/host.js",
    filesUrl: "./app/files/host.js",
    driveHelperCsp: buildDriveHelperContentSecurityPolicy(
      buildDriveHelperScriptSrc([]),
    ),
    urlFetchHelperCsp: buildUrlFetchHelperContentSecurityPolicy(
      buildUrlFetchHelperScriptSrc([]),
    ),
  };
}

const {
  scriptSrc,
  guideUrl,
  phononUrl,
  mermaidUrl,
  filesUrl,
  driveHelperCsp,
  urlFetchHelperCsp,
} = await resolveCspConfig();
const contentSecurityPolicy = buildContentSecurityPolicy(scriptSrc);

// Main app only: speech autoplay, present fullscreen, WebAuthn PRF vault,
// Chrome Writing Assistance / Prompt API. Everything else explicitly denied.
const MAIN_PERMISSIONS_POLICY =
  "accelerometer=(), ambient-light-sensor=(), autoplay=(self), camera=(), display-capture=(), encrypted-media=(), execution-while-not-rendered=(), execution-while-out-of-viewport=(), fullscreen=(self), gamepad=(), geolocation=(), gyroscope=(), hid=(), identity-credentials-get=(), idle-detection=(), local-fonts=(), magnetometer=(), microphone=(), midi=(), otp-credentials=(), payment=(), picture-in-picture=(), publickey-credentials-create=(self), publickey-credentials-get=(self), screen-wake-lock=(), serial=(), speaker-selection=(), storage-access=(), usb=(), web-share=(), window-management=(), xr-spatial-tracking=(), interest-cohort=(), writer=(self), rewriter=(self), proofreader=(self), language-model=(self)";

// Helpers (drive OAuth popup, url-fetch iframe, mermaid sandbox) use none of the
// powerful APIs above — deny the same feature set entirely.
const HELPER_PERMISSIONS_POLICY =
  "accelerometer=(), ambient-light-sensor=(), autoplay=(), camera=(), display-capture=(), encrypted-media=(), execution-while-not-rendered=(), execution-while-out-of-viewport=(), fullscreen=(), gamepad=(), geolocation=(), gyroscope=(), hid=(), identity-credentials-get=(), idle-detection=(), local-fonts=(), magnetometer=(), microphone=(), midi=(), otp-credentials=(), payment=(), picture-in-picture=(), publickey-credentials-create=(), publickey-credentials-get=(), screen-wake-lock=(), serial=(), speaker-selection=(), storage-access=(), usb=(), web-share=(), window-management=(), xr-spatial-tracking=(), interest-cohort=(), writer=(), rewriter=(), proofreader=(), language-model=()";

const HTML_HEADERS = {
  "Cache-Control": "no-cache",
  "Permissions-Policy": MAIN_PERMISSIONS_POLICY,
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains; preload",
  "Content-Security-Policy": contentSecurityPolicy,
  Link: `<https://cdn.jsdelivr.net>;rel=preconnect;crossorigin,<${guideUrl}>;rel=prefetch,<${phononUrl}>;rel=preload;as=script;crossorigin,<${mermaidUrl}>;rel=preload;as=script;crossorigin,<${filesUrl}>;rel=preload;as=script;crossorigin`,
  "X-Frame-Options": "DENY",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};

/** Drive helper popup: OAuth only — no WebAuthn/AI/fullscreen/speech. */
const DRIVE_HELPER_HTML_HEADERS = {
  "Cache-Control": "no-store",
  "Permissions-Policy": HELPER_PERMISSIONS_POLICY,
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains; preload",
  "Content-Security-Policy": driveHelperCsp,
  "X-Frame-Options": "DENY",
  // Explicit unsafe-none so a stale SW / proxy cannot leave require-corp in place.
  "Cross-Origin-Embedder-Policy": "unsafe-none",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};

/** URL fetch helper iframe: browser fetch only. */
const URL_FETCH_HELPER_HTML_HEADERS = {
  "Cache-Control": "no-store",
  "Permissions-Policy": HELPER_PERMISSIONS_POLICY,
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains; preload",
  "Content-Security-Policy": urlFetchHelperCsp,
  "X-Frame-Options": "SAMEORIGIN",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};

/** Mermaid sandbox iframe: opaque-origin diagram render only. */
const MERMAID_SANDBOX_HTML_HEADERS = {
  "Cache-Control": "no-cache",
  "Permissions-Policy": HELPER_PERMISSIONS_POLICY,
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains; preload",
  "X-Frame-Options": "SAMEORIGIN",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

/**
 * Sandbox HTML as served: src/ is transformed per request (inline runtime);
 * dist/ is pre-baked by the build. Always reads a fixed path under rootDir —
 * never a request-derived path (CodeQL js/path-injection).
 */
async function loadMermaidSandboxHtml() {
  const srcRoot = path.join(repoRoot, "src");
  if (path.resolve(rootDir) === path.resolve(srcRoot)) {
    return renderMermaidSandboxHtml(srcRoot, await loadCdnIntegrity());
  }
  const sandboxHtmlPath = path.resolve(
    rootDir,
    MERMAID_SANDBOX_DIR,
    "index.html",
  );
  // Inline containment check at the fs sink (CodeQL js/path-injection).
  const rel = path.relative(rootDir, sandboxHtmlPath);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error("mermaid-sandbox path escaped root");
  }
  return fs.readFile(sandboxHtmlPath, "utf8");
}

/**
 * Production sandbox document. `base` is `index.<hash>.html` from a fixed
 * directory — never a request path joined as-is.
 * @param {string} base
 */
async function readHashedMermaidSandboxHtml(base) {
  if (!/^index\.[a-f0-9]{8}\.html$/i.test(base)) {
    throw new Error("refusing non-hashed mermaid sandbox name");
  }
  const sandboxHtmlPath = path.resolve(rootDir, MERMAID_SANDBOX_DIR, base);
  const rel = path.relative(rootDir, sandboxHtmlPath);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error("mermaid-sandbox path escaped root");
  }
  return fs.readFile(sandboxHtmlPath, "utf8");
}

/**
 * @param {string} logicalPath
 * @param {string} dirName
 */
function isHelperHtml(logicalPath, dirName) {
  const parts = logicalPath.split(path.sep);
  const i = parts.lastIndexOf(dirName);
  if (i < 0 || i >= parts.length - 1) return false;
  const file = parts[parts.length - 1];
  return file === "index.html" || file.endsWith(".html");
}

function headersFor(logicalPath, encoding) {
  if (isHelperHtml(logicalPath, "drive-helper")) {
    return buildHeaders(logicalPath, encoding, {
      htmlHeaders: DRIVE_HELPER_HTML_HEADERS,
    });
  }
  if (isHelperHtml(logicalPath, "url-fetch-helper")) {
    return buildHeaders(logicalPath, encoding, {
      htmlHeaders: URL_FETCH_HELPER_HTML_HEADERS,
    });
  }
  return buildHeaders(logicalPath, encoding, { htmlHeaders: HTML_HEADERS });
}

function safeResolve(urlPath) {
  return resolveSafePath(urlPath, rootDir);
}

async function exists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/** Like exists, but only for paths inside rootDir (CodeQL js/path-injection). */
async function existsInRoot(filePath) {
  const resolved = path.resolve(filePath);
  const rel = path.relative(rootDir, resolved);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return false;
  return exists(resolved);
}

/**
 * Serve the Agent Skill from the repo when the current root (usually src/)
 * does not contain a built copy.
 * @param {string} logicalPath
 * @param {import("node:http").ServerResponse} res
 */
async function tryServeSkill(logicalPath, res) {
  const rel = path.relative(rootDir, logicalPath).split(path.sep).join("/");
  if (rel === SKILL_ZIP_PUBLIC_PATH) {
    const data = await buildSkillZip();
    const headers = headersFor(logicalPath, null);
    headers["Content-Disposition"] =
      'attachment; filename="review-markdown.zip"';
    headers["Cache-Control"] = "no-cache";
    res.writeHead(200, headers);
    res.end(data);
    return true;
  }
  if (rel === SKILL_ZIP_SHA256_PUBLIC_PATH) {
    const data = `${skillZipSha256(await buildSkillZip())}\n`;
    const headers = headersFor(logicalPath, null);
    headers["Content-Type"] = "text/plain; charset=utf-8";
    headers["Cache-Control"] = "no-cache";
    res.writeHead(200, headers);
    res.end(data);
    return true;
  }
  const source = await resolveSkillSourceFile(`/${rel}`);
  if (!source) return false;
  const data = await fs.readFile(source);
  const headers = headersFor(logicalPath, null);
  headers["Cache-Control"] = "no-cache";
  res.writeHead(200, headers);
  res.end(data);
  return true;
}

const PUBLIC_DEV_FILES = new Set(["robots.txt", "sitemap.xml", "llms.txt"]);

/** Serve public/ discovery files when `npm run dev` is rooted at src/. */
async function tryServePublic(logicalPath, res) {
  if (path.resolve(rootDir) !== path.resolve(repoRoot, "src")) return false;
  const base = path.basename(logicalPath);
  if (!PUBLIC_DEV_FILES.has(base)) return false;
  if (path.dirname(logicalPath) !== path.resolve(rootDir)) return false;
  const publicPath = path.join(repoRoot, "public", base);
  if (!(await exists(publicPath))) return false;
  const data = await fs.readFile(publicPath);
  res.writeHead(200, headersFor(logicalPath, null));
  res.end(data);
  return true;
}

/** Serve repo-root GUIDE.md when the request mapped to GUIDE.md under rootDir. */
async function tryServeGuide(logicalPath, res) {
  if (path.basename(logicalPath) !== "GUIDE.md") return false;
  const guidePath = guideSourcePath();
  if (!(await exists(guidePath))) return false;
  const data = await fs.readFile(guidePath);
  res.writeHead(200, headersFor(logicalPath, null));
  res.end(data);
  return true;
}

/**
 * Prefer a mkcert-issued cert (locally trusted → SW + HTTP cache work).
 * Fall back to an OpenSSL self-signed cert when mkcert is unavailable
 * (missing, wrong CPU arch without Rosetta, or generation failure).
 */
async function ensureLocalTls() {
  const dir = path.join(os.tmpdir(), "markdown-editor-certs");
  await fs.mkdir(dir, { recursive: true });

  const mkcertKey = path.join(dir, "localhost-key.pem");
  const mkcertCert = path.join(dir, "localhost.pem");
  const mkcertMarker = path.join(dir, "issuer.txt");

  const mkcertBin = await resolveMkcert();
  if (mkcertBin) {
    try {
      const issuer = await readTextIfExists(mkcertMarker);
      const needMkcert =
        issuer !== "mkcert" ||
        !(await exists(mkcertKey)) ||
        !(await exists(mkcertCert));

      // Idempotent when the local CA is already trusted. Needs an interactive
      // sudo prompt the first time; non-interactive runs leave the CA untrusted.
      let caTrusted = false;
      try {
        await execFileAsync(mkcertBin, ["-install"]);
        caTrusted = true;
      } catch (err) {
        console.warn(
          `mkcert -install failed (${err.message || err}); run \`mkcert -install\` in a terminal (password required) for a browser-trusted cert`,
        );
      }

      if (needMkcert) {
        await execFileAsync(mkcertBin, [
          "-key-file",
          mkcertKey,
          "-cert-file",
          mkcertCert,
          "localhost",
          "127.0.0.1",
          "::1",
        ]);
        await fs.writeFile(mkcertMarker, "mkcert\n");
      }

      return {
        key: await fs.readFile(mkcertKey),
        cert: await fs.readFile(mkcertCert),
        trusted: caTrusted,
      };
    } catch (err) {
      console.warn(
        `mkcert cert generation failed (${err.message || err}); falling back to OpenSSL self-signed cert`,
      );
    }
  }

  // Legacy OpenSSL fallback (browsers will warn; SW registration / HTTP cache suffer).
  const keyPath = path.join(dir, "key.pem");
  const certPath = path.join(dir, "cert.pem");
  if (!(await exists(keyPath)) || !(await exists(certPath))) {
    await execFileAsync("openssl", [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "3650",
      "-nodes",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1,DNS:localhost",
    ]);
    await fs.writeFile(mkcertMarker, "openssl\n");
  }

  return {
    key: await fs.readFile(keyPath),
    cert: await fs.readFile(certPath),
    trusted: false,
  };
}

/**
 * Return a runnable mkcert binary, or null.
 * `which` alone is not enough: an Intel Homebrew leftover on Apple Silicon
 * without Rosetta fails at spawn with errno -86 (Bad CPU type). Prefer the
 * first PATH entry that actually executes.
 */
async function resolveMkcert() {
  let candidates = [];
  try {
    const { stdout } = await execFileAsync("which", ["-a", "mkcert"]);
    candidates = stdout
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return null;
  }

  const spawnFailures = [];
  for (const bin of candidates) {
    try {
      await execFileAsync(bin, ["-version"]);
      return bin;
    } catch (err) {
      // Non-zero exit still means the binary executed; only spawn failures
      // (wrong arch, missing interpreter, etc.) mean this candidate is unusable.
      if (typeof err.code === "number") return bin;
      spawnFailures.push(`${bin} (${err.message || err})`);
    }
  }

  if (spawnFailures.length) {
    console.warn(
      `mkcert found but cannot run: ${spawnFailures.join("; ")}; using OpenSSL fallback`,
    );
  }
  return null;
}

async function readTextIfExists(filePath) {
  try {
    return (await fs.readFile(filePath, "utf8")).trim();
  } catch {
    return null;
  }
}

/**
 * src/ has no index.<hash>.html on disk. Serve the in-memory build so the
 * iframe URL from index.html is a real 200, not a 404 the service worker
 * cannot turn into a document.
 * @param {string} logicalPath
 * @param {import("node:http").ServerResponse} res
 */
/**
 * Serve phonon-tts from node_modules when the tree is missing under rootDir
 * (src/dev has no vendor copy; dist/ gets one at build time).
 * @param {string} logicalPath
 * @param {import("node:http").IncomingMessage} req
 * @param {import("node:http").ServerResponse} res
 */
async function tryServePhononVendor(logicalPath, req, res) {
  const rel = path.relative(rootDir, logicalPath).split(path.sep).join("/");
  if (!rel.startsWith(`${PHONON_VENDOR_REL}/`) && rel !== PHONON_VENDOR_REL) {
    return false;
  }
  const sub =
    rel === PHONON_VENDOR_REL ? "" : rel.slice(PHONON_VENDOR_REL.length + 1);
  const filePath = path.resolve(PHONON_PACKAGE_DIR, sub);
  const pkgRel = path.relative(PHONON_PACKAGE_DIR, filePath);
  if (pkgRel.startsWith("..") || path.isAbsolute(pkgRel)) {
    res.writeHead(403, { "Cross-Origin-Resource-Policy": CORP });
    res.end("Forbidden");
    return true;
  }
  let data;
  let st;
  try {
    st = await fs.stat(filePath);
    if (st.isDirectory()) {
      res.writeHead(404, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cross-Origin-Resource-Policy": CORP,
      });
      res.end("Not Found");
      return true;
    }
    data = await fs.readFile(filePath);
  } catch {
    res.writeHead(404, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cross-Origin-Resource-Policy": CORP,
    });
    res.end("Not Found");
    return true;
  }
  const headers = headersFor(filePath, null);
  // First Phonon use populates the SW cache; pin long-lived responses.
  headers["Cache-Control"] = "public, max-age=31536000, immutable";
  const etag = strongEtag(data, null);
  headers.ETag = etag;
  headers["Last-Modified"] = toHttpDate(st.mtimeMs);
  if (isNotModified(req.headers, { etag, lastModifiedMs: st.mtimeMs })) {
    res.writeHead(304, headers);
    res.end();
    return true;
  }
  res.writeHead(200, headers);
  res.end(data);
  return true;
}

async function tryServeDevHashedMermaidSandbox(logicalPath, res) {
  const servingSrc =
    path.resolve(rootDir) === path.resolve(path.dirname(srcIndexPath));
  if (!servingSrc) return false;
  if (!isHelperHtml(logicalPath, MERMAID_SANDBOX_DIR)) return false;
  const base = path.basename(logicalPath);
  if (!/^index\.[a-f0-9]{8}\.html$/i.test(base)) return false;
  const build = await devMermaidSandboxBuild();
  if (base.toLowerCase() !== build.name) {
    res.writeHead(404, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cross-Origin-Resource-Policy": CORP,
    });
    res.end("Not Found");
    return true;
  }
  const headers = buildHeaders(logicalPath, null, {
    htmlHeaders: {
      ...MERMAID_SANDBOX_HTML_HEADERS,
      "Cache-Control": "public, max-age=31536000, immutable",
      "Content-Security-Policy": buildMermaidSandboxContentSecurityPolicy(
        inlineScriptHashes(build.html),
      ),
    },
  });
  res.writeHead(200, headers);
  res.end(build.html);
  return true;
}

async function handleRequest(req, res) {
  try {
    let logicalPath = safeResolve(req.url || "/");
    if (!logicalPath) {
      res.writeHead(403, { "Cross-Origin-Resource-Policy": CORP });
      res.end("Forbidden");
      return;
    }

    // Dev (src/): synthesize sw.js so production builds never dirty a tracked file.
    if (path.resolve(logicalPath) === path.resolve(srcSwPath)) {
      const sandbox = await devMermaidSandboxBuild();
      const data = Buffer.from(buildDevServiceWorker([sandbox.url]), "utf8");
      const headers = headersFor(logicalPath, null);
      const etag = strongEtag(data, null);
      headers.ETag = etag;
      if (isNotModified(req.headers, { etag, lastModifiedMs: Number.NaN })) {
        res.writeHead(304, headers);
        res.end();
        return;
      }
      res.writeHead(200, headers);
      res.end(data);
      return;
    }

    // Inline containment check at each fs sink (CodeQL js/path-injection).
    {
      const rel = path.relative(rootDir, logicalPath);
      if (rel.startsWith("..") || path.isAbsolute(rel)) {
        res.writeHead(403, { "Cross-Origin-Resource-Policy": CORP });
        res.end("Forbidden");
        return;
      }
    }

    try {
      const st = await fs.stat(logicalPath);
      if (st.isDirectory()) {
        logicalPath = path.join(logicalPath, "index.html");
      }
    } catch (err) {
      if (err.code === "ENOENT" || err.code === "ENOTDIR") {
        // When serving src/, GUIDE.md and the Agent Skill live at the repo root.
        if (await tryServeGuide(logicalPath, res)) return;
        if (await tryServePublic(logicalPath, res)) return;
        if (await tryServeSkill(logicalPath, res)) return;
        // Phonon runtime (same-origin under COEP) from node_modules in src/dev.
        if (await tryServePhononVendor(logicalPath, req, res)) return;
        // Dev sandbox HTML is generated in memory at index.<hash>.html.
        if (await tryServeDevHashedMermaidSandbox(logicalPath, res)) return;
        res.writeHead(404, {
          "Content-Type": "text/plain; charset=utf-8",
          "Cross-Origin-Resource-Policy": CORP,
        });
        res.end("Not Found");
        return;
      }
      throw err;
    }

    if (isHelperHtml(logicalPath, MERMAID_SANDBOX_DIR)) {
      // Dev shell is index.html. Production is index.<content-hash>.html.
      const base = path.basename(logicalPath);
      const hashed = /^index\.[a-f0-9]{8}\.html$/i.test(base);
      if (base !== "index.html" && !hashed) {
        res.writeHead(404, {
          "Content-Type": "text/plain; charset=utf-8",
          "Cross-Origin-Resource-Policy": CORP,
        });
        res.end("Not Found");
        return;
      }
      const servingSrc =
        path.resolve(rootDir) === path.resolve(path.dirname(srcIndexPath));
      let html;
      try {
        if (hashed && servingSrc) {
          const build = await devMermaidSandboxBuild();
          if (base.toLowerCase() !== build.name) {
            res.writeHead(404, {
              "Content-Type": "text/plain; charset=utf-8",
              "Cross-Origin-Resource-Policy": CORP,
            });
            res.end("Not Found");
            return;
          }
          html = build.html;
        } else {
          html = hashed
            ? await readHashedMermaidSandboxHtml(base)
            : await loadMermaidSandboxHtml();
        }
      } catch (err) {
        if (err?.code !== "ENOENT") throw err;
        res.writeHead(404, {
          "Content-Type": "text/plain; charset=utf-8",
          "Cross-Origin-Resource-Policy": CORP,
        });
        res.end("Not Found");
        return;
      }
      const headers = buildHeaders(logicalPath, null, {
        htmlHeaders: {
          ...MERMAID_SANDBOX_HTML_HEADERS,
          "Cache-Control": hashed
            ? "public, max-age=31536000, immutable"
            : "no-cache",
          "Content-Security-Policy": buildMermaidSandboxContentSecurityPolicy(
            inlineScriptHashes(html),
          ),
        },
      });
      res.writeHead(200, headers);
      res.end(html);
      return;
    }

    // Dev (src/): inject full CDN import-map integrity before serving.
    if (path.resolve(logicalPath) === path.resolve(srcIndexPath)) {
      const html = await loadSrcIndexHtmlWithSri();
      res.writeHead(200, headersFor(logicalPath, null));
      res.end(html);
      return;
    }

    const chosen = await resolveWithCompression(
      logicalPath,
      req.headers["accept-encoding"],
      existsInRoot,
    );
    const readPath = path.resolve(chosen.path);
    // Re-check after compression suffix (.br / .gz) and directory → index.html.
    {
      const rel = path.relative(rootDir, readPath);
      if (rel.startsWith("..") || path.isAbsolute(rel)) {
        res.writeHead(403, { "Cross-Origin-Resource-Policy": CORP });
        res.end("Forbidden");
        return;
      }
    }
    const data = await fs.readFile(readPath);
    const headers = headersFor(logicalPath, chosen.encoding);

    // Stable sw.js: no-cache revalidation with ETag + Last-Modified (304).
    if (path.basename(logicalPath) === "sw.js") {
      const st = await fs.stat(readPath);
      const etag = strongEtag(data, chosen.encoding);
      const lastModifiedMs = st.mtimeMs;
      headers.ETag = etag;
      headers["Last-Modified"] = toHttpDate(lastModifiedMs);
      if (isNotModified(req.headers, { etag, lastModifiedMs })) {
        res.writeHead(304, headers);
        res.end();
        return;
      }
    }

    res.writeHead(200, headers);
    res.end(data);
  } catch (err) {
    console.error(err);
    res.writeHead(500, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cross-Origin-Resource-Policy": CORP,
    });
    res.end("Internal Server Error");
  }
}

async function createServer() {
  if (typeof http2.createSecureServer === "function") {
    try {
      const tls = await ensureLocalTls();
      const server = http2.createSecureServer(
        { key: tls.key, cert: tls.cert, allowHTTP1: true },
        handleRequest,
      );
      return {
        server,
        protocol: "https",
        http2: true,
        tlsTrusted: tls.trusted,
      };
    } catch (err) {
      console.warn(
        `HTTP/2 unavailable (${err.message || err}); falling back to HTTP/1.1`,
      );
    }
  }

  return {
    server: http.createServer(handleRequest),
    protocol: "http",
    http2: false,
    tlsTrusted: false,
  };
}

const {
  server,
  protocol,
  http2: usingHttp2,
  tlsTrusted,
} = await createServer();

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(
      `127.0.0.1:${port} is already in use. Stop the other dev or preview server and try again.`,
    );
    process.exit(1);
  }
  console.error(err);
  process.exit(1);
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Serving ${rootDir}`);
  console.log(`  ${protocol}://127.0.0.1:${port}/`);
  if (usingHttp2) {
    if (tlsTrusted) {
      console.log("  HTTP/2 + locally-trusted TLS (mkcert)");
    } else {
      console.log(
        "  HTTP/2 + self-signed TLS (install mkcert for a trusted cert: brew install mkcert && mkcert -install)",
      );
    }
  } else {
    console.log("  HTTP/1.1");
  }
  console.log(`  CSP script-src: ${scriptSrc}`);
});
