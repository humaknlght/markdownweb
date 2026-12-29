/**
 * Keep the preview DOM in step with incrementally rendered sections.
 */

import { parsePreviewNodes, patchPreviewSpan } from "./preview-morph.js";

/**
 * @typedef {{
 *   html: string,
 *   lines: number,
 *   base: number,
 *   inner?: Part[],
 * }} Part `inner` parts fill the list inside the part's first element.
 */

const SOURCE_ATTRS = ["data-source-line", "data-source-line-end"];

/** @type {WeakMap<Part, { nodes: ChildNode[], shift: number, list?: List }>} */
const mounted = new WeakMap();
/**
 * @typedef {{ root: HTMLElement, parts: Part[], kids: ChildNode[] }} List
 */
/** @type {List | null} */
let live = null;

/** @param {List | null | undefined} list @param {HTMLElement} root */
function isIntact(list, root) {
  if (list?.root !== root) return false;
  const kids = root.childNodes;
  if (kids.length !== list.kids.length) return false;
  for (let i = 0; i < kids.length; i++) {
    if (kids[i] !== list.kids[i]) return false;
  }
  return true;
}

function shiftLines(node, by) {
  if (!by || node.nodeType !== 1) return;
  for (const name of SOURCE_ATTRS) {
    const value = node.getAttribute(name);
    if (value !== null) node.setAttribute(name, String(Number(value) + by));
  }
}

/** Nodes taken up by the first `end` parts. */
function size(parts, end) {
  let n = 0;
  for (let i = 0; i < end; i++) n += mounted.get(parts[i]).nodes.length;
  return n;
}

/**
 * @param {List | null} before
 * @param {HTMLElement} root
 * @param {Part[]} parts
 * @param {(nodes: Node[]) => void} [prepare]
 * @returns {List}
 */
function sync(before, root, parts, prepare) {
  const lines = [];
  let line = 0;
  for (const part of parts) {
    lines.push(line - part.base);
    line += part.lines;
  }

  const old = isIntact(before, root)
    ? /** @type {List} */ (before).parts
    : null;
  let start = 0;
  let oldEnd = old ? old.length : 0;
  let newEnd = parts.length;
  if (old) {
    while (start < oldEnd && start < newEnd && old[start] === parts[start]) {
      start++;
    }
    while (
      oldEnd > start &&
      newEnd > start &&
      old[oldEnd - 1] === parts[newEnd - 1]
    ) {
      oldEnd--;
      newEnd--;
    }
  }

  for (let i = newEnd; i < parts.length; i++) {
    const kept = mounted.get(parts[i]);
    if (!kept || lines[i] === kept.shift) continue;
    for (const node of kept.nodes) shiftLines(node, lines[i] - kept.shift);
    kept.shift = lines[i];
  }

  const kids = root.childNodes;
  const index = size(parts, start);
  /** @type {List | undefined} */
  let carried;
  // Keep the shell of a nested list at the end and update only its content.
  const was = old && oldEnd > start ? mounted.get(old[oldEnd - 1]) : null;
  const next = parts.slice(start, newEnd).pop();
  if (was?.list && next?.inner) {
    carried = was.list;
    was.list = undefined;
    mounted.set(next, { ...was });
    oldEnd--;
    newEnd--;
  }
  const mid = parts.slice(start, newEnd);
  const staleEnd = old && before ? size(old, oldEnd) : 0;
  const stale = before && old ? before.kids.slice(index, staleEnd) : [...kids];
  const anchor = (old && kids[staleEnd]) || null;
  const nested = next && carried ? next : mid.find((part) => part.inner);

  /** @type {ChildNode[]} */
  const fresh = [];
  const sizes = mid.map((part, i) => {
    const nodes = parsePreviewNodes(root.ownerDocument, part.html);
    for (const node of nodes) {
      shiftLines(node, lines[start + i]);
      fresh.push(node);
    }
    return nodes.length;
  });
  prepare?.(fresh);
  patchPreviewSpan(root, stale, fresh, anchor);

  let at = index;
  mid.forEach((part, i) => {
    /** @type {ChildNode[]} */
    const nodes = [];
    for (let k = 0; k < sizes[i]; k++) nodes.push(kids[at++]);
    mounted.set(part, { nodes, shift: lines[start + i] });
  });
  const entry = nested && mounted.get(nested);
  if (nested?.inner && entry) {
    const host = /** @type {Element} */ (entry.nodes[0]);
    const list = /** @type {HTMLElement | null | undefined} */ (
      host?.querySelector?.(":scope > ol")
    );
    if (list) {
      entry.list = sync(carried ?? null, list, nested.inner, prepare);
    }
  }
  return { root, parts, kids: [...kids] };
}

/**
 * @param {HTMLElement} root
 * @param {{ sections: Part[], footer: Part[] }} result
 * @param {(nodes: Node[]) => void} [prepare] Adjust freshly parsed nodes.
 */
export function paintPreviewSections(root, { sections, footer }, prepare) {
  live = sync(live, root, [...sections, ...footer], prepare);
}

export function forgetPreviewSections() {
  live = null;
}
