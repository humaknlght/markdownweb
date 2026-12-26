/** Opening `---` … closing `---` at the very start of the source (optional BOM). */
export const FRONTMATTER_RE =
  /^\uFEFF?---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;

/**
 * Split a leading YAML front-matter block without parsing it.
 * @param {string} source
 * @returns {{ rawYaml: string, body: string, raw: string }|null}
 */
export function matchFrontmatterBounds(source) {
  const text = String(source ?? "");
  const match = text.match(FRONTMATTER_RE);
  if (!match) return null;
  return {
    rawYaml: match[1] ?? "",
    raw: match[0].replace(/^\uFEFF/, ""),
    body: text.slice(match[0].length),
  };
}

/**
 * Cheap title read for history labels before the YAML parser loads.
 * @param {string} rawYaml
 * @returns {string}
 */
export function titleFromFrontmatterYaml(rawYaml) {
  const match = String(rawYaml ?? "").match(/^title:\s*(.*?)\s*$/m);
  if (!match) return "";
  let value = match[1];
  if (
    (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
    (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
  ) {
    value = value.slice(1, -1);
  }
  return value.trim();
}
