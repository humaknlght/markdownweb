import { SPEECH_HIGHLIGHT, STORAGE_KEYS } from "../constants.js";
import { hooks } from "../hooks.js";
import {
  preview,
  speechSupported,
  state,
  voiceMenu,
  voiceMenuBtn,
} from "../state.js";
import {
  listVoicesFromList,
  voiceKey,
  voiceQualityScore,
} from "../vendor-deps.js";
import { bindPhononHost } from "./phonon-host.js";
import { loadPhononApp } from "./phonon-load.js";
import {
  isPhononVoice,
  PHONON_VOICE,
  phononRuntimeSupported,
} from "./phonon-voice.js";

async function confirmPhononDownloadIfNeeded() {
  const phonon = await loadPhononApp();
  return phonon.confirmPhononDownloadIfNeeded();
}

export function listVoices() {
  const browser = listVoicesFromList(window.speechSynthesis.getVoices());
  if (!phononRuntimeSupported()) return browser;
  // Opt-in neural voice: after OS local voices, before cloud.
  const locals = browser.filter((v) => v.localService && !isPhononVoice(v));
  const cloud = browser.filter((v) => !v.localService && !isPhononVoice(v));
  return [...locals, PHONON_VOICE, ...cloud];
}

function speechHighlightDocuments() {
  const docs = [document];
  const previewDoc = preview?.ownerDocument;
  if (previewDoc && previewDoc !== document) docs.push(previewDoc);
  return docs;
}

function highlightRegistryFor(doc) {
  const view = doc?.defaultView;
  if (view?.CSS?.highlights && typeof view.Highlight === "function") {
    return { highlights: view.CSS.highlights, Highlight: view.Highlight };
  }
  return null;
}

export function rangeFromSpeechOffsets(map, start, end) {
  if (!map?.nodes?.length || end <= start) return null;

  let startNode = null;
  let startOffset = 0;
  let endNode = null;
  let endOffset = 0;

  for (const entry of map.nodes) {
    if (!startNode && start >= entry.start && start < entry.end) {
      startNode = entry.node;
      startOffset = start - entry.start;
    }
    if (end > entry.start && end <= entry.end) {
      endNode = entry.node;
      endOffset = end - entry.start;
      break;
    }
    if (end > entry.end && start < entry.end) {
      endNode = entry.node;
      endOffset = entry.end - entry.start;
    }
  }

  if (!startNode || !endNode) return null;
  try {
    // Preview text lives in the sandboxed iframe document.
    const doc = startNode.ownerDocument || preview?.ownerDocument || document;
    const range = doc.createRange();
    range.setStart(startNode, Math.min(startOffset, startNode.data.length));
    range.setEnd(endNode, Math.min(endOffset, endNode.data.length));
    return range;
  } catch {
    return null;
  }
}

export function clearSpeechHighlight() {
  for (const doc of speechHighlightDocuments()) {
    highlightRegistryFor(doc)?.highlights.delete(SPEECH_HIGHLIGHT);
  }
  if (!preview) return;
  for (const mark of preview.querySelectorAll("mark.speech-word")) {
    const parent = mark.parentNode;
    if (!parent) continue;
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
    parent.removeChild(mark);
    parent.normalize();
  }
}

export function highlightSpeechOffsets(start, end) {
  state.speechWordStart = start;
  if (!state.speechMap) return;
  const range = rangeFromSpeechOffsets(state.speechMap, start, end);
  if (!range) return;

  const doc =
    range.startContainer.ownerDocument || preview?.ownerDocument || document;
  const registry = highlightRegistryFor(doc);

  // CSS Custom Highlight does not mutate the DOM, so speechMap offsets stay valid.
  // Register on the preview document: parent highlights do not paint iframe text.
  if (registry) {
    registry.highlights.set(SPEECH_HIGHLIGHT, new registry.Highlight(range));
  } else {
    clearSpeechHighlight();
    try {
      const mark = doc.createElement("mark");
      mark.className = "speech-word";
      range.surroundContents(mark);
      // Remap after DOM mutation so later words still resolve.
      const text = state.speechMap.text;
      state.speechMap = hooks.buildPreviewSpeechMap();
      state.speechMap.text = text;
    } catch {
      return;
    }
  }

  const anchor =
    range.startContainer.nodeType === Node.TEXT_NODE
      ? range.startContainer.parentElement
      : range.startContainer;
  if (anchor && typeof anchor.scrollIntoView === "function") {
    anchor.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
}

export function preferredVoice() {
  const voices = listVoices();
  const allVoices = window.speechSynthesis.getVoices();
  if (!voices.length && !allVoices.length) return null;

  const saved =
    state.selectedVoiceURI || localStorage.getItem(STORAGE_KEYS.voice) || "";
  if (saved) {
    const match =
      voices.find((v) => voiceKey(v) === saved) ||
      allVoices.find((v) => voiceKey(v) === saved);
    if (match) return match;
  }

  // Prefer OS/browser local voices, then Phonon, then cloud.
  // Phonon still requires an explicit download confirm on first use.
  return (
    voices.find((v) => v.localService && !isPhononVoice(v)) ||
    voices.find((v) => isPhononVoice(v)) ||
    voices[0] ||
    null
  );
}

export function setVoice(voiceURI, { persist = true, restart = false } = {}) {
  const voices = listVoices();
  const match =
    voices.find((v) => voiceKey(v) === voiceURI) ||
    window.speechSynthesis.getVoices().find((v) => voiceKey(v) === voiceURI);
  if (!match) return;

  const apply = () => {
    const changed = voiceKey(preferredVoice() || match) !== voiceKey(match);
    state.selectedVoiceURI = voiceKey(match);
    if (persist) {
      try {
        localStorage.setItem(STORAGE_KEYS.voice, state.selectedVoiceURI);
      } catch {
        /* storage may be unavailable */
      }
    }
    renderVoiceMenu();
    if (restart && changed) hooks.restartSpeechWithVoice();
  };

  // Switching mid-read must ask before the model download, like the speak button.
  if (restart && state.speechActive && isPhononVoice(match)) {
    const allowed = confirmPhononDownloadIfNeeded();
    if (allowed && typeof allowed.then === "function") {
      void allowed.then((ok) => {
        if (ok) apply();
      });
      return;
    }
    if (!allowed) return;
  }
  apply();
}

export function renderVoiceMenu() {
  if (!voiceMenu || !speechSupported) return;

  const voices = listVoices();
  const active = preferredVoice();
  if (active) state.selectedVoiceURI = voiceKey(active);

  voiceMenu.replaceChildren();

  if (!voices.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "No high-quality English voices found";
    voiceMenu.appendChild(empty);
    return;
  }

  for (const voice of voices) {
    const li = document.createElement("div");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute("role", "option");
    const selected = active && voiceKey(voice) === voiceKey(active);
    btn.setAttribute("aria-selected", String(selected));
    if (selected) btn.classList.add("is-selected");

    const title = document.createElement("span");
    title.className = "item-title";
    title.textContent = voice.name;

    const meta = document.createElement("span");
    meta.className = "item-meta";
    const score = voiceQualityScore(voice);
    const tier = isPhononVoice(voice)
      ? "offline neural"
      : score >= 90
        ? "premium"
        : score >= 70
          ? "enhanced"
          : "quality";
    meta.textContent = `${voice.lang} · ${tier}${
      isPhononVoice(voice) ? "" : voice.localService ? " · local" : " · cloud"
    }`;

    btn.append(title, meta);
    btn.addEventListener("click", () => {
      setVoice(voiceKey(voice), { persist: true, restart: state.speechActive });
      closeVoiceMenu();
    });

    li.appendChild(btn);
    voiceMenu.appendChild(li);
  }
}

export function openVoiceMenu() {
  renderVoiceMenu();
  voiceMenu.hidden = false;
  voiceMenuBtn.setAttribute("aria-expanded", "true");
}

export function closeVoiceMenu() {
  if (!voiceMenu || !voiceMenuBtn) return;
  voiceMenu.hidden = true;
  voiceMenuBtn.setAttribute("aria-expanded", "false");
}

export function toggleVoiceMenu() {
  if (voiceMenu.hidden) openVoiceMenu();
  else closeVoiceMenu();
}

hooks.listVoices = listVoices;
hooks.rangeFromSpeechOffsets = rangeFromSpeechOffsets;
hooks.clearSpeechHighlight = clearSpeechHighlight;
hooks.highlightSpeechOffsets = highlightSpeechOffsets;
bindPhononHost({ highlightSpeechOffsets });
hooks.preferredVoice = preferredVoice;
hooks.setVoice = setVoice;
hooks.renderVoiceMenu = renderVoiceMenu;
hooks.openVoiceMenu = openVoiceMenu;
hooks.closeVoiceMenu = closeVoiceMenu;
hooks.toggleVoiceMenu = toggleVoiceMenu;
