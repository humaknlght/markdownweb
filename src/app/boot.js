import { MERMAID_LOOKS, STORAGE_KEYS, THEMES, WIDTHS } from "./constants.js";
import { loadFilesHost } from "./files-load.js";
import { warmCommonHljsLanguages } from "./hljs-setup.js";
import { hooks } from "./hooks.js";
import { loadMermaidHost } from "./mermaid-load.js";
import { panes, state } from "./state.js";
import { getTip, probeHistoryIdb, setDraft } from "./vendor-deps.js";

export async function init() {
  try {
    await bootEditor();
  } finally {
    // is-booting drops before the draft restore. This is the "restore finished" signal.
    document.documentElement.dataset.boot = "ready";
    warmCommonHljsLanguages();
    // Overlap Mermaid sandbox boot with idle time so the first diagram-heavy
    // file open does not wait on a cold OOPIF + blob ESM graph.
    void loadMermaidHost().then((mermaid) => mermaid.warmMermaidSandbox());
  }
}

async function bootEditor() {
  const editorEpochAtBoot = state.editorInputEpoch;
  // Files host binds drop targets on the preview frame and restores the drawer.
  const files = await loadFilesHost();
  // Preview article lives inside a sandboxed iframe; bind it before any paint/UI.
  hooks.initPreviewFrame();

  state.guideSession = hooks.hasGuideUrlFlag();
  const shareState = await hooks.getShareState();
  const fromUrl = shareState.markdown;
  let seededFromGuide = false;

  if (shareState.theme) {
    hooks.setTheme(shareState.theme, { persist: false });
  } else {
    const savedTheme = localStorage.getItem(STORAGE_KEYS.theme);
    if (savedTheme && THEMES.includes(savedTheme)) {
      hooks.setTheme(savedTheme);
    } else {
      hooks.setTheme(hooks.preferredGithubTheme(), { persist: false });
      const media = window.matchMedia("(prefers-color-scheme: dark)");
      const onSchemeChange = () => {
        if (!localStorage.getItem(STORAGE_KEYS.theme)) {
          hooks.setTheme(hooks.preferredGithubTheme(), { persist: false });
          hooks.renderMarkdown(hooks.getMarkdownSource());
        }
      };
      if (typeof media.addEventListener === "function") {
        media.addEventListener("change", onSchemeChange);
      } else if (typeof media.addListener === "function") {
        media.addListener(onSchemeChange);
      }
    }
  }

  const savedWidth = localStorage.getItem(STORAGE_KEYS.width);
  hooks.setPreviewWidth(WIDTHS.includes(savedWidth) ? savedWidth : "readable", {
    persist: false,
  });
  const savedMermaidLook = localStorage.getItem(STORAGE_KEYS.mermaidLook);
  hooks.setMermaidLook(
    MERMAID_LOOKS.includes(savedMermaidLook) ? savedMermaidLook : "classic",
    {
      persist: false,
      rerender: false,
    },
  );
  hooks.applyCollapseState();
  hooks.setupSplitter();
  // Head boot already revealed the shell; commit JS layout without animating
  // from the default 50/50 if is-booting somehow remained.
  void getComputedStyle(panes).gridTemplateColumns;
  document.documentElement.classList.remove("is-booting");
  files.setupDragAndDrop();
  hooks.setupPwa();
  await files.loadGoogleDriveConfig();
  state.driveConfigured = files.googleDriveEnabled();
  await files.loadGithubGistConfig();
  state.gistConfigured = files.githubGistEnabled();
  if (files.clearSharedGithubTokenOnce()) {
    hooks.showToast(
      "GitHub token cleared after a security update — connect again when needed.",
    );
  }
  files.setupFilesDrawer();
  hooks.setupDocOutline();
  const mermaid = await loadMermaidHost();
  mermaid.setupMermaidZoom();
  hooks.setupStorageSync();
  state.historyIdbReady = await probeHistoryIdb();
  if (state.historyIdbReady) {
    await hooks.migrateHistoryIfNeeded();
    await hooks.hydrateHistoryIndexFromIdb();
  }
  // Sequential: file binding restore reads rootDirHandle set by directory restore.
  // Drive tree refresh waits until after local restore so both cannot race into #files-tree.
  await files.restoreFilesDirectoryOnLoad();
  if (state.guideSession) {
    // Help-preview tabs must not adopt the other tab's open file.
    hooks.clearCurrentFileBinding();
  } else {
    await files.restoreCurrentFileBindingOnLoad();
  }
  if (state.driveConfigured) {
    // Token is memory-only; refresh always needs Unlock (PRF) or Connect.
    state.driveConnected = await files.tryRestoreDriveAccessToken();
    files.updateFilesChrome();
  }
  if (state.gistConfigured) {
    state.gistConnected = await files.tryRestoreGistAccessToken();
    files.updateFilesChrome();
  }
  if (
    state.driveConfigured &&
    state.driveConnected &&
    files.isDriveFilesSource()
  ) {
    await files.refreshDriveTree();
  }
  if (
    state.gistConfigured &&
    state.gistConnected &&
    files.isGistFilesSource()
  ) {
    await files.refreshGistTree();
  }

  const savedSyncScroll = localStorage.getItem(STORAGE_KEYS.syncScroll) === "1";
  hooks.setSyncScroll(savedSyncScroll, { persist: false });
  const savedLineWrap = localStorage.getItem(STORAGE_KEYS.lineWrap);
  hooks.setLineWrap(savedLineWrap == null ? true : savedLineWrap === "1", {
    persist: false,
  });

  // URL markdown that matches our own draft/tip is local residue (e.g. an old
  // view-sync that wrote mdz), not untrusted external content.
  let urlIsExternal = fromUrl != null;
  if (fromUrl != null && !state.guideSession) {
    const storedDraft = await hooks.loadStoredDraftContent();
    const tip = state.historyIdbReady ? await getTip() : null;
    const matchesLocal =
      storedDraft === fromUrl ||
      (storedDraft == null && tip?.content === fromUrl);
    if (matchesLocal) {
      urlIsExternal = false;
      state.pendingExternalFromUrl = false;
      const content = storedDraft ?? fromUrl;
      await hooks.persistDraft(content);
      hooks.setEditorValue(content);
      state.lastHistoryContent = content;
      hooks.setContentExternal(false);
      hooks.clearShareMarkdownFromUrl();
    } else {
      hooks.stashPreExternalState(storedDraft ?? "");
      state.pendingExternalFromUrl = true;
      hooks.setEditorValue(fromUrl);
      state.lastHistoryContent = "";
      hooks.setContentExternal(true);
      hooks.bindCurrentUrlDocument();
    }
  } else if (state.guideSession) {
    // Dedicated help tab: load GUIDE as trusted preview; do not touch drafts.
    urlIsExternal = false;
    state.pendingExternalFromUrl = false;
    const guide = await hooks.getDefaultGuide();
    seededFromGuide = Boolean(guide);
    hooks.setEditorValue(guide ?? "");
    state.lastHistoryContent = guide ?? "";
    hooks.setContentExternal(false);
  } else {
    // Prefill Open dialog for #url= / ?url= — never auto-fetch (user must confirm).
    await hooks.tryOpenUrlFromLocation();
    state.pendingExternalFromUrl = false;
    // Prefer IndexedDB draft for this doc; fall back to localStorage mirror; seed GUIDE once.
    let draft = await hooks.loadStoredDraftContent();
    if (draft == null && hooks.currentDocKey() !== "untitled") {
      // Upgrade from pre-scoped single draft (migrated to "untitled").
      const legacy = await hooks.loadStoredDraftContent("untitled");
      if (legacy != null) {
        draft = legacy;
        if (state.historyIdbReady)
          await setDraft(legacy, hooks.currentDocKey());
      }
    }
    if (draft == null && state.editorInputEpoch === editorEpochAtBoot) {
      draft = await hooks.getDefaultGuide();
      seededFromGuide =
        state.editorInputEpoch === editorEpochAtBoot && Boolean(draft);
    }
    // A fill during the IndexedDB / GUIDE await must win. Applying the restored
    // draft afterwards puts the GUIDE heading back over the text just entered.
    if (state.editorInputEpoch === editorEpochAtBoot) {
      await hooks.persistDraft(draft ?? "");
    }
    if (state.editorInputEpoch !== editorEpochAtBoot) {
      seededFromGuide = false;
      await hooks.persistDraft(hooks.getMarkdownSource());
    } else {
      hooks.setEditorValue(draft ?? "");
      state.lastHistoryContent = draft ?? "";
      hooks.setContentExternal(false);
    }
  }

  // Dirty = editor differs from last disk save or accepted URL baseline.
  // Draft auto-save alone never marks clean.
  try {
    if (state.guideSession) {
      // Ephemeral help tab — keep clean without writing saved snapshots.
      state.savedSnapshot = hooks.getMarkdownSource();
      hooks.updateSaveButton();
    } else if (state.pendingExternalFromUrl) {
      // Keep prior savedSnapshot from stash path; Accept will mark clean.
      hooks.updateSaveButton();
    } else if (state.currentFileHandle) {
      let storedSnapshot = hooks.readSavedSnapshot(hooks.currentDocKey());
      if (
        storedSnapshot == null &&
        state.currentFileName &&
        hooks.currentDocKey() !== "untitled"
      ) {
        const legacySnap = hooks.readSavedSnapshot("untitled");
        if (legacySnap != null) {
          storedSnapshot = legacySnap;
          hooks.writeSavedSnapshot(hooks.currentDocKey(), legacySnap);
        }
      }
      if (storedSnapshot != null) {
        state.savedSnapshot = storedSnapshot;
        hooks.updateSaveButton();
      } else {
        // Bound file with no snapshot yet — treat current text as matching disk.
        hooks.markCleanFromEditor();
      }
    } else {
      // Untitled: dirty until disk save — except the default GUIDE seed, which is
      // starter reading material, not a document the user needs to write out.
      if (seededFromGuide) {
        state.savedSnapshot = hooks.getMarkdownSource();
        hooks.writeSavedSnapshot(hooks.currentDocKey(), state.savedSnapshot);
        hooks.updateSaveButton();
      } else {
        const storedSnapshot = hooks.readSavedSnapshot(hooks.currentDocKey());
        if (storedSnapshot != null) {
          state.savedSnapshot = storedSnapshot;
          hooks.updateSaveButton();
        } else {
          // One-time recognition of a persisted GUIDE draft (no snapshot yet).
          const source = hooks.getMarkdownSource();
          if (!source) {
            hooks.markDirtyBaseline();
            hooks.writeSavedSnapshot(hooks.currentDocKey(), "");
          } else {
            const guide = await hooks.getDefaultGuide();
            if (guide && source === guide) {
              state.savedSnapshot = guide;
              hooks.writeSavedSnapshot(hooks.currentDocKey(), guide);
              hooks.updateSaveButton();
            } else {
              hooks.markDirtyBaseline();
              // Persist empty baseline so we do not re-fetch GUIDE on every boot.
              hooks.writeSavedSnapshot(hooks.currentDocKey(), "");
            }
          }
        }
      }
    }
  } catch {
    hooks.markDirtyBaseline();
  }

  const initialView = urlIsExternal
    ? "edit"
    : shareState.view || (state.guideSession ? "reader" : "edit");
  hooks.setView(initialView, {
    syncUrl: fromUrl != null || state.guideSession,
  });

  // After draft/URL load so a launched file overwrites the restored editor.
  files.setupFileHandling();

  // Shell was revealed after sync layout; render after draft restore so large
  // docs do not block first paint — preview shows a delayed spinner if needed.
  void hooks.renderMarkdown(hooks.getMarkdownSource());

  hooks.setupEditorGutters?.();
  hooks.setupBootListeners();
}

hooks.init = init;
