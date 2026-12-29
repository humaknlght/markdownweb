import { defineConfig } from "playwright/test";

// Fixed port so config reloads (workers / retries) keep the same baseURL as webServer.
const PORT = Number(process.env.E2E_PORT || 18765);
// Production bundle (dist/). Separate port so both servers can run together.
const DIST_PORT = Number(process.env.E2E_DIST_PORT || 18766);

/** @returns {number | undefined} */
function e2eWorkers() {
  if (process.env.E2E_WORKERS) return Number(process.env.E2E_WORKERS);
  // ubuntu-latest is typically 4 vCPU; two Chromium workers leave headroom
  // for the Node servers, Apache, and jsDelivr.
  if (process.env.CI) return 2;
  return undefined;
}

export default defineConfig({
  testDir: "./test/e2e",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  workers: e2eWorkers(),
  // Linux CI runners occasionally see leftover CDN timing flakes across tests.
  retries: process.env.CI ? 2 : 0,
  retryStrategy: process.env.CI ? "isolated" : "immediate",
  reporter: "list",
  use: {
    baseURL: `https://127.0.0.1:${PORT}`,
    ignoreHTTPSErrors: true,
    trace: "on-first-retry",
  },
  webServer: [
    {
      // Unbundled source. Fast, but it never runs the production bundler, so a
      // build-only failure (missing export, bad import rewrite) is invisible here.
      command: `node scripts/serve.mjs src ${PORT}`,
      url: `https://127.0.0.1:${PORT}/`,
      ignoreHTTPSErrors: true,
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
    {
      // Production bundle. Rebuilds first so dist/ is never stale, and a build
      // failure stops the e2e run instead of passing against `src`.
      // Never reuse a running server: it could be serving an old bundle.
      command: `node scripts/build.mjs && node scripts/serve.mjs dist ${DIST_PORT}`,
      url: `https://127.0.0.1:${DIST_PORT}/`,
      ignoreHTTPSErrors: true,
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
  // macOS 13 cannot install Playwright 1.65's Chromium. Local runs use
  // Google Chrome Beta; CI keeps Playwright's bundled browser.
  projects: [
    {
      name: "chromium",
      use: {
        browserName: "chromium",
        ...(process.env.CI ? {} : { channel: "chrome-beta" }),
      },
    },
  ],
});
