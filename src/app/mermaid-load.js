/** Load the Mermaid host module once. The Link header starts the download. */

/** @type {Promise<typeof import("./mermaid/host.js")> | null} */
let mermaidHostPromise = null;
/** @type {typeof import("./mermaid/host.js") | null} */
let mermaidHost = null;

export function loadMermaidHost() {
  mermaidHostPromise ??= import("./mermaid/host.js").then((mod) => {
    mermaidHost = mod;
    return mod;
  });
  return mermaidHostPromise;
}

/** Host module if it has already finished loading. */
export function loadedMermaidHost() {
  return mermaidHost;
}

/** True when Markdown source contains a Mermaid fence. */
export function sourceHasMermaid(source) {
  return /(?:```|~~~)\s*mermaid\b/i.test(source || "");
}
