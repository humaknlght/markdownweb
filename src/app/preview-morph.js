/**
 * Patch the live preview DOM to match newly rendered HTML.
 * Unchanged blocks stay in place. A partial paste keeps every block outside the
 * edit, and patches inside the list, quote, or paragraph that received it.
 * Images with the same src stay the same elements, so they are not re-decoded.
 */

import { trustedSanitizedHtml } from "../lib/trusted-html.js";

const TEXT_NODE = 3;
const ELEMENT_NODE = 1;
const MEDIA = new Set(["IMG", "VIDEO", "AUDIO", "SOURCE", "IFRAME"]);
const RUNTIME_CLASS =
  /^(?:is-collapsed|md-section-folded|md-section-anim|is-expanded)$/;
/** Above this, a full LCS is too costly (quadratic in the sibling count). */
const LCS_CELL_LIMIT = 250_000;

/**
 * @param {HTMLElement} preview
 * @param {string} html Sanitized preview markup.
 * @param {(el: Element) => string | undefined} [mermaidSource]
 *   Live Mermaid hosts store their fence text outside the DOM once an SVG is mounted.
 */
export function morphPreviewHtml(
  preview,
  html,
  mermaidSource = () => undefined,
) {
  const doc = preview.ownerDocument;
  const tpl = doc.createElement("template");
  tpl.innerHTML = /** @type {string & TrustedHTML} */ (
    trustedSanitizedHtml(html, doc)
  );
  const oldKids = [...preview.childNodes];
  const newKids = [...tpl.content.childNodes];

  // Large previews, including their first paint, remember each block's markup.
  if (
    oldKids.length * newKids.length > LCS_CELL_LIMIT ||
    newKids.length * newKids.length > LCS_CELL_LIMIT
  ) {
    patchLarge(preview, oldKids, newKids);
    return;
  }
  // These may be edited in place, so their remembered markup is stale.
  for (const node of oldKids) sourceMarkup.delete(node);
  const pool = collectMedia(preview);
  preview.replaceChildren(...alignNodes(oldKids, newKids, mermaidSource));
  adoptMedia(preview, pool);
}

const MEDIA_SELECTOR = "img, video, audio, source, iframe";
const SOURCE_ATTRS = ["data-source-line", "data-source-line-end"];
/** @type {WeakMap<Node, string>} Markup each large-preview block came from. */
const sourceMarkup = new WeakMap();

/**
 * Markup of a freshly parsed node without its source-line markers, so a block
 * that only moved still matches. Unlike `nodeKey`, this sees every attribute.
 * @param {Node} node
 */
function markupKey(node) {
  if (node.nodeType !== ELEMENT_NODE) {
    return `${node.nodeType}\0${node.nodeValue ?? ""}`;
  }
  const el = /** @type {Element} */ (node);
  const saved = SOURCE_ATTRS.map((name) => el.getAttribute(name));
  for (const name of SOURCE_ATTRS) el.removeAttribute(name);
  const key = el.outerHTML;
  SOURCE_ATTRS.forEach((name, i) => {
    if (saved[i] !== null) el.setAttribute(name, saved[i]);
  });
  return key;
}

/** @param {Document} doc @param {string} html */
export function parsePreviewNodes(doc, html) {
  const tpl = doc.createElement("template");
  tpl.innerHTML = /** @type {string & TrustedHTML} */ (
    trustedSanitizedHtml(html, doc)
  );
  return [...tpl.content.childNodes];
}

/**
 * Bring `oldKids`, consecutive children of `parent` ending before `anchor`, in
 * line with `newKids`. Returns the nodes now in that span.
 * @param {HTMLElement} parent
 * @param {ChildNode[]} oldKids
 * @param {ChildNode[]} newKids
 * @param {ChildNode | null} anchor
 */
export function patchPreviewSpan(parent, oldKids, newKids, anchor) {
  if (!newKids.length) {
    for (const node of oldKids) parent.removeChild(node);
    return [];
  }
  return patchLarge(parent, oldKids, newKids, anchor);
}

/**
 * Keep the unchanged blocks before and after an edit attached, and patch only
 * the span between them.
 * @param {HTMLElement} preview
 * @param {Node[]} oldKids
 * @param {Node[]} newKids
 * @param {Node | null} [tail]
 */
function patchLarge(preview, oldKids, newKids, tail = null) {
  const keys = newKids.map(markupKey);
  const same = (i, j) => sourceMarkup.get(oldKids[i]) === keys[j];
  const keep = (i, j) => {
    if (oldKids[i].nodeType === ELEMENT_NODE) {
      copySourceAttrs(
        /** @type {Element} */ (oldKids[i]),
        /** @type {Element} */ (newKids[j]),
      );
    }
  };

  const max = Math.min(oldKids.length, newKids.length);
  let start = 0;
  for (; start < max && same(start, start); start++) keep(start, start);
  let oldEnd = oldKids.length;
  let newEnd = newKids.length;
  while (oldEnd > start && newEnd > start && same(oldEnd - 1, newEnd - 1)) {
    keep(--oldEnd, --newEnd);
  }
  if (oldEnd === start && newEnd === start) return oldKids;

  const oldMid = oldKids.slice(start, oldEnd);
  const midKeys = keys.slice(start, newEnd);
  const anchor = oldKids[oldEnd] ?? tail;
  /** @type {Map<number, number>} */
  let pairs = new Map();
  if (oldMid.length * midKeys.length <= LCS_CELL_LIMIT) {
    const oldKeys = oldMid.map((node) => sourceMarkup.get(node) ?? "\0");
    pairs = new Map(lcsPairs(oldKeys, midKeys).map(([i, j]) => [j, i]));
  }

  const reused = new Set([...pairs.values()].map((i) => oldMid[i]));
  /** @type {Map<string, Element[]>} */
  const pool = new Map();
  for (const node of oldMid) {
    if (reused.has(node)) continue;
    collectMedia(/** @type {ParentNode} */ (node), pool);
    preview.removeChild(node);
  }

  const frag = preview.ownerDocument.createDocumentFragment();
  const placed = midKeys.map((key, j) => {
    const i = pairs.get(j);
    let node = newKids[start + j];
    if (i === undefined) {
      node = adoptMediaIn(node, pool);
      sourceMarkup.set(node, key);
    } else {
      keep(start + i, start + j);
      node = oldMid[i];
    }
    frag.appendChild(node);
    return node;
  });
  preview.insertBefore(frag, anchor);
  return [...oldKids.slice(0, start), ...placed, ...oldKids.slice(oldEnd)];
}

/**
 * @param {Node[]} oldKids
 * @param {Node[]} newKids
 * @param {(el: Element) => string | undefined} mermaidSource
 * @returns {Node[]}
 */
function alignNodes(oldKids, newKids, mermaidSource) {
  if (oldKids.length * newKids.length > LCS_CELL_LIMIT) {
    return newKids.map((node) => node.cloneNode(true));
  }

  const oldKeys = oldKids.map((node) => nodeKey(node, true, mermaidSource));
  const newKeys = newKids.map((node) => nodeKey(node, false, mermaidSource));
  const pairs = lcsPairs(oldKeys, newKeys);
  /** @type {Map<Node, Node>} */
  const exact = new Map();
  const matchedOld = new Set();
  const matchedNew = new Set();
  for (const [oldIndex, newIndex] of pairs) {
    exact.set(newKids[newIndex], oldKids[oldIndex]);
    matchedOld.add(oldIndex);
    matchedNew.add(newIndex);
  }

  // Exact text matches are already paired. What remains is the pasted or edited
  // region. Pair those by tag so a list/blockquote/paragraph keeps its element
  // and only the children that actually changed are rebuilt.
  /** @type {Node[]} */
  const oldLeft = [];
  /** @type {Node[]} */
  const newLeft = [];
  oldKids.forEach((node, index) => {
    if (!matchedOld.has(index) && node.nodeType === ELEMENT_NODE)
      oldLeft.push(node);
  });
  newKids.forEach((node, index) => {
    if (!matchedNew.has(index) && node.nodeType === ELEMENT_NODE)
      newLeft.push(node);
  });
  const structPairs = lcsPairs(
    oldLeft.map((node) => structKey(node)),
    newLeft.map((node) => structKey(node)),
  );
  /** @type {Map<Node, Node>} */
  const similar = new Map();
  for (const [oldIndex, newIndex] of structPairs) {
    similar.set(newLeft[newIndex], oldLeft[oldIndex]);
  }

  const next = [];
  for (const fresh of newKids) {
    const kept = exact.get(fresh);
    if (kept && syncSourceLines(kept, fresh)) {
      next.push(kept);
      continue;
    }
    const host = similar.get(fresh);
    if (host && host.nodeName === fresh.nodeName) {
      patchElement(
        /** @type {Element} */ (host),
        /** @type {Element} */ (fresh),
        mermaidSource,
      );
      next.push(host);
      continue;
    }
    next.push(fresh.cloneNode(true));
  }
  return next;
}

/**
 * Tag identity for an edited block, ignoring text so a partial paste still
 * lines up with the block it landed in.
 * @param {Node} node
 */
function structKey(node) {
  if (node.nodeType !== ELEMENT_NODE) return "";
  const el = /** @type {Element} */ (node);
  return `${el.nodeName}\0${el.id || ""}`;
}

/**
 * Keep `live`, copy attributes from the new markup, and patch its children.
 * @param {Element} live
 * @param {Element} fresh
 * @param {(el: Element) => string | undefined} mermaidSource
 */
function patchElement(live, fresh, mermaidSource) {
  const runtime = [...live.classList].filter((name) =>
    RUNTIME_CLASS.test(name),
  );
  copyAttrs(fresh, live);
  for (const name of runtime) live.classList.add(name);
  live.replaceChildren(
    ...alignNodes([...live.childNodes], [...fresh.childNodes], mermaidSource),
  );
}

/**
 * @param {Node} node
 * @param {boolean} live
 * @param {(el: Element) => string | undefined} mermaidSource
 */
function nodeKey(node, live, mermaidSource) {
  if (node.nodeType === TEXT_NODE) return `t\0${node.data}`;
  if (node.nodeType !== ELEMENT_NODE) return `o\0${node.nodeName}`;
  const el = /** @type {Element} */ (node);
  if (MEDIA.has(el.nodeName)) {
    return `m\0${el.nodeName}\0${el.getAttribute("src") || ""}\0${el.getAttribute("srcset") || ""}\0${el.getAttribute("alt") || ""}`;
  }
  return `e\0${el.nodeName}\0${stableClass(el, live)}\0${el.id || ""}\0${fingerprint(el, live, mermaidSource)}`;
}

/**
 * @param {Element} el
 * @param {boolean} live
 */
function stableClass(el, live) {
  const raw = el.getAttribute("class") || "";
  if (!live) return raw;
  return raw
    .split(/\s+/)
    .filter((name) => name && !RUNTIME_CLASS.test(name))
    .join(" ");
}

/**
 * Text identity, ignoring editor chrome that is not part of the Markdown HTML
 * (section twisties, code line numbers).
 *
 * Stable classes are part of the fingerprint so a quiet re-paint after an HLJS
 * grammar loads (plain escaped code → `.hljs-*` token spans, or a new
 * `language-*` class on `<code>`) is not treated as "unchanged" and skipped.
 * @param {Node} node
 * @param {boolean} live
 * @param {(el: Element) => string | undefined} mermaidSource
 */
function fingerprint(node, live, mermaidSource) {
  if (node.nodeType === TEXT_NODE) return node.data;
  if (node.nodeType !== ELEMENT_NODE) return "";
  const el = /** @type {Element} */ (node);
  if (
    el.classList.contains("line-num") ||
    el.classList.contains("md-section-toggle")
  )
    return "";
  if (el.classList.contains("md-section-label")) return el.textContent ?? "";
  if (el.classList.contains("mermaid")) {
    if (live) {
      const stored = mermaidSource(el);
      if (typeof stored === "string") return stored;
    }
    return el.textContent ?? "";
  }
  if (MEDIA.has(el.nodeName)) {
    return `${el.getAttribute("alt") || ""}\0${el.getAttribute("src") || ""}\0${el.getAttribute("title") || ""}`;
  }
  let out = "";
  const cls = stableClass(el, live);
  if (cls) out += `c\0${cls}\0`;
  for (const child of el.childNodes)
    out += fingerprint(child, live, mermaidSource);
  return out;
}

/**
 * Copy `data-source-line` markers onto a kept subtree.
 * Returns false when the marker shape changed and the node should be replaced.
 * @param {Node} live
 * @param {Node} tmpl
 */
function syncSourceLines(live, tmpl) {
  if (live.nodeType !== ELEMENT_NODE || tmpl.nodeType !== ELEMENT_NODE)
    return true;
  const liveEls = sourceLineEls(/** @type {Element} */ (live));
  const tmplEls = sourceLineEls(/** @type {Element} */ (tmpl));
  if (liveEls.length !== tmplEls.length) return false;
  for (let i = 0; i < liveEls.length; i++)
    copySourceAttrs(liveEls[i], tmplEls[i]);
  return true;
}

/**
 * @param {Element} node
 * @returns {Element[]}
 */
function sourceLineEls(node) {
  /** @type {Element[]} */
  const list = [];
  const walk = (el) => {
    if (
      el.hasAttribute("data-source-line") ||
      el.hasAttribute("data-source-line-end")
    )
      list.push(el);
    for (const child of el.children) walk(child);
  };
  walk(node);
  return list;
}

/**
 * @param {Element} live
 * @param {Element} tmpl
 */
function copySourceAttrs(live, tmpl) {
  for (const name of ["data-source-line", "data-source-line-end"]) {
    const value = tmpl.getAttribute(name);
    if (value == null) {
      if (live.hasAttribute(name)) live.removeAttribute(name);
    } else if (live.getAttribute(name) !== value) {
      live.setAttribute(name, value);
    }
  }
}

/**
 * @param {string[]} oldKeys
 * @param {string[]} newKeys
 * @returns {Array<[number, number]>}
 */
function lcsPairs(oldKeys, newKeys) {
  const n = oldKeys.length;
  const m = newKeys.length;
  const dp = new Uint32Array((n + 1) * (m + 1));
  const at = (i, j) => i * (m + 1) + j;
  for (let i = 1; i <= n; i++) {
    const oldKey = oldKeys[i - 1];
    for (let j = 1; j <= m; j++) {
      if (oldKey === newKeys[j - 1]) dp[at(i, j)] = dp[at(i - 1, j - 1)] + 1;
      else dp[at(i, j)] = Math.max(dp[at(i - 1, j)], dp[at(i, j - 1)]);
    }
  }
  /** @type {Array<[number, number]>} */
  const pairs = [];
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    if (oldKeys[i - 1] === newKeys[j - 1]) {
      pairs.push([i - 1, j - 1]);
      i -= 1;
      j -= 1;
    } else if (dp[at(i - 1, j)] >= dp[at(i, j - 1)]) {
      i -= 1;
    } else {
      j -= 1;
    }
  }
  pairs.reverse();
  return pairs;
}

/**
 * @param {ParentNode} root
 * @param {Map<string, Element[]>} [pool]
 */
function collectMedia(root, pool = new Map()) {
  for (const el of mediaIn(root)) {
    const key = mediaKey(el);
    if (!key) continue;
    const list = pool.get(key);
    if (list) list.push(el);
    else pool.set(key, [el]);
  }
  return pool;
}

/**
 * @param {Element} el
 */
function mediaKey(el) {
  const src = el.getAttribute("src");
  if (!src) return "";
  return `${el.nodeName}\0${src}\0${el.getAttribute("srcset") || ""}`;
}

/** @param {ParentNode} root Media inside `root`, including a block that is itself media. */
function mediaIn(root) {
  if (!root.querySelectorAll) return [];
  if (root.matches?.(MEDIA_SELECTOR)) return [root];
  return [...root.querySelectorAll(MEDIA_SELECTOR)];
}

/**
 * @param {Node} node
 * @param {Map<string, Element[]>} pool
 * @returns {Node} The node to insert.
 */
function adoptMediaIn(node, pool) {
  if (!pool.size) return node;
  return adoptMedia(/** @type {ParentNode} */ (node), pool) ?? node;
}

/**
 * Swap newly parsed media for the already-decoded elements with the same src.
 * @param {ParentNode} root
 * @param {Map<string, Element[]>} pool
 */
function adoptMedia(root, pool) {
  let placed = null;
  if (!pool.size) return placed;
  for (const el of mediaIn(root)) {
    const key = mediaKey(el);
    const list = key ? pool.get(key) : undefined;
    if (!list?.length) continue;
    const old = list.shift();
    if (!old || old === el) continue;
    copyAttrs(el, old);
    el.replaceWith(old);
    if (el === root) placed = old;
  }
  return placed;
}

/**
 * Copy attributes from the freshly parsed element onto the decoded one.
 * Skips a no-op src write so the browser does not reload the image.
 * @param {Element} from
 * @param {Element} to
 */
function copyAttrs(from, to) {
  const seen = new Set();
  for (const attr of from.attributes) {
    seen.add(attr.name);
    if (to.getAttribute(attr.name) !== attr.value)
      to.setAttribute(attr.name, attr.value);
  }
  for (const attr of [...to.attributes]) {
    if (!seen.has(attr.name)) to.removeAttribute(attr.name);
  }
}
