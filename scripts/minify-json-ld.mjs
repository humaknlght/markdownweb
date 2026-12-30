/**
 * Compact JSON-LD script bodies. html-minifier-terser leaves
 * `application/ld+json` untouched because it is not executable JavaScript.
 * @param {string} html
 */
export function minifyJsonLdScripts(html) {
  return html.replace(
    /<script\b([^>]*\btype\s*=\s*["']application\/ld\+json["'][^>]*)>([\s\S]*?)<\/script>/gi,
    (_full, attrs, body) =>
      `<script${attrs}>${JSON.stringify(JSON.parse(body))}</script>`,
  );
}
