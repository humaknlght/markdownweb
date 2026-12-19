import { hooks } from "./hooks.js";
import { historyBtn, historyMenu, state } from "./state.js";
import { formatRelativeTime } from "./vendor-deps.js";

export function renderHistoryMenu() {
  const entries = hooks.loadHistoryIndexEntries();
  historyMenu.replaceChildren();

  if (!entries.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "No history yet";
    historyMenu.appendChild(empty);
    return;
  }

  entries.forEach((entry, index) => {
    const li = document.createElement("div");
    li.className = "history-item";

    const title = document.createElement("span");
    title.className = "item-title";
    title.textContent = entry.title || "Untitled";

    const meta = document.createElement("span");
    meta.className = "item-meta";
    meta.textContent = formatRelativeTime(entry.savedAt);

    const info = document.createElement("div");
    info.className = "history-item-info";
    info.append(title, meta);

    const actions = document.createElement("div");
    actions.className = "history-item-actions";

    const restoreBtn = document.createElement("button");
    restoreBtn.type = "button";
    restoreBtn.className = "history-item-restore";
    restoreBtn.setAttribute("role", "option");
    restoreBtn.textContent = "Restore";
    restoreBtn.title = `Restore “${entry.title || "Untitled"}”`;
    restoreBtn.addEventListener("click", () => {
      void restoreHistoryEntry(index);
    });

    const compareBtn = document.createElement("button");
    compareBtn.type = "button";
    compareBtn.className = "history-item-compare";
    compareBtn.setAttribute("role", "option");
    compareBtn.textContent = "Compare";
    compareBtn.title = `Compare “${entry.title || "Untitled"}” with the current document`;
    compareBtn.addEventListener("click", () => {
      void compareHistoryEntry(index);
    });

    actions.append(restoreBtn, compareBtn);
    li.append(info, actions);
    historyMenu.appendChild(li);
  });
}

export async function restoreHistoryEntry(index) {
  if (!hooks.confirmDiscardIfDirty()) return;
  const content = await hooks.materializeHistoryEntry(index);
  if (content == null) {
    hooks.showToast("Could not restore history item");
    return;
  }
  hooks.clearDiffPreviewPane?.({ restoreMarkdown: false });
  hooks.setEditorValue(content);
  state.lastHistoryContent = content;
  await hooks.persistDraft(content);
  hooks.renderMarkdown(content);
  hooks.clearCurrentFileBinding();
  // History is not a disk/URL baseline — stay dirty until save.
  hooks.markDirtyBaseline();
  hooks.setContentExternal(false);
  closeHistory();
  hooks.showToast("Restored from history");
}

export async function compareHistoryEntry(index) {
  const entries = hooks.loadHistoryIndexEntries();
  const entry = entries[index];
  const content = await hooks.materializeHistoryEntry(index);
  if (content == null) {
    hooks.showToast("Could not compare history item");
    return;
  }
  const current = hooks.getMarkdownSource();
  const title = entry?.title || "Untitled";
  const subtitle = entry?.savedAt ? formatRelativeTime(entry.savedAt) : "";
  // Older snapshot is the before text; the live document is the after text.
  hooks.showDiffPreviewPane(content, current, {
    ariaLabel: `History comparison: ${title}`,
    mode: "history",
    title,
    subtitle,
  });
  closeHistory();
  hooks.showToast(`Comparing “${title}”`);
}

export function openHistory() {
  renderHistoryMenu();
  historyMenu.hidden = false;
  historyBtn.setAttribute("aria-expanded", "true");
}

export function closeHistory() {
  historyMenu.hidden = true;
  historyBtn.setAttribute("aria-expanded", "false");
}

export function toggleHistory() {
  if (historyMenu.hidden) openHistory();
  else closeHistory();
}

hooks.renderHistoryMenu = renderHistoryMenu;
hooks.restoreHistoryEntry = restoreHistoryEntry;
hooks.compareHistoryEntry = compareHistoryEntry;
hooks.openHistory = openHistory;
hooks.closeHistory = closeHistory;
hooks.toggleHistory = toggleHistory;
