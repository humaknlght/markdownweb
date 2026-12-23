/**
 * Copy phonon-tts into dist/vendor so COEP pages can start its module Worker
 * same-origin (cross-origin CDN workers are blocked under require-corp).
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

export const PHONON_PACKAGE_DIR = path.join(root, "node_modules", "phonon-tts");
export const PHONON_VENDOR_REL = "vendor/phonon-tts";

/**
 * @param {string} destRoot Destination directory (usually dist/)
 */
export async function copyPhononVendor(destRoot) {
  const dest = path.join(destRoot, "vendor", "phonon-tts");
  await fs.access(PHONON_PACKAGE_DIR);
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.cp(PHONON_PACKAGE_DIR, dest, {
    recursive: true,
    force: true,
    // Skip bulky docs; keep JS/wasm and license notices the package ships.
    filter: (src) => {
      const base = path.basename(src);
      if (base === "README.md" || base === "THIRD_PARTY_LICENSES.md")
        return false;
      if (base.endsWith(".d.ts")) return false;
      return true;
    },
  });
  return dest;
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const destRoot = path.resolve(process.argv[2] || path.join(root, "dist"));
  const dest = await copyPhononVendor(destRoot);
  console.log(`Copied phonon-tts → ${path.relative(root, dest)}`);
}
