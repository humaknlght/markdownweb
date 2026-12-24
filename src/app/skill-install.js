import { copyText } from "./open-export.js";

const SKILL_ZIP_PATH = "./skills/review-markdown.zip";
const SKILL_ZIP_SHA256_PATH = "./skills/review-markdown.zip.sha256";

const installSkillBtn = document.getElementById("install-skill-btn");
const installSkillDialog = document.getElementById("install-skill-dialog");
const installSkillCommand = document.getElementById("install-skill-command");
const installSkillCopyBtn = document.getElementById("install-skill-copy-btn");
const installSkillHash = document.getElementById("install-skill-hash");
const installSkillDownloadBtn = document.getElementById(
  "install-skill-download-btn",
);

export function skillInstallCommand(origin = window.location.origin) {
  const base = String(origin || "").replace(/\/+$/, "");
  return `npx skills add ${base}/skills/review-markdown.zip -g`;
}

async function fillSkillInstallHash() {
  if (!installSkillHash) return;
  installSkillHash.textContent = "SHA-256 unavailable";
  try {
    const response = await fetch(SKILL_ZIP_SHA256_PATH, { cache: "no-store" });
    if (!response.ok) return;
    const hash = (await response.text()).trim();
    if (/^[a-f0-9]{64}$/.test(hash)) {
      installSkillHash.textContent = `SHA-256 ${hash}`;
    }
  } catch {
    // Keep the unavailable label when the hash file cannot be read.
  }
}

function fillSkillInstallDialog() {
  if (installSkillCommand) {
    installSkillCommand.textContent = skillInstallCommand();
  }
  if (installSkillDownloadBtn instanceof HTMLAnchorElement) {
    installSkillDownloadBtn.href = SKILL_ZIP_PATH;
  }
  void fillSkillInstallHash();
}

export function openSkillInstallDialog() {
  if (!(installSkillDialog instanceof HTMLDialogElement)) return;
  fillSkillInstallDialog();
  if (!installSkillDialog.open) installSkillDialog.showModal();
}

let copyResetTimer = 0;

function markCommandCopied() {
  if (!(installSkillCopyBtn instanceof HTMLButtonElement)) return;
  installSkillCopyBtn.textContent = "Copied";
  window.clearTimeout(copyResetTimer);
  copyResetTimer = window.setTimeout(() => {
    if (installSkillCopyBtn instanceof HTMLButtonElement) {
      installSkillCopyBtn.textContent = "Copy";
    }
  }, 1800);
}

export function setupSkillInstall() {
  installSkillBtn?.addEventListener("click", () => {
    openSkillInstallDialog();
  });
  installSkillCopyBtn?.addEventListener("click", () => {
    const command =
      installSkillCommand?.textContent?.trim() || skillInstallCommand();
    void copyText(command, "Install command copied").then(markCommandCopied);
  });
}

setupSkillInstall();
