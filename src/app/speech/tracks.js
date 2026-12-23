import { hooks } from "../hooks.js";
import { preview, state } from "../state.js";
import { chunkSpeechTextWithHeadings } from "../vendor-deps.js";

export function buildPreviewSpeechMap() {
  const nodes = [];
  let text = "";
  // Preview lives in a sandboxed iframe — walk with that document's TreeWalker.
  const doc = preview?.ownerDocument;
  if (!preview || !doc) return { text: "", nodes };
  const walker = doc.createTreeWalker(preview, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (parent.closest("script, style, .mermaid, .line-num"))
        return NodeFilter.FILTER_REJECT;
      // Skip fold chrome (▼) and bodies hidden by section collapse.
      if (parent.closest(".md-section-toggle, .md-section-folded")) {
        return NodeFilter.FILTER_REJECT;
      }
      if (!node.data) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  let node = walker.nextNode();
  while (node) {
    nodes.push({
      node,
      start: text.length,
      end: text.length + node.data.length,
    });
    text += node.data;
    node = walker.nextNode();
  }

  return { text, nodes };
}

function headingElementForSpeechNode(node) {
  return node.parentElement?.closest("h1, h2, h3, h4, h5, h6") ?? null;
}

/** Heading ranges in `map.text` coordinates, optionally clipped to a slice. */
export function headingSpeechRanges(map, sliceStart = 0, sliceEnd = Infinity) {
  if (!map?.nodes?.length) return [];
  const endLimit = Number.isFinite(sliceEnd) ? sliceEnd : map.text.length;
  const ranges = [];
  let current = null;

  for (const entry of map.nodes) {
    if (entry.end <= sliceStart || entry.start >= endLimit) continue;
    const heading = headingElementForSpeechNode(entry.node);
    const start = Math.max(entry.start, sliceStart) - sliceStart;
    const end = Math.min(entry.end, endLimit) - sliceStart;
    if (heading) {
      if (current && current.el === heading) {
        current.end = end;
      } else {
        if (current) ranges.push({ start: current.start, end: current.end });
        current = { el: heading, start, end };
      }
    } else if (current) {
      ranges.push({ start: current.start, end: current.end });
      current = null;
    }
  }
  if (current) ranges.push({ start: current.start, end: current.end });
  return ranges;
}

function mapSpeechChunks(chunks, offset = 0) {
  return chunks.map((chunk) => ({
    text: chunk.text,
    start: chunk.start + offset,
    ...(chunk.endSentence ? { endSentence: true } : {}),
  }));
}

export function speechOffsetsForSection(map, sectionNodes) {
  if (!map?.nodes?.length || !sectionNodes?.length) return null;
  let start = Infinity;
  let end = -1;
  for (const entry of map.nodes) {
    const parent = entry.node.parentElement;
    if (!parent) continue;
    if (
      !sectionNodes.some(
        (section) => section === parent || section.contains(parent),
      )
    ) {
      continue;
    }
    start = Math.min(start, entry.start);
    end = Math.max(end, entry.end);
  }
  if (!Number.isFinite(start) || end <= start) return null;
  return { start, end };
}

export function speechSectionTitle(sectionNodes, index) {
  for (const node of sectionNodes) {
    if (!/^H[1-6]$/.test(node.tagName)) continue;
    const title = hooks.headingTitleText(node);
    if (title) return title.slice(0, 120);
  }
  if (index === 0) return state.currentFileName || "Introduction";
  return `Section ${index + 1}`;
}

export function buildSpeechTracks() {
  hooks.buildPresentSections();
  state.speechMap = buildPreviewSpeechMap();

  if (state.speechMap.text?.trim() && state.presentSections.length) {
    const tracks = [];
    for (let i = 0; i < state.presentSections.length; i++) {
      const offsets = speechOffsetsForSection(
        state.speechMap,
        state.presentSections[i],
      );
      if (!offsets) continue;
      const text = state.speechMap.text.slice(offsets.start, offsets.end);
      if (!text.trim()) continue;
      const chunks = mapSpeechChunks(
        chunkSpeechTextWithHeadings(
          text,
          headingSpeechRanges(state.speechMap, offsets.start, offsets.end),
        ),
        offsets.start,
      );
      if (!chunks.length) continue;
      tracks.push({
        title: speechSectionTitle(state.presentSections[i], i),
        sectionIndex: i,
        start: offsets.start,
        end: offsets.end,
        chunks,
      });
    }
    if (tracks.length) return tracks;
  }

  const text = state.speechMap.text?.trim()
    ? state.speechMap.text
    : (hooks.getMarkdownSource() || "").trim();
  if (!text) {
    state.speechMap = null;
    return [];
  }
  if (!state.speechMap.text?.trim()) state.speechMap = null;

  return [
    {
      title: state.currentFileName || "Markdown Editor",
      sectionIndex: 0,
      start: 0,
      end: text.length,
      chunks: state.speechMap?.nodes?.length
        ? mapSpeechChunks(
            chunkSpeechTextWithHeadings(
              text,
              headingSpeechRanges(state.speechMap),
            ),
          )
        : mapSpeechChunks(chunkSpeechTextWithHeadings(text)),
    },
  ];
}

hooks.buildPreviewSpeechMap = buildPreviewSpeechMap;
hooks.speechOffsetsForSection = speechOffsetsForSection;
hooks.speechSectionTitle = speechSectionTitle;
hooks.buildSpeechTracks = buildSpeechTracks;
