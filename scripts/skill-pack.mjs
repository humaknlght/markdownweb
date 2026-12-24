/**
 * Pack the review-markdown Agent Skill for download and CLI install.
 */

import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { crc32 } from "node:zlib";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

export const SKILL_NAME = "review-markdown";
export const SKILL_ZIP_NAME = `${SKILL_NAME}.zip`;
export const SKILL_PUBLIC_DIR = `skills/${SKILL_NAME}`;
export const SKILL_ZIP_PUBLIC_PATH = `skills/${SKILL_ZIP_NAME}`;
export const SKILL_ZIP_SHA256_PUBLIC_PATH = `${SKILL_ZIP_PUBLIC_PATH}.sha256`;

export function skillSourceDir() {
  return path.join(repoRoot, "skills", SKILL_NAME);
}

/**
 * @param {string} dir
 * @param {string} [prefix]
 * @returns {Promise<string[]>}
 */
async function listFiles(dir, prefix = "") {
  const entries = await readdir(dir, { withFileTypes: true });
  /** @type {string[]} */
  const files = [];
  for (const entry of entries) {
    if (entry.name === ".DS_Store") continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listFiles(abs, rel)));
    } else if (entry.isFile()) {
      files.push(rel);
    }
  }
  return files.sort();
}

/**
 * @returns {Promise<{ name: string, data: Buffer }[]>}
 */
export async function readSkillFiles() {
  const root = skillSourceDir();
  const rels = await listFiles(root);
  if (!rels.includes("SKILL.md")) {
    throw new Error(`Missing ${SKILL_PUBLIC_DIR}/SKILL.md`);
  }
  const files = [];
  for (const rel of rels) {
    files.push({
      name: `${SKILL_NAME}/${rel}`,
      data: await readFile(path.join(root, rel)),
    });
  }
  return files;
}

/**
 * Uncompressed ZIP (store) so the pack has no extra dependencies.
 * @param {{ name: string, data: Buffer }[]} files
 * @returns {Buffer}
 */
export function buildStoreZip(files) {
  /** @type {Buffer[]} */
  const locals = [];
  /** @type {Buffer[]} */
  const centrals = [];
  let offset = 0;

  for (const file of files) {
    const name = Buffer.from(file.name, "utf8");
    const data = file.data;
    const crc = crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const localFull = Buffer.concat([local, name, data]);
    locals.push(localFull);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([central, name]));
    offset += localFull.length;
  }

  const centralDir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralDir.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralDir, end]);
}

export async function buildSkillZip() {
  return buildStoreZip(await readSkillFiles());
}

/** @param {Buffer} zip */
export function skillZipSha256(zip) {
  return createHash("sha256").update(zip).digest("hex");
}

export async function skillFileSha256(relPath) {
  const data = await readFile(path.join(skillSourceDir(), relPath));
  return createHash("sha256").update(data).digest("hex");
}

/**
 * Copy the skill folder and zip into a serve/build directory.
 * @param {string} destDir
 */
export async function copySkillPackTo(destDir) {
  const files = await readSkillFiles();
  for (const file of files) {
    const outPath = path.join(destDir, "skills", file.name);
    await mkdir(path.dirname(outPath), { recursive: true });
    await writeFile(outPath, file.data);
  }
  const zip = buildStoreZip(files);
  const zipPath = path.join(destDir, SKILL_ZIP_PUBLIC_PATH);
  const shaPath = path.join(destDir, SKILL_ZIP_SHA256_PUBLIC_PATH);
  await mkdir(path.dirname(zipPath), { recursive: true });
  await writeFile(zipPath, zip);
  await writeFile(shaPath, `${skillZipSha256(zip)}\n`);
  return {
    zipPath,
    shaPath,
    sha256: skillZipSha256(zip),
    bytes: zip.length,
    files: files.length,
  };
}

/**
 * Resolve a public skill URL path to a source file, or null if it is not a skill asset.
 * @param {string} urlPath pathname such as /skills/review-markdown/SKILL.md
 * @returns {Promise<string | null>}
 */
export async function resolveSkillSourceFile(urlPath) {
  const clean = urlPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!clean.startsWith(`${SKILL_PUBLIC_DIR}/`)) return null;
  const rel = clean.slice(SKILL_PUBLIC_DIR.length + 1);
  if (!rel || rel.includes("..")) return null;
  const abs = path.join(skillSourceDir(), rel);
  const root = skillSourceDir();
  const resolved = path.resolve(abs);
  if (!resolved.startsWith(root + path.sep) && resolved !== root) return null;
  try {
    const st = await stat(resolved);
    return st.isFile() ? resolved : null;
  } catch {
    return null;
  }
}
