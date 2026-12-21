import { copyText } from "./open-export.js";

const SKILL_ZIP_PATH = "./skills/review-markdown.zip";

const installSkillBtn = document.getElementById("install-skill-btn");
const installSkillDialog = document.getElementById("install-skill-dialog");
const installSkillCommand = document.getElementById("install-skill-command");
const installSkillCopyBtn = document.getElementById("install-skill-copy-btn");
const installSkillDownloadBtn = document.getElementById(
  "install-skill-download-btn",
);

export function skillInstallCommand(origin = window.location.origin) {
  const base = String(origin || "").replace(/\/+$/, "");
  return `npx skills add ${base}/skills/review-markdown.zip -g`;
}

function fillSkillInstallDialog() {
  if (installSkillCommand) {
    installSkillCommand.textContent = skillInstallCommand();
  }
  if (installSkillDownloadBtn instanceof HTMLAnchorElement) {
    installSkillDownloadBtn.href = SKILL_ZIP_PATH;
  }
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
