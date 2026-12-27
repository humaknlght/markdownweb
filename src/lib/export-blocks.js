/**
 * Flatten sanitized preview HTML into a list of simple blocks. The DOCX and RTF
 * exporters share it, so both formats agree on structure and only differ in
 * how each block is written out.
 */

/** Word rejects tables with more columns than this. */
const MAX_TABLE_COLUMNS = 63;

const BLOCK_TAGS = new Set(
  (
    "ADDRESS ARTICLE ASIDE BLOCKQUOTE CAPTION CENTER DD DETAILS DIV DL DT " +
    "FIGCAPTION FIGURE FOOTER HEADER LI MAIN NAV OL P SECTION SUMMARY UL"
  ).split(" "),
);

/** Containers whose content is indented one level. */
const INDENT_TAGS = new Set(["BLOCKQUOTE", "DD", "OL", "UL"]);

/**
 * @typedef {{ png: Uint8Array, width: number, height: number, pixelWidth: number, pixelHeight: number }} DiagramImage
 *   `width` / `height` are CSS pixels; `pixel*` is the bitmap size.
 * @typedef {{ lines: string[], header: boolean, align: "left" | "center" | "right" }} TableCell
 * @typedef {{ kind: "text" | "code", text: string, indent: number }
 *   | { kind: "heading", text: string, level: number, indent: number }
 *   | { kind: "rule", indent: number }
 *   | { kind: "table", rows: TableCell[][], indent: number }
 *   | { kind: "image", image: DiagramImage, alt: string, indent: number }} ExportBlock
 */

/** @param {string} text */
function collapse(text) {
  return text.replace(/[ \t\r\n\f]+/g, " ").trim();
}

/** @param {Element} svg */
function diagramLabel(svg) {
  const labels = Array.from(svg.querySelectorAll("text, foreignObject"), (el) =>
    collapse(el.textContent || ""),
  ).filter(Boolean);
  return labels.length ? `Diagram: ${labels.join(", ")}` : "Diagram";
}

/**
 * Text for one block when it has to fit inside a table cell.
 * @param {ExportBlock} block
 * @returns {string[]}
 */
function blockLines(block) {
  if (block.kind === "table") return tableLines(block.rows);
  if (block.kind === "image") return [`[${block.alt}]`];
  if (block.kind === "rule") return [];
  return [block.text];
}

/** @param {TableCell[][]} rows */
function tableLines(rows) {
  return rows.map((row) => row.map((cell) => cell.lines.join(" ")).join(" | "));
}

/**
 * Lay cells out on a full grid. Merged cells keep their text in the first
 * position and leave the rest blank, so later columns stay lined up.
 * @param {HTMLTableElement} table
 * @returns {TableCell[][]}
 */
function tableGrid(table) {
  const trs = [...table.rows];
  /** @type {TableCell[][]} */
  const grid = trs.map(() => []);
  trs.forEach((tr, r) => {
    let c = 0;
    for (const cell of tr.cells) {
      while (grid[r][c]) c++;
      const align = (cell.getAttribute("align") || "").toLowerCase();
      /** @type {TableCell} */
      const base = {
        lines: [],
        header: cell.tagName === "TH",
        align: align === "center" || align === "right" ? align : "left",
      };
      const rowEnd = Math.min(r + Math.max(1, cell.rowSpan), trs.length);
      const colSpan = Math.min(cell.colSpan, MAX_TABLE_COLUMNS);
      for (let y = r; y < rowEnd; y++) {
        for (let x = c; x < c + colSpan; x++) grid[y][x] = base;
      }
      grid[r][c] = {
        ...base,
        lines: collectExportBlocks(cell).flatMap(blockLines),
      };
      c += colSpan;
    }
  });
  const columns = Math.max(0, ...grid.map((row) => row.length));
  return grid.map((row) =>
    Array.from(
      { length: columns },
      (_, c) => row[c] || { lines: [], header: false, align: "left" },
    ),
  );
}

/**
 * @param {Element} root
 * @param {(DiagramImage | null)[]} [diagrams] Images by `data-export-diagram`.
 * @returns {ExportBlock[]}
 */
export function collectExportBlocks(root, diagrams = []) {
  /** @type {ExportBlock[]} */
  const blocks = [];
  let inline = "";
  /** List bullet or number waiting for the item's first text. */
  let marker = "";

  /** @param {number} indent @param {number} [level] Heading level, if any. */
  const flush = (indent, level = 0) => {
    const text = collapse(inline);
    inline = "";
    if (!text) return false;
    const full = marker + text;
    marker = "";
    blocks.push(
      level
        ? { kind: "heading", text: full, level, indent }
        : { kind: "text", text: full, indent },
    );
    return true;
  };

  /** End the current text, giving an unused marker a line of its own. */
  const startBlock = (indent) => {
    flush(indent);
    if (marker) blocks.push({ kind: "text", text: marker.trim(), indent });
    marker = "";
  };

  /** @param {string} text @param {number} indent */
  const pushCode = (text, indent) => {
    for (const line of text.replace(/\n$/, "").split("\n")) {
      blocks.push({ kind: "code", text: line, indent });
    }
  };

  /** @param {Element} el @param {number} indent */
  const pushDiagram = (el, indent) => {
    startBlock(indent);
    const svg = el.querySelector("svg");
    if (!svg) {
      // Not rendered (for example a syntax error): keep the source readable.
      pushCode((el.textContent || "").trim(), indent);
      return;
    }
    const alt = diagramLabel(svg);
    const image = diagrams[Number(el.getAttribute("data-export-diagram"))];
    blocks.push(
      image
        ? { kind: "image", image, alt, indent }
        : { kind: "text", text: `[${alt}]`, indent },
    );
  };

  /** @param {Element} list @param {number} indent */
  const walkList = (list, indent) => {
    const ordered = list.tagName === "OL";
    let number = ordered ? /** @type {HTMLOListElement} */ (list).start : 0;
    for (const child of list.childNodes) {
      if (/** @type {Element} */ (child).tagName !== "LI") {
        walk(child, indent);
        continue;
      }
      startBlock(indent);
      const item = /** @type {Element} */ (child);
      if (ordered) marker = `${number++}. `;
      // A task's checkbox takes the place of its bullet.
      else if (!item.classList.contains("task-list-item")) marker = "• ";
      walkChildren(item, indent);
      startBlock(indent);
    }
  };

  /** @param {Node} node @param {number} indent */
  const walkChildren = (node, indent) => {
    for (const child of node.childNodes) walk(child, indent);
  };

  /** @param {Node} node @param {number} indent */
  const walk = (node, indent) => {
    if (node.nodeType === 3) {
      inline += node.textContent || "";
      return;
    }
    if (node.nodeType !== 1) return;
    const el = /** @type {HTMLElement} */ (node);
    const tag = el.tagName.toUpperCase();
    if (tag === "SCRIPT" || tag === "STYLE") return;
    // "Back to reference" arrows only make sense as links.
    if (el.classList.contains("footnote-backref")) return;
    if (el.classList.contains("task-list-item-checkbox")) {
      inline += el.getAttribute("aria-checked") === "true" ? "☑ " : "☐ ";
    } else if (el.classList.contains("mermaid")) {
      pushDiagram(el, indent);
    } else if (/^H[1-6]$/.test(tag)) {
      flush(indent);
      walkChildren(el, indent);
      flush(indent, Number(tag[1]));
    } else if (tag === "PRE") {
      startBlock(indent);
      pushCode(el.textContent || "", indent);
    } else if (tag === "HR") {
      startBlock(indent);
      blocks.push({ kind: "rule", indent });
    } else if (tag === "TABLE") {
      startBlock(indent);
      const rows = tableGrid(/** @type {HTMLTableElement} */ (el));
      if (!rows[0]?.length) return;
      if (rows[0].length <= MAX_TABLE_COLUMNS) {
        blocks.push({ kind: "table", rows, indent });
      } else {
        for (const text of tableLines(rows)) {
          blocks.push({ kind: "text", text, indent });
        }
      }
    } else if (tag === "IMG") {
      inline += `[Image: ${el.getAttribute("alt") || "image"}]`;
    } else if (tag === "BR") {
      if (!flush(indent)) blocks.push({ kind: "text", text: "", indent });
    } else if (BLOCK_TAGS.has(tag)) {
      const inner = indent + (INDENT_TAGS.has(tag) ? 1 : 0);
      flush(indent);
      if (tag === "UL" || tag === "OL") {
        startBlock(indent);
        walkList(el, inner);
      } else {
        walkChildren(el, inner);
      }
      flush(inner);
    } else {
      walkChildren(el, indent);
    }
  };

  walkChildren(root, 0);
  flush(0);
  return blocks;
}
