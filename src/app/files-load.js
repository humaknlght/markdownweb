/** Load the Files/Drive/Gist host once. The Link header starts the download. */

/** @type {Promise<typeof import("./files/host.js")> | null} */
let filesHostPromise = null;
/** @type {typeof import("./files/host.js") | null} */
let filesHost = null;

export function loadFilesHost() {
  filesHostPromise ??= import("./files/host.js").then((mod) => {
    filesHost = mod;
    return mod;
  });
  return filesHostPromise;
}

/** Host module if it has already finished loading. */
export function loadedFilesHost() {
  return filesHost;
}
