/**
 * Blob module entry for Phonon under Trusted Types.
 * Chromium rejects `new Worker(httpsUrl, { type: "module" })` when the
 * document has `require-trusted-types-for 'script'` (construct succeeds, then
 * an empty error). Importing the vendor worker from a `blob:` entry works.
 */

/** Module source for the blob: worker entry (absolute vendor worker URL). */
export function phononWorkerBootstrapSource(workerHref) {
  return `import ${JSON.stringify(workerHref)};\n`;
}
