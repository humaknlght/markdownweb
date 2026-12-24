/**
 * Keep hooks used by the lazy Files host on the shared bag.
 * Production mangling rewrites `hooks.name` call sites and drops
 * `hooks.name = name` registrations, so the Files chunk cannot rely on those.
 */

import { showDiffPreviewPane } from "./diff-preview.js";
import { canReloadDocument, updateSaveButton } from "./document-chrome.js";
import {
  bindCurrentDriveFile,
  bindCurrentFile,
  bindCurrentGistFile,
  clearCurrentFileBinding,
  clearCurrentFileRevision,
  confirmDiscardIfDirty,
  confirmOverwriteIfRemoteChanged,
  isDirty,
  markCleanFromEditor,
  markDirtyBaseline,
  moveSavedSnapshot,
  readPersistedCurrentFileRevision,
  setCurrentFileRevision,
} from "./document-model.js";
import { currentDocKey, gistEntryId, persistDraft } from "./draft-storage.js";
import { getMarkdownSource, setEditorValue } from "./editor.js";
import { pushHistory } from "./history-push.js";
import { hooks } from "./hooks.js";
import { copyText } from "./open-export.js";
import { syncPreviewFrameDrawerGesture } from "./preview-frame.js";
import { renderMarkdown } from "./render-markdown.js";
import { isStackedLayout } from "./splitter.js";
import { invalidateCaretLineCache } from "./sync-scroll-caret.js";
import {
  beginRenderLoading,
  clearPreviewContent,
  endRenderLoading,
  setContentExternal,
  showToast,
  stashPreExternalState,
} from "./ui-feedback.js";
import { setView } from "./view-present.js";

Object.assign(hooks, {
  beginRenderLoading,
  bindCurrentDriveFile,
  bindCurrentFile,
  bindCurrentGistFile,
  canReloadDocument,
  clearCurrentFileBinding,
  clearCurrentFileRevision,
  clearPreviewContent,
  confirmDiscardIfDirty,
  confirmOverwriteIfRemoteChanged,
  copyText,
  currentDocKey,
  endRenderLoading,
  getMarkdownSource,
  gistEntryId,
  invalidateCaretLineCache,
  isDirty,
  isStackedLayout,
  markCleanFromEditor,
  markDirtyBaseline,
  moveSavedSnapshot,
  persistDraft,
  pushHistory,
  readPersistedCurrentFileRevision,
  renderMarkdown,
  setContentExternal,
  setCurrentFileRevision,
  setEditorValue,
  setView,
  showDiffPreviewPane,
  showToast,
  stashPreExternalState,
  syncPreviewFrameDrawerGesture,
  updateSaveButton,
});
