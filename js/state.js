/** Shared editor state, DOM refs, i18n helpers, media utilities, and undo history. */
import {
  MEDIA_TIMEOUT_MS, clampTransform, clipLength, clipSpeed, defaultTransform, peaksFromSamples,
  clampTransitionType,
} from "./logic.js";
import { STORAGE_KEY, translate } from "./i18n.js";
import { copyChromaKey } from "./chroma.js";
import { afterTimelineMutation } from "./timeline.js";
import { renderOverlays, renderLibrary } from "./library.js";

export const state = {
  mediaLibrary: [], // { id, file, input, videoTrack, duration, width, height, thumbUrl, objectUrl }
  clips: [], // { id, mediaId, trimStart, trimEnd, speed, volume, muted, transitionOut, fadeIn, fadeOut, transform }
  overlays: [], // { id, text, start, end, color, position }
  nextClipId: 1,
  nextOverlayId: 1,
  nextMediaId: 1,
  selectedClipId: null,
  undoStack: [],
  redoStack: [],
  historyLock: false,
  audioTrack: null,
  videoTracks: null,
  v1SelectionActive: true, // false while an overlay or A2-A4 clip is selected
  colorGradeUi: null,
  customLuts: [], // { id, name, lut }
  customTransitions: [], // { id, name, width, height, luma, blob }
  customEffects: [], // { id, name, type, intensity }
  activeLutId: null,
  lutIntensity: 1,
  nextLibraryId: 1,
  activeClipIndex: -1,
  isPlaying: false,
  isSeeking: false,
  rafId: null,
  currentLang: "es",
  fileErrorState: null, // { key, vars }
  exportStatusKey: "",
  exportAbort: null,
  outputRef: null,
  pendingSnapshot: null,
  tailPlayback: false,
  tailAnchor: { time: 0, at: 0 },
  transitionPrepared: false,
  preloadedForClip: -1, // which clip index we've already preloaded sourceVideoB for
};

export const dropzone = document.getElementById("dropzone");
export const fileInput = document.getElementById("file-input");
export const fileError = document.getElementById("file-error");
export const loadingNote = document.getElementById("loading-note");

export const timelinePanel = document.getElementById("timeline-panel");
export const previewPanel = document.getElementById("preview-panel");
export const fxPanel = document.getElementById("fx-panel");
export const exportPanel = document.getElementById("export-panel");

export const clipListEl = document.getElementById("clip-list");
export const audioLaneEl = document.getElementById("audio-lane");
export const clipControlsEl = document.createElement("div");
clipControlsEl.className = "clip-controls";
export const clipInspectorEl = document.getElementById("clip-inspector");
export const totalDurationEl = document.getElementById("total-duration");
export const btnUndo = document.getElementById("btn-undo");
export const btnRedo = document.getElementById("btn-redo");
export const btnSplit = document.getElementById("btn-split");
export const btnDeleteClip = document.getElementById("btn-delete-clip");
export const btnDuplicate = document.getElementById("btn-duplicate");
export const inspectorEmptyEl = document.getElementById("inspector-empty");
export const shortcutsDialog = document.getElementById("shortcuts-dialog");

export const canvas = document.getElementById("preview-canvas");
export const ctx = canvas.getContext("2d");
export const sourceVideo = document.getElementById("source-video");
export const sourceVideoB = document.getElementById("source-video-b");

export const btnPlay = document.getElementById("btn-play");
export const iconPlay = document.getElementById("icon-play");
export const iconPause = document.getElementById("icon-pause");
export const seekEl = document.getElementById("seek");
export const timeCurrentEl = document.getElementById("time-current");
export const timeDurationEl = document.getElementById("time-duration");

export const overlayListEl = document.getElementById("overlay-list");
export const btnAddOverlay = document.getElementById("btn-add-overlay");

export const filterPresetEl = document.getElementById("filter-preset");
export const filterBrightnessEl = document.getElementById("filter-brightness");
export const filterContrastEl = document.getElementById("filter-contrast");
export const filterSaturateEl = document.getElementById("filter-saturate");
export const filterHueEl = document.getElementById("filter-hue");
export const filterTemperatureEl = document.getElementById("filter-temperature");
export const filterTintEl = document.getElementById("filter-tint");
export const filterVignetteEl = document.getElementById("filter-vignette");

export const btnExport = document.getElementById("btn-export");
export const btnExportAvi = document.getElementById("btn-export-avi");
export const topbarExportButtons = [...document.querySelectorAll(".topbar-export-btn")];
export const btnCancelExport = document.getElementById("btn-cancel-export");
export const exportStatusEl = document.getElementById("export-status");
export const exportProgressWrap = document.getElementById("export-progress-wrap");
export const exportProgressBar = document.getElementById("export-progress-bar");

export const clipEffectsBlock = document.getElementById("clip-effects-block");
export const clipEffectsEl = document.getElementById("clip-effects");
export const lutSelectEl = document.getElementById("lut-select");
export const lutIntensityEl = document.getElementById("lut-intensity");
export const lutIntensityValueEl = document.getElementById("lut-intensity-value");

export function t(key, vars) {
  return translate(state.currentLang, key, vars);
}

export function readStoredLang() {
  try { return localStorage.getItem(STORAGE_KEY); } catch { return null; }
}

export function persistLang(lang) {
  try { localStorage.setItem(STORAGE_KEY, lang); } catch { /* ignore quota / private mode */ }
}

export function applyStaticI18n() {
  document.documentElement.lang = state.currentLang;
  document.title = t("meta.title");
  const desc = document.querySelector('meta[name="description"]');
  if (desc) desc.setAttribute("content", t("meta.description"));

  document.querySelectorAll("[data-i18n]").forEach((node) => {
    node.textContent = t(node.getAttribute("data-i18n"));
  });
  document.querySelectorAll("[data-i18n-aria]").forEach((node) => {
    node.setAttribute("aria-label", t(node.getAttribute("data-i18n-aria")));
  });
  document.querySelectorAll("[data-i18n-title]").forEach((node) => {
    node.setAttribute("title", t(node.getAttribute("data-i18n-title")));
  });
  document.querySelectorAll("[data-lang-btn]").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.langBtn === state.currentLang));
  });

  btnPlay.setAttribute("aria-label", t(state.isPlaying ? "preview.pause" : "preview.play"));
  if (state.fileErrorState) {
    fileError.textContent = t(state.fileErrorState.key, state.fileErrorState.vars);
  }
  if (state.exportStatusKey) {
    exportStatusEl.textContent = t(state.exportStatusKey);
  }
}

export function showFileError(key, vars) {
  state.fileErrorState = { key, vars };
  fileError.textContent = t(key, vars);
  fileError.classList.remove("hidden");
}

export function svgIcon(paths, size = 14) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("aria-hidden", "true");
  paths.forEach((d) => {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  });
  return svg;
}

export function waitForMediaEvent(media, eventName, timeoutMs = MEDIA_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, arg) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(arg);
    };
    const onOk = () => finish(resolve);
    const onErr = () => finish(reject, new Error("media error"));
    const timer = setTimeout(() => finish(reject, new Error("media timeout")), timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      media.removeEventListener(eventName, onOk);
      media.removeEventListener("error", onErr);
    };
    media.addEventListener(eventName, onOk, { once: true });
    media.addEventListener("error", onErr, { once: true });
  });
}

export async function waitForMetadata(media) {
  if (media.readyState >= 1) return;
  await waitForMediaEvent(media, "loadedmetadata");
}

export async function ensureFrameReady(media) {
  if (media.readyState >= 2) return;
  try {
    await waitForMediaEvent(media, "loadeddata");
  } catch (err) {
    if (media.readyState >= 2) return;
    throw err;
  }
  if (media.readyState < 2) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
}

export async function seekMedia(media, time) {
  const target = Math.max(0, Number(time) || 0);
  const alreadyThere = media.readyState >= 1 && Math.abs((media.currentTime || 0) - target) < 0.001;
  if (!alreadyThere) {
    const pending = waitForMediaEvent(media, "seeked");
    media.currentTime = target;
    await pending;
  } else if (target === 0 && media.readyState < 2) {
    // Nudge the decoder so a paused first frame is available to canvas.
    try {
      await media.play();
      media.pause();
    } catch { /* preview can still wait for loadeddata */ }
  }
  await ensureFrameReady(media);
}

export function throwIfAborted(signal) {
  if (signal?.aborted) {
    const err = new Error("Export cancelled");
    err.name = "AbortError";
    throw err;
  }
}

export function formatTime(sec) {
  if (!isFinite(sec)) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60).toString().padStart(2, "0");
  return `${m}:${s}`;
}

export function mediaOf(clip) {
  return state.mediaLibrary.find((item) => item.id === clip?.mediaId) || null;
}

export function hydrateClip(clip) {
  const media = mediaOf(clip);
  if (!media) return clip;
  return Object.assign(clip, {
    file: media.file,
    input: media.input,
    videoTrack: media.videoTrack,
    duration: media.duration,
    width: media.width,
    height: media.height,
    thumbUrl: media.thumbUrl,
    objectUrl: media.objectUrl,
    peaks: media.peaks || [],
  });
}

export async function buildWaveform(file) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return [];
    const audioCtx = new AudioCtx();
    const buffer = await audioCtx.decodeAudioData(await file.arrayBuffer());
    const channel = buffer.getChannelData(0);
    const peaks = peaksFromSamples(channel, 180);
    await audioCtx.close();
    return peaks;
  } catch (err) {
    console.error(err);
    return [];
  }
}

export function drawClipWaveform(canvas, clip) {
  const width = Math.max(1, Math.round(canvas.clientWidth || 280));
  const height = 36;
  canvas.width = width;
  canvas.height = height;
  const waveCtx = canvas.getContext("2d");
  waveCtx.fillStyle = "#0d0d10";
  waveCtx.fillRect(0, 0, width, height);
  const peaks = clip.peaks || [];
  if (!peaks.length || !clip.duration) {
    waveCtx.fillStyle = "rgba(255,255,255,0.18)";
    waveCtx.fillRect(0, height / 2, width, 1);
    return;
  }
  const startX = (clip.trimStart / clip.duration) * width;
  const endX = (clip.trimEnd / clip.duration) * width;
  waveCtx.fillStyle = "rgba(228,40,60,0.16)";
  waveCtx.fillRect(startX, 0, Math.max(1, endX - startX), height);
  const mid = height / 2;
  for (let x = 0; x < width; x++) {
    const peak = peaks[Math.min(peaks.length - 1, Math.floor((x / width) * peaks.length))] || 0;
    const h = Math.max(1, peak * (height - 4));
    const inTrim = x >= startX && x <= endX;
    waveCtx.fillStyle = inTrim ? "#FF4D67" : "rgba(169,162,157,0.45)";
    waveCtx.fillRect(x, mid - h / 2, 1, h);
  }
}

export function makeClip(media, trimStart, trimEnd) {
  return hydrateClip({
    id: state.nextClipId++,
    mediaId: media.id,
    trimStart, trimEnd,
    speed: 1,
    volume: 1, muted: false,
    transitionOut: 0,
    transitionType: "dissolve",
    fadeIn: 0, fadeOut: 0,
    videoFadeIn: 0, videoFadeOut: 0,
    transform: defaultTransform(),
    effects: [],
    chromaKey: null,
  });
}

export function copyEffects(effects) {
  return Array.isArray(effects) ? effects.map((fx) => ({ ...fx })) : [];
}

export function snapshotState() {
  return {
    clips: state.clips.map((clip) => ({
      id: clip.id,
      mediaId: clip.mediaId,
      trimStart: clip.trimStart,
      trimEnd: clip.trimEnd,
      speed: clipSpeed(clip),
      volume: clip.volume,
      muted: clip.muted,
      transitionOut: clip.transitionOut || 0,
      transitionType: clampTransitionType(clip.transitionType),
      fadeIn: clip.fadeIn || 0,
      fadeOut: clip.fadeOut || 0,
      videoFadeIn: clip.videoFadeIn || 0,
      videoFadeOut: clip.videoFadeOut || 0,
      transform: clampTransform(clip.transform),
      effects: copyEffects(clip.effects),
      chromaKey: copyChromaKey(clip.chromaKey),
    })),
    activeLutId: state.activeLutId,
    lutIntensity: state.lutIntensity,
    overlays: state.overlays.map((ov) => ({ ...ov })),
    selectedClipId: state.selectedClipId,
    v1SelectionActive: state.v1SelectionActive,
    nextClipId: state.nextClipId,
    nextOverlayId: state.nextOverlayId,
    audio: state.audioTrack ? state.audioTrack.snapshot() : null,
    videoTracks: state.videoTracks ? state.videoTracks.snapshot() : null,
    colorGrade: state.colorGradeUi ? state.colorGradeUi.snapshot() : null,
    filters: {
      preset: filterPresetEl?.value || "none",
      brightness: filterBrightnessEl?.value ?? "100",
      contrast: filterContrastEl?.value ?? "100",
      saturate: filterSaturateEl?.value ?? "100",
      hue: filterHueEl?.value ?? "0",
      temperature: filterTemperatureEl?.value ?? "0",
      tint: filterTintEl?.value ?? "0",
      vignette: filterVignetteEl?.value ?? "0",
    },
  };
}

export function restoreState(snap) {
  state.historyLock = true;
  state.clips = snap.clips.map((clip) => hydrateClip({ ...clip, transform: clampTransform(clip.transform), chromaKey: copyChromaKey(clip.chromaKey) }));
  state.overlays = snap.overlays.map((ov) => ({ ...ov }));
  if (snap.audio && state.audioTrack) state.audioTrack.restore(snap.audio);
  if (snap.videoTracks && state.videoTracks) state.videoTracks.restore(snap.videoTracks);
  if (state.colorGradeUi) state.colorGradeUi.restore(snap.colorGrade || null);
  if (snap.filters) {
    if (filterPresetEl) filterPresetEl.value = snap.filters.preset ?? "none";
    if (filterBrightnessEl) filterBrightnessEl.value = String(snap.filters.brightness ?? "100");
    if (filterContrastEl) filterContrastEl.value = String(snap.filters.contrast ?? "100");
    if (filterSaturateEl) filterSaturateEl.value = String(snap.filters.saturate ?? "100");
    if (filterHueEl) filterHueEl.value = String(snap.filters.hue ?? "0");
    if (filterTemperatureEl) filterTemperatureEl.value = String(snap.filters.temperature ?? "0");
    if (filterTintEl) filterTintEl.value = String(snap.filters.tint ?? "0");
    if (filterVignetteEl) filterVignetteEl.value = String(snap.filters.vignette ?? "0");
    document.dispatchEvent(new Event("filters-restored"));
  }
  state.activeLutId = snap.activeLutId ?? null;
  state.lutIntensity = snap.lutIntensity ?? 1;
  state.selectedClipId = snap.selectedClipId;
  state.v1SelectionActive = snap.v1SelectionActive ?? true;
  state.nextClipId = snap.nextClipId;
  state.nextOverlayId = snap.nextOverlayId;
  state.historyLock = false;
  if (state.clips.length || state.videoTracks?.hasClips()) {
    timelinePanel.classList.remove("hidden");
    previewPanel.classList.remove("hidden");
    fxPanel.classList.remove("hidden");
    clipEffectsBlock?.classList.remove("hidden");
    exportPanel.classList.remove("hidden");
  }
  afterTimelineMutation();
  renderOverlays();
  renderLibrary();
  updateHistoryButtons();
}


// Sliders and number fields change the clip on "input", before "change" fires,
// so the state from before the edit is remembered when the gesture starts.
export function beginHistoryGesture() {
  if (!state.historyLock) state.pendingSnapshot = snapshotState();
}

export function trackHistoryGesture(el) {
  // Capture phase: a range input updates its value before pointerdown bubbles.
  el.addEventListener("pointerdown", beginHistoryGesture, true);
  el.addEventListener("keydown", beginHistoryGesture, true);
  el.addEventListener("focus", () => { if (!state.pendingSnapshot) beginHistoryGesture(); });
}

export function commitHistoryGesture() {
  const before = state.pendingSnapshot;
  state.pendingSnapshot = null;
  if (!before) {
    pushHistory();
    return;
  }
  if (state.historyLock) return;
  state.undoStack.push(before);
  if (state.undoStack.length > 80) state.undoStack.shift();
  state.redoStack = [];
  updateHistoryButtons();
}

export function pushHistory() {
  if (state.historyLock) return;
  state.pendingSnapshot = null;
  state.undoStack.push(snapshotState());
  if (state.undoStack.length > 80) state.undoStack.shift();
  state.redoStack = [];
  updateHistoryButtons();
}

export function undo() {
  if (!state.undoStack.length) return;
  state.redoStack.push(snapshotState());
  restoreState(state.undoStack.pop());
}

export function redo() {
  if (!state.redoStack.length) return;
  state.undoStack.push(snapshotState());
  restoreState(state.redoStack.pop());
}

export function updateHistoryButtons() {
  if (btnUndo) btnUndo.disabled = !state.undoStack.length;
  if (btnRedo) btnRedo.disabled = !state.redoStack.length;
}

export function selectedClip() {
  return state.clips.find((clip) => clip.id === state.selectedClipId) || state.clips[state.activeClipIndex] || state.clips[0] || null;
}

export function getV1Duration() {
  let total = 0;
  state.clips.forEach((c, i) => {
    total += clipLength(c);
    if (i < state.clips.length - 1) total -= (c.transitionOut || 0);
  });
  return Math.max(0, total);
}

export function getTotalDuration() {
  return Math.max(getV1Duration(), state.videoTracks ? state.videoTracks.maxDuration() : 0);
}

export function hasAnyVideo() {
  return state.clips.length > 0 || Boolean(state.videoTracks?.hasClips());
}
