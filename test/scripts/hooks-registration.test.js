import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

/**
 * `scripts/build.mjs` rewrites `hooks.X` call sites into direct imports from the
 * file that contains `hooks.X = X;` (see `collectHooksRegistry` in
 * `scripts/mangle-state-hooks.mjs`). If that line sits in a file that only
 * *imports* X, the bundle imports X from a module that does not export it and
 * `npm run build` fails with "No matching export". The dev server and the
 * `src/` e2e specs never run that rewrite, so they stay green.
 */
const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const appDir = path.join(root, "src", "app");

// Keep in sync with `collectHooksRegistry` in scripts/mangle-state-hooks.mjs.
const REGISTRATION_RE =
  /^hooks\.([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\s*;/gm;

/** @param {string} src */
function importedLocalNames(src) {
  /** @type {Set<string>} */
  const names = new Set();
  for (const match of src.matchAll(
    /^import\s+([^;]+?)\s+from\s+["'][^"']+["']\s*;?/gms,
  )) {
    const clause = match[1];
    const braces = clause.match(/\{([^}]*)\}/s);
    if (braces) {
      for (const part of braces[1].split(",")) {
        const trimmed = part.trim();
        if (!trimmed) continue;
        names.add(
          trimmed
            .split(/\s+as\s+/)
            .pop()
            .trim(),
        );
      }
    }
    const rest = clause
      .replace(/\{[^}]*\}/s, "")
      .replace(/,/g, " ")
      .trim();
    if (!rest) continue;
    const namespace = rest.match(/^\*\s+as\s+([\w$]+)$/);
    names.add(namespace ? namespace[1] : rest.split(/\s+/).pop());
  }
  return names;
}

/**
 * Names this file exports through `export { … }` / `export { … } from "…"`.
 * Declaration exports (`export function x`) belong to locally declared names,
 * which are never flagged, so they are not collected here.
 * @param {string} src
 */
function exportedListNames(src) {
  /** @type {Set<string>} */
  const names = new Set();
  for (const match of src.matchAll(
    /^export\s*\{([^}]*)\}\s*(?:from\s*["'][^"']+["'])?\s*;?/gms,
  )) {
    for (const part of match[1].split(",")) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      names.add(
        trimmed
          .split(/\s+as\s+/)
          .pop()
          .trim(),
      );
    }
  }
  return names;
}

/**
 * Registrations whose right-hand binding is imported and not re-exported here.
 * The build imports `hooks.X` from this file under the name X, so an imported X
 * is only safe when this file also exports it as X.
 * @param {string} src
 * @returns {{ hook: string, local: string }[]}
 */
export function findImportedHookRegistrations(src) {
  const imported = importedLocalNames(src);
  const exported = exportedListNames(src);
  /** @type {{ hook: string, local: string }[]} */
  const bad = [];
  for (const match of src.matchAll(REGISTRATION_RE)) {
    const local = match[2];
    if (imported.has(local) && !exported.has(local)) {
      bad.push({ hook: match[1], local });
    }
  }
  return bad;
}

/**
 * @param {string} dir
 * @param {string[]} [acc]
 * @returns {Promise<string[]>}
 */
async function walkJs(dir, acc = []) {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walkJs(full, acc);
    else if (entry.name.endsWith(".js")) acc.push(full);
  }
  return acc;
}

describe("hooks registration (production build safety)", () => {
  it("flags hooks.X = X when X is imported and not exported by the file", () => {
    const src = [
      'import { hooks } from "./hooks.js";',
      'import { afterCursorPaint } from "./preview-loading-cursor.js";',
      "hooks.afterCursorPaint = afterCursorPaint;",
    ].join("\n");
    assert.deepEqual(findImportedHookRegistrations(src), [
      { hook: "afterCursorPaint", local: "afterCursorPaint" },
    ]);
  });

  it("flags aliased, default, namespace, and multi-line imports", () => {
    const src = [
      'import { hooks } from "./hooks.js";',
      'import {\n  a as aliased,\n  b,\n} from "./x.js";',
      'import def from "./y.js";',
      'import * as ns from "./z.js";',
      "hooks.one = aliased;",
      "hooks.two = b;",
      "hooks.three = def;",
      "hooks.four = ns;",
    ].join("\n");
    assert.deepEqual(
      findImportedHookRegistrations(src).map((r) => r.hook),
      ["one", "two", "three", "four"],
    );
  });

  it("allows an imported X that the same file re-exports", () => {
    const src = [
      'import { hooks } from "./hooks.js";',
      'import { a, b as c } from "./x.js";',
      'import { d } from "./y.js";',
      "export { a };",
      "export {\n  c,\n};",
      'export { d } from "./y.js";',
      "hooks.a = a;",
      "hooks.c = c;",
      "hooks.d = d;",
    ].join("\n");
    assert.deepEqual(findImportedHookRegistrations(src), []);
  });

  it("flags an imported X exported only under a different name", () => {
    const src = [
      'import { hooks } from "./hooks.js";',
      'import { a } from "./x.js";',
      "export { a as other };",
      "hooks.a = a;",
    ].join("\n");
    assert.deepEqual(findImportedHookRegistrations(src), [
      { hook: "a", local: "a" },
    ]);
  });

  it("allows hooks.X = X when X is declared in the same file", () => {
    const src = [
      'import { hooks } from "./hooks.js";',
      'import { other } from "./other.js";',
      "export function showToast() { other(); }",
      "hooks.showToast = showToast;",
    ].join("\n");
    assert.deepEqual(findImportedHookRegistrations(src), []);
  });

  it("no src/app module registers an imported binding on hooks", async () => {
    const files = await walkJs(appDir);
    let registrations = 0;
    /** @type {string[]} */
    const offenders = [];
    for (const file of files) {
      const src = await fs.readFile(file, "utf8");
      registrations += [...src.matchAll(REGISTRATION_RE)].length;
      for (const { hook, local } of findImportedHookRegistrations(src)) {
        offenders.push(
          `${path.relative(root, file)}: hooks.${hook} = ${local}`,
        );
      }
    }
    assert.ok(registrations > 50, "scan must see the hooks registrations");
    assert.deepEqual(
      offenders,
      [],
      [
        "The production build imports hooks.X from the file that registers it,",
        "so that file must export X. Register hooks.X = X in the module that",
        "declares X, or add `export { X };` here, or import X directly instead.",
        "Offenders:",
        ...offenders,
      ].join("\n"),
    );
  });

  it("no src/app module looks up hooks with bracket access", async () => {
    const files = await walkJs(appDir);
    /** @type {string[]} */
    const offenders = [];
    for (const file of files) {
      const src = await fs.readFile(file, "utf8");
      if (/\bhooks\s*\[/.test(src)) {
        offenders.push(path.relative(root, file));
      }
    }
    assert.deepEqual(
      offenders,
      [],
      [
        "The production build rewrites only contiguous hooks.name access.",
        'hooks["name"] stays a runtime lookup after the registration is dropped.',
        "Use hooks.name, or import the function directly.",
        "Offenders:",
        ...offenders,
      ].join("\n"),
    );
  });

  it("lazy Phonon module does not import the eager speech graph", async () => {
    const src = await fs.readFile(
      path.join(appDir, "speech", "phonon.js"),
      "utf8",
    );
    assert.doesNotMatch(
      src,
      /from\s+["']\.\/(?:speak|highlight)\.js["']/,
      "phonon.js is loaded with import(); a static import of speak.js or highlight.js cycles back through phonon-load.js and collapses the production entry bundle.",
    );
  });
});
