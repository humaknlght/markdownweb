/**
 * Incremental Markdown rendering for large documents.
 *
 * A full parse is grouped into sections along real top-level block boundaries.
 * An edit re-lexes only the sections around it and one unchanged section after
 * them, which confirms that parsing is back in step. Edits whose effects reach
 * further fall back to a full parse.
 */

import {
  applyAbbreviations,
  getAbbreviations,
  setAbbreviations,
} from "./abbr.js";
import {
  beginFootnoteCapture,
  renderFootnoteItem,
  wrapFootnotesSection,
} from "./footnotes.js";
import { endsInsideTableFence } from "./tablePipes.js";

const SECTION_SIZE = 6_000;
/** A partial parse gives up once it would re-lex this share of the source. */
const MAX_PARTIAL_SHARE = 0.5;
const MAX_ATTEMPTS = 5;

/**
 * @typedef {object} Section
 * @property {number} length Source characters.
 * @property {number} lines Newlines in those characters.
 * @property {string[]} eager Footnote references lexed during the block pass.
 * @property {string[]} refs Footnote references lexed in the later inline pass.
 * @property {string[]} deps Definitions other sections can depend on.
 * @property {Map<string, string>} notes Rendered endnotes defined here.
 * @property {string} html Sanitized output.
 * @property {number} base Lines before this section in the source `html` was numbered for.
 */

function countNewlines(text) {
  let n = 0;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) {
    n++;
  }
  return n;
}

/** Visit `node` and everything below it (lists, tables, definition lists). */
function walk(node, visit) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit);
    return;
  }
  if (node.type) visit(node);
  if (node.tokens) walk(node.tokens, visit);
  if (node.items) walk(node.items, visit);
  if (node.header) walk(node.header, visit);
  if (node.rows) walk(node.rows, visit);
  if (node.terms) walk(node.terms, visit);
  if (node.definitions) walk(node.definitions, visit);
}

/**
 * Split the logged references between blocks. Definition lists lex their
 * inline content during the block pass, ahead of everything else, so their
 * references are numbered first and are kept apart.
 * @returns {boolean} False when a reference has no clear owner.
 */
function assignRefs(blocks, log) {
  const owners = new Map();
  const claim = (eager) => (node) => {
    if (node.type === "footnoteRef") owners.set(node, eager);
  };
  const ownerOf = new Map();
  for (const block of blocks) {
    walk(block.token, (node) => {
      if (node.type === "defList") walk(node.items, claim(true));
      else if (node.type === "footnoteRef") {
        owners.set(node, owners.get(node) ?? false);
        ownerOf.set(node, block.info);
      }
    });
  }
  // Marked discards the tokens of a failed link, but keeps their references.
  // Those belong with the neighbours when both agree on the block.
  const mark = (info, eager, label) =>
    info[eager ? "eager" : "refs"].push(label);
  let lost = [];
  let prev = null;
  let queued = false;
  for (const ref of log) {
    const info = ownerOf.get(ref);
    if (!info) {
      lost.push(ref.label);
      continue;
    }
    const eager = owners.get(ref);
    if (eager && queued) return false;
    queued ||= !eager;
    for (const label of lost) {
      if (prev?.info !== info || prev.eager !== eager) return false;
      mark(info, eager, label);
    }
    lost = [];
    mark(info, eager, ref.label);
    prev = { info, eager };
  }
  return lost.length === 0;
}

// Raw HTML allowed inside sections. Other tags could change how the markup
// after them parses, so documents that use them are rendered whole.
const VOID_TAGS = new Set(["br", "hr", "img", "wbr"]);
const PAIRED_TAGS = new Set(
  "a abbr b cite code del div em i ins kbd mark s small span strong sub sup u".split(
    " ",
  ),
);
const TAG_ATTR = `\\s+[a-zA-Z_:][\\w:.-]*(?:\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s"'<>=\`]+))?`;
const TAG_RE = new RegExp(`<(/?)([a-zA-Z]+)((?:${TAG_ATTR})*)\\s*(/?)>`, "y");

/**
 * True when these raw HTML fragments open and close the same elements. Block
 * tags inside a paragraph would close it early and let others leak out.
 */
function isBalancedHtml(fragments, inline) {
  const open = [];
  for (const html of fragments) {
    for (let i = html.indexOf("<"); i !== -1; i = html.indexOf("<", i)) {
      if (html.startsWith("<!--", i)) {
        const end = html.indexOf("-->", i + 4);
        const inner = html.slice(i + 4, end);
        if (end === -1 || /^-?>|--!>/.test(inner)) return false;
        i = end + 3;
        continue;
      }
      TAG_RE.lastIndex = i;
      const m = TAG_RE.exec(html);
      if (!m) return false;
      i = TAG_RE.lastIndex;
      const tag = m[2].toLowerCase();
      if (inline && (tag === "div" || tag === "hr")) return false;
      if (VOID_TAGS.has(tag) && !m[1]) continue;
      if (!PAIRED_TAGS.has(tag) || m[4]) return false;
      if (m[1]) {
        if (open.pop() !== tag) return false;
      } else {
        if (tag === "a" && open.includes("a")) return false;
        open.push(tag);
      }
    }
  }
  return open.length === 0;
}

const isInlineHtml = (t) => t.type === "html" && !t.block;

/** What one top-level token shares with the rest of the document. */
function inspect(token) {
  const info = { eager: [], refs: [], deps: [], notes: [], safe: true };
  const visit = (node) => {
    if (node.type === "abbrDef") info.deps.push(`A${node.raw}`);
    else if (node.type === "footnoteDef") {
      info.deps.push(`F${node.label}`);
      info.notes.push(node);
    } else if (node.type === "html" && node.block) {
      if (!isBalancedHtml([node.raw], false)) info.safe = false;
    }
    if (info.safe && node.tokens?.some(isInlineHtml)) {
      info.safe = isBalancedHtml(
        node.tokens.filter(isInlineHtml).map((t) => t.raw),
        true,
      );
    }
  };
  walk(token, visit);
  return info;
}

/** A lexer started at `at` must see the same block start: after a blank line, unindented. */
function isBoundary(source, at) {
  if (source[at - 1] !== "\n" || source[at - 2] !== "\n") return false;
  const c = source[at];
  return c !== undefined && !/\s/.test(c) && c !== ":";
}

/** Translate offsets in preprocessed text, which only gains backslashes. */
function offsetMapper(source, text) {
  if (source.length === text.length) return (at) => at;
  const lineStarts = (s) => {
    const out = [0];
    for (let i = s.indexOf("\n"); i !== -1; i = s.indexOf("\n", i + 1)) {
      out.push(i + 1);
    }
    return out;
  };
  const a = lineStarts(source);
  const b = lineStarts(text);
  const byStart = new Map(b.map((start, i) => [start, a[i]]));
  return (at) => (at === text.length ? source.length : (byStart.get(at) ?? -1));
}

/** Identifies the first block of a section. */
function headOf({ token }) {
  return `${token.type}:${token.raw.trimEnd().length}`;
}

/**
 * Possible link reference definitions with their following lines. Some marked
 * versions omit repeated ones from the tokens, so compare the source.
 */
function linkLines(chunk) {
  if (!chunk.includes("[") || !chunk.includes(":")) return "";
  return (chunk.match(/\[(?!\^)[^\]]*\]:[^\n]*(?:\n[^\n]+)*/g) || []).join(
    "\n",
  );
}

function sameList(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** Shared prefix and suffix lengths of two strings. */
function commonEnds(a, b) {
  const max = Math.min(a.length, b.length);
  const step = 4096;
  let pre = 0;
  while (
    pre + step <= max &&
    a.slice(pre, pre + step) === b.slice(pre, pre + step)
  ) {
    pre += step;
  }
  while (pre < max && a.charCodeAt(pre) === b.charCodeAt(pre)) pre++;
  let suf = 0;
  const room = max - pre;
  const tail = (s, n, k) => s.slice(s.length - n - k, s.length - n);
  while (suf + step <= room && tail(a, suf, step) === tail(b, suf, step)) {
    suf += step;
  }
  while (
    suf < room &&
    a.charCodeAt(a.length - 1 - suf) === b.charCodeAt(b.length - 1 - suf)
  ) {
    suf++;
  }
  return { pre, suf };
}

/**
 * Lex part of a document with its link definitions and footnote counts. Links
 * are installed only while inline content is read: older marked drops the
 * token for an already known definition, which would lose its place.
 */
function lexPart(marked, text, options, partial, footnotes) {
  const { links, queuedCounts } = partial;
  const lexer = new marked.Lexer(options);
  const inlineTokens = lexer.inlineTokens;
  const local = lexer.tokens.links;
  const all = links ? Object.assign(Object.create(null), links) : local;
  const early = function (src, out) {
    this.inlineTokens = inlineTokens;
    this.tokens.links = all;
    // The first queued entry marks the end of the block pass.
    if (out && out === this.inlineQueue[0]?.tokens) {
      footnotes.refCounts = queuedCounts;
      return inlineTokens.call(this, src, out);
    }
    const result = inlineTokens.call(this, src, out);
    this.tokens.links = local;
    this.inlineTokens = early;
    return result;
  };
  lexer.inlineTokens = early;
  return lexer.lex(text);
}

/**
 * @param {{
 *   marked: any,
 *   sanitize: (html: string) => string | TrustedHTML,
 *   sectionSize?: number,
 * }} options The configured marked instance and the preview sanitizer.
 */
export function createIncrementalRenderer({
  marked,
  sanitize,
  sectionSize = SECTION_SIZE,
}) {
  /** @type {any} Last fully or incrementally rendered document. */
  let doc = null;
  /** Whole-document output left over from a declined split. */
  let unsplit = null;

  function lex(source, partial = null) {
    const defaults = marked.defaults;
    const hooks = defaults.hooks;
    const options = { ...defaults, async: false };
    hooks.options = options;
    hooks.block = true;
    // A leading newline keeps mid-document `---` from reading as front matter.
    const lead = partial?.midway ? "\n" : "";
    const body = lead + source;
    const text = String(hooks.preprocess(body));
    const footnotes = beginFootnoteCapture(partial?.footnotes ?? null);
    if (partial) setAbbreviations(partial.abbrs);

    let tokens;
    try {
      tokens = partial
        ? lexPart(marked, text, options, partial, footnotes)
        : hooks.provideLexer(true)(text, options);
    } catch (err) {
      hooks.processAllTokens([]);
      throw err;
    } finally {
      // Release the scan state abbreviations keep until postprocess.
      hooks.postprocess("");
    }
    const links = tokens.links;
    const abbrs = getAbbreviations();
    // The leading newline is not part of the document.
    const dropLead = lead && tokens[0]?.raw === lead;
    const list = hooks.processAllTokens(dropLead ? tokens.slice(1) : tokens);
    if (dropLead) {
      for (const t of list) {
        if (t._sourceLine == null) continue;
        t._sourceLine += partial.base;
        if (t._sourceLineEnd != null) t._sourceLineEnd += partial.base;
      }
      list.unshift(tokens[0]);
    }
    if (options.walkTokens) marked.walkTokens(list, options.walkTokens);

    // Finish from these tokens so a declined document is parsed only once.
    const decline = () => {
      if (!partial) {
        footnotes.refLog = null;
        const done = hooks.processAllTokens(list);
        const parser = new marked.Parser(options);
        unsplit = String(
          sanitize(applyAbbreviations(parser.parse(done), abbrs)),
        );
      }
      return null;
    };

    const toSource = offsetMapper(body, text);
    const blocks = [];
    const log = footnotes.refLog;
    let at = 0;
    for (const token of list) {
      if (body.length === text.length && !text.startsWith(token.raw, at))
        return decline();
      const start = toSource(at);
      at += token.raw.length;
      if (lead && start === 0 && token.raw === "\n") continue;
      const end = toSource(at);
      const info = inspect(token);
      if (!info.safe) return decline();
      blocks.push({
        token,
        start: start - lead.length,
        end: end - lead.length,
        info,
      });
    }
    if (at !== text.length) return decline();
    if (log.length && !assignRefs(blocks, log)) return decline();
    if (lead && blocks[0]?.start !== 0) return null;
    if (
      partial &&
      footnotes.refCounts !== partial.queuedCounts &&
      blocks.some((x) => x.info.refs.length)
    ) {
      return null;
    }

    // Endnotes list every reference in the document, not just those so far.
    if (partial) footnotes.refCounts = doc.footnotes.refCounts;
    const parser = new marked.Parser(options);
    const render = (items) => applyAbbreviations(parser.parse(items), abbrs);
    return {
      blocks,
      links,
      abbrs,
      footnotes,
      render: (slice) => String(sanitize(render(slice.map((b) => b.token)))),
      note: (label) =>
        applyAbbreviations(renderFootnoteItem(parser, label), abbrs),
    };
  }

  /** Group blocks[from, to) into sections. `base` counts lines before `source`. */
  function group(source, lexed, from, to, base) {
    const { blocks } = lexed;
    const sections = [];
    let first = from;
    for (let i = from; i < to; i++) {
      const start = blocks[first].start;
      const end = blocks[i].end;
      const last = i === to - 1;
      if (!last) {
        if (
          end - start < sectionSize ||
          blocks[to - 1].end - end < sectionSize / 2
        )
          continue;
        if (!isBoundary(source, end)) continue;
        if (endsInsideTableFence(source.slice(start, end))) continue;
      }
      const slice = blocks.slice(first, i + 1);
      const notes = new Map();
      for (const b of slice) {
        for (const n of b.info.notes) {
          const owns = lexed.footnotes.defs.get(n.label)?.tokens === n.tokens;
          if (owns && lexed.footnotes.refNumbers.has(n.label)) {
            notes.set(n.label, lexed.note(n.label));
          }
        }
      }
      const chunk = source.slice(start, end);
      const lines = countNewlines(chunk);
      sections.push({
        length: end - start,
        head: headOf(blocks[first]),
        linkLines: linkLines(chunk),
        lines,
        eager: slice.flatMap((b) => b.info.eager),
        refs: slice.flatMap((b) => b.info.refs),
        deps: slice.flatMap((b) => b.info.deps),
        notes,
        html: lexed.render(slice),
        base,
      });
      base += lines;
      first = i + 1;
    }
    return sections;
  }

  /**
   * The endnotes are one block whose list items are grouped into chunks.
   * Edits keep each label in its place, so only chunks that changed are redone.
   */
  function footer(sections, order, previous) {
    const byLabel = new Map();
    for (const s of sections) for (const [k, v] of s.notes) byLabel.set(k, v);
    const items = order.map((l) => byLabel.get(l));
    if (previous && sameList(items, previous.items)) return previous;
    if (!items.length) return { items, parts: [] };
    const chunk = (group) => ({
      group,
      html: String(sanitize(`<ol>${group.join("")}</ol>`))
        .replace(/^<ol>/, "")
        .replace(/<\/ol>$/, ""),
      lines: 0,
      base: 0,
    });
    let inner;
    if (previous) {
      let at = 0;
      inner = previous.inner.map((c) => {
        const group = items.slice(at, at + c.group.length);
        at += c.group.length;
        return sameList(group, c.group) ? c : chunk(group);
      });
    } else {
      inner = [];
      let group = [];
      let size = 0;
      items.forEach((item, i) => {
        group.push(item);
        size += item.length;
        if (size < sectionSize && i < items.length - 1) return;
        inner.push(chunk(group));
        group = [];
        size = 0;
      });
    }
    if (inner.some((c) => !c.html.startsWith("<li"))) {
      throw new Error("Unexpected endnote markup");
    }
    const html =
      previous?.parts[0].html ??
      String(sanitize(wrapFootnotesSection("<li></li>"))).replace(
        "<li></li>",
        "",
      );
    return { items, inner, parts: [{ html, inner, lines: 0, base: 0 }] };
  }

  function full(source) {
    doc = null;
    if (source.includes("\r")) return null;
    const lexed = lex(source);
    if (!lexed?.blocks.length) return null;
    const sections = group(source, lexed, 0, lexed.blocks.length, 0);
    const { footnotes } = lexed;
    const order = footnotes.refOrder.filter((l) => footnotes.defs.has(l));
    footnotes.refLog = null;
    doc = {
      source,
      sections,
      order,
      footnotes,
      abbrs: lexed.abbrs,
      links: Object.keys(lexed.links).length ? lexed.links : null,
      footer: footer(sections, order),
      // An unclosed `---` at the top can become front matter from any later edit.
      openFrontmatter:
        /^---[ \t]*\n/.test(source) &&
        lexed.blocks[0].token.type !== "frontmatter",
    };
    return { sections, footer: doc.footer.parts, full: true };
  }

  function partial(source) {
    const old = doc.source;
    if (source !== old && doc.openFrontmatter) return null;
    if (source === old)
      return { sections: doc.sections, footer: doc.footer.parts, full: false };
    const { pre, suf } = commonEnds(old, source);
    const starts = [];
    let offset = 0;
    for (const s of doc.sections) {
      starts.push(offset);
      offset += s.length;
    }
    starts.push(offset);
    const count = doc.sections.length;
    const delta = source.length - old.length;

    let a = 0;
    while (a + 1 < count && starts[a + 1] <= pre) a++;
    // The block before the edit may now run into it.
    a = Math.max(0, a - 1);
    let b = a + 1;
    // Keep at least one untouched section, which also absorbs a boundary shift.
    while (b < count && starts[b] <= old.length - suf) b++;

    const budget = source.length * MAX_PARTIAL_SHARE;
    const from = starts[a];
    const midway = a > 0;

    const all = (list, key) => list.flatMap((s) => s[key]);
    const tally = (list, into = new Map()) => {
      for (const r of list) into.set(r, (into.get(r) ?? 0) + 1);
      return into;
    };
    const before = doc.sections.slice(0, a);
    const base = before.reduce((n, s) => n + s.lines, 0);
    const eagerCounts = tally(all(before, "eager"));
    const queuedCounts = tally(
      all(before, "refs"),
      tally(all(doc.sections, "eager")),
    );

    for (
      let attempt = 0, grow = 1;
      attempt < MAX_ATTEMPTS;
      attempt++, grow *= 2
    ) {
      if (attempt) b = Math.min(count, b + grow);
      const look = Math.min(count, b + 1);
      const cut = starts[b] + delta;
      const stop = starts[look] + delta;
      if (stop - from > budget) return null;
      const piece = source.slice(from, stop);
      if (piece.includes("\r")) return null;
      const kept = piece.slice(0, cut - from);
      if (b < count && endsInsideTableFence(kept)) continue;

      const defs = new Map(doc.footnotes.defs);
      const oldSpan = doc.sections.slice(a, look);
      // Drop definitions made in this span so the re-lexed ones take over.
      const ownedBefore = new Set();
      for (let i = 0; i < a; i++)
        for (const d of doc.sections[i].deps) ownedBefore.add(d);
      for (const s of oldSpan) {
        for (const d of s.deps) {
          if (d[0] === "F" && !ownedBefore.has(d)) defs.delete(d.slice(1));
        }
      }
      const lexed = lex(piece, {
        midway,
        base,
        links: doc.links,
        queuedCounts: new Map(queuedCounts),
        abbrs: doc.abbrs,
        footnotes: {
          ...doc.footnotes,
          defs,
          refCounts: new Map(eagerCounts),
          refOrder: [...doc.footnotes.refOrder],
          refNumbers: new Map(doc.footnotes.refNumbers),
        },
      });
      if (!lexed) return null;
      // A new label changes numbering for the whole document.
      if (lexed.footnotes.refOrder.length !== doc.footnotes.refOrder.length) {
        return null;
      }
      // Opened or edited front matter can reach a `---` beyond this span.
      if (a === 0 && b < count) {
        const first = lexed.blocks[0]?.token;
        const matter = first?.type === "frontmatter" ? first.raw : "";
        if (!matter && /^---[ \t]*\n/.test(piece)) return null;
      }

      let end = lexed.blocks.length;
      if (b < count) {
        end = lexed.blocks.findIndex((x) => x.start === cut - from);
        if (end <= 0) continue;
        if (headOf(lexed.blocks[end]) !== doc.sections[b].head) continue;
      }
      const fresh = group(piece, lexed, 0, end, base);
      const replaced = doc.sections.slice(a, b);
      for (const key of ["eager", "refs", "deps"]) {
        if (!sameList(all(fresh, key), all(replaced, key))) return null;
      }
      if (
        fresh.map((s) => s.linkLines).join("") !==
        replaced.map((s) => s.linkLines).join("")
      )
        return null;
      // Lookahead definitions equal the old ones, so adopt the whole map.
      doc.footnotes = { ...doc.footnotes, defs };
      doc.sections = [
        ...doc.sections.slice(0, a),
        ...fresh,
        ...doc.sections.slice(b),
      ];
      doc.source = source;
      doc.footer = footer(doc.sections, doc.order, doc.footer);
      return { sections: doc.sections, footer: doc.footer.parts, full: false };
    }
    return null;
  }

  return {
    /** Sanitized output of the document `render` just declined, or null. */
    takeUnsplit() {
      const html = unsplit;
      unsplit = null;
      return html;
    },
    reset() {
      doc = null;
      unsplit = null;
    },
    /** Whether `source` looks close enough to the last one to try a partial parse. */
    canReuse(source) {
      if (!doc || doc.openFrontmatter) return false;
      const { pre, suf } = commonEnds(doc.source, source);
      return source.length - pre - suf < source.length * MAX_PARTIAL_SHARE;
    },
    /** @returns {{ sections: Section[], footer: object[], full: boolean } | null} */
    render(source) {
      unsplit = null;
      let result = null;
      try {
        result = (doc && partial(source)) || full(source);
      } catch {
        doc = null;
        unsplit = null;
      }
      return result;
    },
  };
}
