import { expect, test } from "./fixtures.js";
import { fillEditor, openFreshApp, previewLocator } from "./helpers.js";

const CDN_GLOB = "https://cdn.jsdelivr.net/**";

test("a grammar that failed while offline highlights once the network returns", async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  await openFreshApp(page);

  // Playwright's setOffline does not reach service-worker fetches, so abort
  // the CDN for both the page and the worker (same approach as editor.spec).
  const blockCdn = (route) => route.abort("internetdisconnected");
  await context.route(CDN_GLOB, blockCdn);
  try {
    // ruby is not in the warm-up list, so nothing has cached it.
    await fillEditor(page, "```ruby\ndef greet\nend\n```");
    await expect(previewLocator(page, "pre code.language-ruby")).toHaveCount(
      1,
      { timeout: 20_000 },
    );
    await expect(previewLocator(page, "pre code .hljs-keyword")).toHaveCount(0);
  } finally {
    await context.unroute(CDN_GLOB, blockCdn);
  }

  // Same fence again with the network back: the failed load must be retried.
  await fillEditor(page, "```ruby\ndef greet\n  puts 'hi'\nend\n```");
  await expect(
    previewLocator(page, "pre code .hljs-keyword").first(),
  ).toBeVisible({ timeout: 30_000 });
});

test("common grammars are fetched in the background after boot", async ({
  page,
}) => {
  // Resource timing is capped at 250 entries and fills up on boot, so watch
  // the network instead.
  let fetched = false;
  page.on("request", (request) => {
    if (request.url().endsWith("/languages/python.min.js")) fetched = true;
  });
  await openFreshApp(page);
  await expect.poll(() => fetched, { timeout: 20_000 }).toBe(true);
});
