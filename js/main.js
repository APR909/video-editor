import {
  Input, ALL_FORMATS, BlobSource, CanvasSink,
  Output, BufferTarget, Mp4OutputFormat, WebMOutputFormat,
  CanvasSource, AudioBufferSource, VideoSampleSink, AudioSampleSink,
  Quality, getFirstEncodableVideoCodec, getFirstEncodableAudioCodec,
} from "./vendor/mediabunny.min.mjs";
import {
  MEDIA_TIMEOUT_MS, clampTrim, clampAllTransitions, maxTransitionDuration,
  incomingFadeDuration, playbackStartAfterFade, resolveLang, isAbortError,
  clipLength, clipSpeed, clipSourceLength, clampSpeed, defaultTransform,
  clampTransform, audioFadeGain, splitClipAtSourceTime,
  videoFadeAlpha, clampTransitionType, clampHue, clampGradeShift,
  peaksFromSamples, clampOverlaySize,
} from "./logic.js";
import {
  MAX_CUBE_BYTES, MAX_MASK_BYTES, MAX_EFFECT_BYTES, EFFECT_TYPES, FormatError,
  parseCube, parseEffectPreset, clampIntensity, lumaFromPixels, lumaBlend,
  applyEffectStack, applyLutToCanvas,
} from "./customfx.js";
import { STORAGE_KEY, translate } from "./i18n.js";
import { createAudioTrack } from "./audio-ui.js";
import { createVideoTracks } from "./videotracks-ui.js";
import { createColorGradeUi } from "./colorgrade-ui.js";
import { mixAudioClips } from "./audiotrack.js";
import { processVoiceIsolation, syncMediaVoiceFilter } from "./voice.js";
import { isAudioFile } from "./audiotrack.js";
import { buildAvi, estimateFps, resampleFrames } from "./avi.js";

// ============================================================
// STATE
// ============================================================
let mediaLibrary = []; // { id, file, input, videoTrack, duration, width, height, thumbUrl, objectUrl }
let clips = [];      // { id, mediaId, trimStart, trimEnd, speed, volume, muted, transitionOut, fadeIn, fadeOut, transform }
let overlays = [];   // { id, text, start, end, color, position }
let nextClipId = 1;
let nextOverlayId = 1;
let nextMediaId = 1;
let selectedClipId = null;
let undoStack = [];
let redoStack = [];
let historyLock = false;
let audioTrack = null;
let videoTracks = null;
let v1SelectionActive = true; // false while an overlay or A2-A4 clip is selected
let colorGradeUi = null;

// Custom library: imported LUTs, luma transitions and effect presets, plus built-in video effects.
let customLuts = [];        // { id, name, lut }
let customTransitions = []; // { id, name, width, height, luma, blob }
let customEffects = [];     // { id, name, type, intensity }
let activeLutId = null;
let lutIntensity = 1;
let nextLibraryId = 1;

let activeClipIndex = -1;
let isPlaying = false;
let isSeeking = false;
let rafId = null;
let currentLang = "es";
let fileErrorState = null; // { key, vars }
let exportStatusKey = "";
let exportAbort = null;
let outputRef = null;

// ============================================================
// DOM refs
// ============================================================
const dropzone = document.getElementById("dropzone");
const fileInput = document.getElementById("file-input");
const fileError = document.getElementById("file-error");
const loadingNote = document.getElementById("loading-note");

const timelinePanel = document.getElementById("timeline-panel");
const previewPanel = document.getElementById("preview-panel");
const fxPanel = document.getElementById("fx-panel");
const exportPanel = document.getElementById("export-panel");

const clipListEl = document.getElementById("clip-list");
const audioLaneEl = document.getElementById("audio-lane");
const clipControlsEl = document.createElement("div");
clipControlsEl.className = "clip-controls";
const clipInspectorEl = document.getElementById("clip-inspector");
const totalDurationEl = document.getElementById("total-duration");
const btnUndo = document.getElementById("btn-undo");
const btnRedo = document.getElementById("btn-redo");
const btnSplit = document.getElementById("btn-split");
const btnDeleteClip = document.getElementById("btn-delete-clip");
const btnDuplicate = document.getElementById("btn-duplicate");
const inspectorEmptyEl = document.getElementById("inspector-empty");
const shortcutsDialog = document.getElementById("shortcuts-dialog");

const canvas = document.getElementById("preview-canvas");
const ctx = canvas.getContext("2d");
const sourceVideo = document.getElementById("source-video");
const sourceVideoB = document.getElementById("source-video-b");

const btnPlay = document.getElementById("btn-play");
const iconPlay = document.getElementById("icon-play");
const iconPause = document.getElementById("icon-pause");
const seekEl = document.getElementById("seek");
const timeCurrentEl = document.getElementById("time-current");
const timeDurationEl = document.getElementById("time-duration");

const overlayListEl = document.getElementById("overlay-list");
const btnAddOverlay = document.getElementById("btn-add-overlay");

const filterPresetEl = document.getElementById("filter-preset");
const filterBrightnessEl = document.getElementById("filter-brightness");
const filterContrastEl = document.getElementById("filter-contrast");
const filterSaturateEl = document.getElementById("filter-saturate");
const filterHueEl = document.getElementById("filter-hue");
const filterTemperatureEl = document.getElementById("filter-temperature");
const filterTintEl = document.getElementById("filter-tint");
const filterVignetteEl = document.getElementById("filter-vignette");

const btnExport = document.getElementById("btn-export");
const btnExportAvi = document.getElementById("btn-export-avi");
const topbarExportButtons = [...document.querySelectorAll(".topbar-export-btn")];
const btnCancelExport = document.getElementById("btn-cancel-export");
const exportStatusEl = document.getElementById("export-status");
const exportProgressWrap = document.getElementById("export-progress-wrap");
const exportProgressBar = document.getElementById("export-progress-bar");

function t(key, vars) {
  return translate(currentLang, key, vars);
}

function readStoredLang() {
  try { return localStorage.getItem(STORAGE_KEY); } catch { return null; }
}

function persistLang(lang) {
  try { localStorage.setItem(STORAGE_KEY, lang); } catch { /* ignore quota / private mode */ }
}

function applyStaticI18n() {
  document.documentElement.lang = currentLang;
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
    button.setAttribute("aria-pressed", String(button.dataset.langBtn === currentLang));
  });

  btnPlay.setAttribute("aria-label", t(isPlaying ? "preview.pause" : "preview.play"));
  if (fileErrorState) {
    fileError.textContent = t(fileErrorState.key, fileErrorState.vars);
  }
  if (exportStatusKey) {
    exportStatusEl.textContent = t(exportStatusKey);
  }
}

function setLang(next, { persist = true, updateUrl = false } = {}) {
  if (next !== "es" && next !== "en") return;
  currentLang = next;
  if (persist) persistLang(next);
  if (updateUrl) {
    try {
      const url = new URL(location.href);
      url.searchParams.set("lang", next);
      history.replaceState(null, "", url);
    } catch { /* ignore malformed URLs */ }
  }
  applyStaticI18n();
  if (clips.length) {
    renderTimeline();
    renderInspector();
  }
  if (overlays.length) renderOverlays();
  renderLibrary();
  audioTrack?.render();
  videoTracks?.render();
  colorGradeUi?.render();
  document.querySelectorAll(".field-error[data-key]").forEach((el) => { if (el.dataset.key) el.textContent = t(el.dataset.key); });
  const sel = clips.find((c) => c.id === selectedClipId);
  if (sel) renderClipEffects(sel);
}

function showFileError(key, vars) {
  fileErrorState = { key, vars };
  fileError.textContent = t(key, vars);
  fileError.classList.remove("hidden");
}

function refreshPreviewIfPaused() {
  if (!hasAnyVideo() || isPlaying) return;
  if (clips.length && activeClipIndex < 0) return;
  drawCurrentFrame();
}

function svgIcon(paths, size = 14) {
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

function waitForMediaEvent(media, eventName, timeoutMs = MEDIA_TIMEOUT_MS) {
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

async function waitForMetadata(media) {
  if (media.readyState >= 1) return;
  await waitForMediaEvent(media, "loadedmetadata");
}

async function ensureFrameReady(media) {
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

async function seekMedia(media, time) {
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

function throwIfAborted(signal) {
  if (signal?.aborted) {
    const err = new Error("Export cancelled");
    err.name = "AbortError";
    throw err;
  }
}

// ============================================================
// LANGUAGE SWITCHER
// ============================================================
currentLang = resolveLang({
  search: location.search,
  stored: readStoredLang(),
  navigatorLanguage: navigator.language,
});
if (new URLSearchParams(location.search).get("lang") === currentLang) persistLang(currentLang);
applyStaticI18n();

document.querySelector(".langs")?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-lang-btn]");
  if (!button) return;
  setLang(button.dataset.langBtn, { persist: true, updateUrl: true });
});

// ============================================================
// IMPORT
// ============================================================
function openFilePicker() {
  // Chrome grants file-picker activation more reliably from keyup/showPicker
  // than from a keydown handler that calls input.click() on a div.
  try {
    if (typeof fileInput.showPicker === "function") {
      fileInput.showPicker();
      return;
    }
  } catch {
    // Fall through when the browser blocks showPicker or does not support it.
  }
  fileInput.click();
}

dropzone.addEventListener("click", (e) => {
  if (e.target === fileInput) return;
  openFilePicker();
});
fileInput.addEventListener("click", (e) => e.stopPropagation());
dropzone.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") e.preventDefault();
});
dropzone.addEventListener("keyup", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    openFilePicker();
  }
});
fileInput.addEventListener("change", () => {
  if (fileInput.files.length) importFiles([...fileInput.files]);
  fileInput.value = "";
});
["dragenter", "dragover"].forEach((evt) =>
  dropzone.addEventListener(evt, (e) => { e.preventDefault(); dropzone.classList.add("drag-over"); })
);
["dragleave", "drop"].forEach((evt) =>
  dropzone.addEventListener(evt, (e) => { e.preventDefault(); dropzone.classList.remove("drag-over"); })
);
dropzone.addEventListener("drop", (e) => {
  const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith("video/"));
  if (files.length) importFiles(files);
  else if (e.dataTransfer.files.length && ![...e.dataTransfer.files].some(isAudioFile)) showFileError("import.fileError");
});

async function importFiles(files) {
  fileError.classList.add("hidden");
  fileErrorState = null;
  loadingNote.classList.remove("hidden");

  for (const file of files) {
    if (!file.type.startsWith("video/")) continue;
    try {
      const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
      const videoTrack = await input.getPrimaryVideoTrack();
      if (!videoTrack) throw new Error("no video track");

      const duration = await input.computeDuration();
      const width = await videoTrack.getDisplayWidth();
      const height = await videoTrack.getDisplayHeight();

      const thumbSink = new CanvasSink(videoTrack, { width: 160 });
      const thumbT = Math.min(duration * 0.1, 1);
      const thumbResult = await thumbSink.getCanvas(thumbT);
      const thumbUrl = thumbResult ? thumbResult.canvas.toDataURL("image/jpeg", 0.8) : "";

      const objectUrl = URL.createObjectURL(file);
      const media = {
        id: nextMediaId++,
        file, input, videoTrack, duration, width, height,
        thumbUrl, objectUrl,
      };
      media.peaks = [];
      mediaLibrary.push(media);
      pushHistory();
      clips.push(makeClip(media, 0, duration));
      buildWaveform(file).then((peaks) => {
        media.peaks = peaks;
        clips.filter((clip) => clip.mediaId === media.id).forEach(hydrateClip);
        renderTimeline();
      });
    } catch (err) {
      console.error(err);
      showFileError("import.readError", { name: file.name });
    }
  }

  loadingNote.classList.add("hidden");
  if (clips.length) {
    timelinePanel.classList.remove("hidden");
    previewPanel.classList.remove("hidden");
    fxPanel.classList.remove("hidden");
    clipEffectsBlock?.classList.remove("hidden");
    exportPanel.classList.remove("hidden");
    updateExportButtons();
    clampAllTransitions(clips);
    if (!selectedClipId) selectedClipId = clips[0].id;
    renderTimeline();
    renderInspector();
    resetPlayhead();
  }
}

// ============================================================
// TIMELINE
// ============================================================
function formatTime(sec) {
  if (!isFinite(sec)) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60).toString().padStart(2, "0");
  return `${m}:${s}`;
}

function mediaOf(clip) {
  return mediaLibrary.find((item) => item.id === clip?.mediaId) || null;
}

function hydrateClip(clip) {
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

async function buildWaveform(file) {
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

function drawClipWaveform(canvas, clip) {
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

function makeClip(media, trimStart, trimEnd) {
  return hydrateClip({
    id: nextClipId++,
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
  });
}

function copyEffects(effects) {
  return Array.isArray(effects) ? effects.map((fx) => ({ ...fx })) : [];
}

function snapshotState() {
  return {
    clips: clips.map((clip) => ({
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
    })),
    activeLutId,
    lutIntensity,
    overlays: overlays.map((ov) => ({ ...ov })),
    selectedClipId,
    v1SelectionActive,
    nextClipId,
    nextOverlayId,
    audio: audioTrack ? audioTrack.snapshot() : null,
    videoTracks: videoTracks ? videoTracks.snapshot() : null,
    colorGrade: colorGradeUi ? colorGradeUi.snapshot() : null,
  };
}

function restoreState(snap) {
  historyLock = true;
  clips = snap.clips.map((clip) => hydrateClip({ ...clip, transform: clampTransform(clip.transform) }));
  overlays = snap.overlays.map((ov) => ({ ...ov }));
  if (snap.audio && audioTrack) audioTrack.restore(snap.audio);
  if (snap.videoTracks && videoTracks) videoTracks.restore(snap.videoTracks);
  if (colorGradeUi) colorGradeUi.restore(snap.colorGrade || null);
  activeLutId = snap.activeLutId ?? null;
  lutIntensity = snap.lutIntensity ?? 1;
  selectedClipId = snap.selectedClipId;
  v1SelectionActive = snap.v1SelectionActive ?? true;
  nextClipId = snap.nextClipId;
  nextOverlayId = snap.nextOverlayId;
  historyLock = false;
  if (clips.length || videoTracks?.hasClips()) {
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
let pendingSnapshot = null;

function beginHistoryGesture() {
  if (!historyLock) pendingSnapshot = snapshotState();
}

function trackHistoryGesture(el) {
  // Capture phase: a range input updates its value before pointerdown bubbles.
  el.addEventListener("pointerdown", beginHistoryGesture, true);
  el.addEventListener("keydown", beginHistoryGesture, true);
  el.addEventListener("focus", () => { if (!pendingSnapshot) beginHistoryGesture(); });
}

function commitHistoryGesture() {
  const before = pendingSnapshot;
  pendingSnapshot = null;
  if (!before) {
    pushHistory();
    return;
  }
  if (historyLock) return;
  undoStack.push(before);
  if (undoStack.length > 80) undoStack.shift();
  redoStack = [];
  updateHistoryButtons();
}

function pushHistory() {
  if (historyLock) return;
  pendingSnapshot = null;
  undoStack.push(snapshotState());
  if (undoStack.length > 80) undoStack.shift();
  redoStack = [];
  updateHistoryButtons();
}

function undo() {
  if (!undoStack.length) return;
  redoStack.push(snapshotState());
  restoreState(undoStack.pop());
}

function redo() {
  if (!redoStack.length) return;
  undoStack.push(snapshotState());
  restoreState(redoStack.pop());
}

function updateHistoryButtons() {
  if (btnUndo) btnUndo.disabled = !undoStack.length;
  if (btnRedo) btnRedo.disabled = !redoStack.length;
}

function selectedClip() {
  return clips.find((clip) => clip.id === selectedClipId) || clips[activeClipIndex] || clips[0] || null;
}

function getV1Duration() {
  let total = 0;
  clips.forEach((c, i) => {
    total += clipLength(c);
    if (i < clips.length - 1) total -= (c.transitionOut || 0);
  });
  return Math.max(0, total);
}

function getTotalDuration() {
  return Math.max(getV1Duration(), videoTracks ? videoTracks.maxDuration() : 0);
}

function hasAnyVideo() {
  return clips.length > 0 || Boolean(videoTracks?.hasClips());
}

function afterTimelineMutation({ reset = true } = {}) {
  clips.forEach(hydrateClip);
  clampAllTransitions(clips);
  if (selectedClipId && !clips.some((clip) => clip.id === selectedClipId)) {
    selectedClipId = clips[0]?.id ?? null;
  }
  if (!selectedClipId && clips.length) selectedClipId = clips[0].id;
  renderTimeline();
  renderInspector();
  updateHistoryButtons();
  updateExportButtons();
  audioTrack?.render();
  videoTracks?.render();
  if (!hasAnyVideo()) {
    [previewPanel, fxPanel, clipEffectsBlock].forEach((p) => p?.classList.add("hidden"));
    exportStatusEl.textContent = "";
    exportProgressWrap.classList.add("hidden");
    renderTimeline();
    clipInspectorEl?.classList.add("hidden");
    inspectorEmptyEl?.classList.remove("hidden");
    return;
  }
  if (reset) resetPlayhead();
  else updateTotalDuration();
}

function renderTimeline() {
  clipListEl.replaceChildren();
  audioLaneEl?.replaceChildren();
  clipControlsEl.replaceChildren();
  clips.forEach((clip, i) => {
    const row = document.createElement("div");
    row.className = "clip-row" + (v1SelectionActive && clip.id === selectedClipId ? " is-selected" : "");
    row.tabIndex = 0;
    row.draggable = true;
    row.setAttribute("aria-label", t("timeline.select"));
    row.addEventListener("dragstart", (e) => {
      if (e.target.closest("input, button, select")) {
        e.preventDefault();
        return;
      }
      e.dataTransfer.setData("text/plain", String(i));
      e.dataTransfer.effectAllowed = "move";
    });
    row.addEventListener("dragover", (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
    });
    row.addEventListener("drop", (e) => {
      e.preventDefault();
      const from = Number(e.dataTransfer.getData("text/plain"));
      if (!Number.isInteger(from) || from === i || from < 0 || from >= clips.length) return;
      pushHistory();
      const [moved] = clips.splice(from, 1);
      clips.splice(i, 0, moved);
      selectedClipId = moved.id;
      v1SelectionActive = true;
      afterTimelineMutation();
    });
    row.addEventListener("click", (e) => {
      if (e.target.closest("button, input, select")) return;
      selectedClipId = clip.id;
      v1SelectionActive = true;
      audioTrack?.clearSelection();
      audioTrack?.render();
      videoTracks?.clearSelection();
      videoTracks?.render();
      renderTimeline();
      renderInspector();
    });

    const thumb = document.createElement("img");
    thumb.className = "clip-thumb";
    thumb.src = clip.thumbUrl;
    thumb.alt = "";

    const info = document.createElement("div");
    info.className = "clip-info";

    const name = document.createElement("p");
    name.className = "clip-name";
    name.textContent = clip.file.name;

    const trim = document.createElement("div");
    trim.className = "clip-trim";
    const trimStart = document.createElement("input");
    trimStart.type = "number";
    trimStart.className = "trim-start";
    trimStart.min = "0";
    trimStart.step = "0.1";
    trimStart.value = clip.trimStart.toFixed(1);
    trimStart.setAttribute("aria-label", t("timeline.trimStart"));
    const arrow = document.createElement("span");
    arrow.textContent = "→";
    const trimEnd = document.createElement("input");
    trimEnd.type = "number";
    trimEnd.className = "trim-end";
    trimEnd.min = "0";
    trimEnd.step = "0.1";
    trimEnd.value = clip.trimEnd.toFixed(1);
    trimEnd.setAttribute("aria-label", t("timeline.trimEnd"));
    const ofDur = document.createElement("span");
    ofDur.textContent = t("timeline.of", { time: formatTime(clip.duration) });
    const trimStartLabel = document.createElement("span");
    trimStartLabel.className = "ctrl-label";
    trimStartLabel.textContent = t("timeline.trimIn");
    const trimEndLabel = document.createElement("span");
    trimEndLabel.className = "ctrl-label";
    trimEndLabel.textContent = t("timeline.trimOut");
    trim.append(trimStartLabel, trimStart, arrow, trimEndLabel, trimEnd, ofDur);
    trimStart.title = t("timeline.trimStart");
    trimEnd.title = t("timeline.trimEnd");
    trackHistoryGesture(trimStart);
    trackHistoryGesture(trimEnd);

    const audio = document.createElement("div");
    audio.className = "clip-audio";
    const muteBtn = document.createElement("button");
    muteBtn.type = "button";
    muteBtn.className = `btn-mute ${clip.muted ? "is-muted" : ""}`;
    muteBtn.title = clip.muted ? t("timeline.unmute") : t("timeline.mute");
    muteBtn.setAttribute("aria-label", muteBtn.title);
    const volOn = svgIcon(["M4 9v6h4l5 5V4L8 9H4z", "M16 8a5 5 0 0 1 0 8M18.5 5.5a9 9 0 0 1 0 13"]);
    volOn.classList.add("icon-vol-on");
    const volOff = svgIcon(["M4 9v6h4l5 5V4L8 9H4z", "M17 9l5 6M22 9l-5 6"]);
    volOff.classList.add("icon-vol-off");
    muteBtn.append(volOn, volOff);
    const volume = document.createElement("input");
    volume.type = "range";
    volume.className = "clip-volume";
    volume.min = "0";
    volume.max = "1";
    volume.step = "0.05";
    volume.value = String(clip.volume);
    volume.disabled = clip.muted;
    volume.setAttribute("aria-label", t("timeline.volume"));
    const volumeLabel = document.createElement("span");
    volumeLabel.className = "ctrl-label";
    volumeLabel.textContent = t("timeline.volumeLabel");
    const volumeValue = document.createElement("span");
    volumeValue.className = "slider-value mono";
    const showVolume = () => { volumeValue.textContent = Math.round(clip.volume * 100) + "%"; };
    showVolume();
    audio.append(muteBtn, volumeLabel, volume, volumeValue);
    trackHistoryGesture(volume);
    trackHistoryGesture(muteBtn);
    volume.title = t("tip.reset");
    volume.addEventListener("change", () => commitHistoryGesture());
    volume.addEventListener("dblclick", () => {
      if (clip.volume === 1) return;
      beginHistoryGesture();
      clip.volume = 1;
      volume.value = "1";
      showVolume();
      commitHistoryGesture();
      applyActiveClipVolume();
    });

    const wave = document.createElement("canvas");
    wave.className = "clip-wave";
    wave.setAttribute("aria-label", t("timeline.waveform"));
    drawClipWaveform(wave, clip);

    info.append(name);

    if (i < clips.length - 1) {
      const trans = document.createElement("div");
      trans.className = "clip-transition";
      trans.appendChild(svgIcon(["M4 12h4l3-7 4 14 3-7h2"]));
      const transEl = document.createElement("input");
      transEl.type = "range";
      transEl.className = "clip-trans";
      transEl.min = "0";
      transEl.max = maxTransitionDuration(clip, clips[i + 1]).toFixed(2);
      transEl.step = "0.1";
      transEl.value = String(clip.transitionOut || 0);
      transEl.setAttribute("aria-label", t("timeline.transition"));
      const transLabel = document.createElement("span");
      transLabel.className = "ctrl-label";
      transLabel.textContent = t("timeline.transitionLabel");
      const transValue = document.createElement("span");
      transValue.className = "trans-value mono";
      transValue.textContent = `${(clip.transitionOut || 0).toFixed(1)}s`;
      const typeEl = document.createElement("select");
      typeEl.className = "clip-trans-type";
      typeEl.setAttribute("aria-label", t("timeline.transitionType"));
      const typeOptions = [["dissolve", t("timeline.dissolve")], ["fadeblack", t("timeline.fadeblack")], ["wipe", t("timeline.wipe")]];
      customTransitions.forEach((item) => typeOptions.push(["luma:" + item.id, item.name]));
      const currentType = clampTransitionType(clip.transitionType);
      if (currentType.startsWith("luma:") && !typeOptions.some(([value]) => value === currentType)) {
        typeOptions.push([currentType, t("trans.missing")]);
      }
      typeOptions.forEach(([value, label]) => {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = label;
        if (currentType === value) option.selected = true;
        typeEl.appendChild(option);
      });
      trans.append(transLabel, transEl, transValue, typeEl);
      trackHistoryGesture(transEl);
      if (clip.id === selectedClipId) clipControlsEl.appendChild(trans);
      typeEl.addEventListener("change", () => {
        pushHistory();
        clip.transitionType = clampTransitionType(typeEl.value);
        refreshPreviewIfPaused();
      });

      transEl.addEventListener("change", () => commitHistoryGesture());
      transEl.addEventListener("input", (e) => {
        clip.transitionOut = parseFloat(e.target.value) || 0;
        clampAllTransitions(clips);
        e.target.value = String(clip.transitionOut);
        transValue.textContent = `${clip.transitionOut.toFixed(1)}s`;
        updateTotalDuration();
      });
    }

    const actions = document.createElement("div");
    actions.className = "clip-actions";
    const up = document.createElement("button");
    up.type = "button";
    up.className = "btn-up";
    up.title = t("timeline.moveUp");
    up.setAttribute("aria-label", up.title);
    up.disabled = i === 0;
    up.appendChild(svgIcon(["M12 19V5M5 12l7-7 7 7"], 15));
    const down = document.createElement("button");
    down.type = "button";
    down.className = "btn-down";
    down.title = t("timeline.moveDown");
    down.setAttribute("aria-label", down.title);
    down.disabled = i === clips.length - 1;
    down.appendChild(svgIcon(["M12 5v14M5 12l7 7 7-7"], 15));
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "btn-remove danger";
    remove.title = t("timeline.remove");
    remove.setAttribute("aria-label", remove.title);
    remove.appendChild(svgIcon(["M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0-1 14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2L4 6"], 15));
    actions.append(up, down, remove);
    if (clip.id === selectedClipId) clipControlsEl.append(trim, audio, actions);

    row.dataset.length = String(clipLength(clip));
    row.append(thumb, info);

    const waveClip = document.createElement("div");
    waveClip.className = "audio-clip" + (v1SelectionActive && clip.id === selectedClipId ? " is-selected" : "");
    waveClip.dataset.length = String(clipLength(clip));
    waveClip.appendChild(wave);
    waveClip.addEventListener("click", () => {
      selectedClipId = clip.id;
      v1SelectionActive = true;
      audioTrack?.clearSelection();
      audioTrack?.render();
      videoTracks?.clearSelection();
      videoTracks?.render();
      renderTimeline();
      renderInspector();
    });
    audioLaneEl?.appendChild(waveClip);

    trimStart.addEventListener("change", (e) => {
      commitHistoryGesture();
      const next = clampTrim(clip.duration, parseFloat(e.target.value) || 0, clip.trimEnd);
      clip.trimStart = Math.min(next.trimStart, clip.trimEnd - 0.1);
      e.target.value = clip.trimStart.toFixed(1);
      afterTimelineMutation();
    });
    trimEnd.addEventListener("change", (e) => {
      commitHistoryGesture();
      const next = clampTrim(clip.duration, clip.trimStart, parseFloat(e.target.value) || clip.duration);
      clip.trimEnd = Math.max(next.trimEnd, clip.trimStart + 0.1);
      e.target.value = clip.trimEnd.toFixed(1);
      afterTimelineMutation();
    });
    up.addEventListener("click", () => {
      if (i === 0) return;
      pushHistory();
      [clips[i - 1], clips[i]] = [clips[i], clips[i - 1]];
      afterTimelineMutation();
    });
    down.addEventListener("click", () => {
      if (i === clips.length - 1) return;
      pushHistory();
      [clips[i + 1], clips[i]] = [clips[i], clips[i + 1]];
      afterTimelineMutation();
    });
    remove.addEventListener("click", () => {
      pushHistory();
      clips.splice(i, 1);
      afterTimelineMutation();
    });
    muteBtn.addEventListener("click", () => {
      commitHistoryGesture();
      clip.muted = !clip.muted;
      renderTimeline();
      applyActiveClipVolume();
    });
    volume.addEventListener("input", (e) => {
      clip.volume = parseFloat(e.target.value);
      showVolume();
      applyActiveClipVolume();
    });

    clipListEl.appendChild(row);
  });
  if (clipControlsEl.childNodes.length && clipInspectorEl && !clipInspectorEl.contains(clipControlsEl)) {
    clipInspectorEl.appendChild(clipControlsEl);
  }
  updateTotalDuration();
}

function updateMultitrackClass() {
  const extra = (videoTracks?.trackCount() || 1) > 1 || (audioTrack?.trackCount?.() || 2) > 2;
  document.body.classList.toggle("multitrack", extra);
}

function updateTotalDuration() {
  const total = getTotalDuration();
  totalDurationEl.textContent = formatTime(total);
  seekEl.max = total;
  updateMultitrackClass();
  timeDurationEl.textContent = formatTime(total);
}

function renderInspector() {
  if (!clipInspectorEl) return;
  const clip = v1SelectionActive ? clips.find((item) => item.id === selectedClipId) : null;
  clipInspectorEl.replaceChildren();
  inspectorEmptyEl?.classList.toggle("hidden", Boolean(clip) || Boolean(videoTracks?.hasSelection()) || Boolean(audioTrack?.hasSelection()));
  if (!clip) {
    clipInspectorEl.classList.add("hidden");
    return;
  }
  clipInspectorEl.classList.remove("hidden");
  clip.transform = clampTransform(clip.transform);
  const fields = [
    ["speed", "timeline.speed", 0.25, 4, 0.05, clipSpeed(clip)],
    ["fadeIn", "timeline.fadeIn", 0, Math.max(0.1, clipLength(clip)), 0.1, clip.fadeIn || 0],
    ["fadeOut", "timeline.fadeOut", 0, Math.max(0.1, clipLength(clip)), 0.1, clip.fadeOut || 0],
    ["videoFadeIn", "timeline.videoFadeIn", 0, Math.max(0.1, clipLength(clip)), 0.1, clip.videoFadeIn || 0],
    ["videoFadeOut", "timeline.videoFadeOut", 0, Math.max(0.1, clipLength(clip)), 0.1, clip.videoFadeOut || 0],
    ["scale", "timeline.scale", 0.25, 3, 0.05, clip.transform.scale],
    ["x", "timeline.posX", -0.5, 0.5, 0.01, clip.transform.x],
    ["y", "timeline.posY", -0.5, 0.5, 0.01, clip.transform.y],
    ["cropL", "timeline.cropL", 0, 0.45, 0.01, clip.transform.cropL],
    ["cropR", "timeline.cropR", 0, 0.45, 0.01, clip.transform.cropR],
    ["cropT", "timeline.cropT", 0, 0.45, 0.01, clip.transform.cropT],
    ["cropB", "timeline.cropB", 0, 0.45, 0.01, clip.transform.cropB],
  ];
  const defaults = { speed: 1, fadeIn: 0, fadeOut: 0, videoFadeIn: 0, videoFadeOut: 0, scale: 1, x: 0, y: 0, cropL: 0, cropR: 0, cropT: 0, cropB: 0 };
  const formatValue = (key, n) => {
    if (key === "speed") return n.toFixed(2) + "×";
    if (key === "scale") return n.toFixed(2);
    if (key.startsWith("fade") || key.startsWith("videoFade")) return n.toFixed(1) + "s";
    return Math.round(n * 100) + "%";
  };
  fields.forEach(([key, label, min, max, step, value]) => {
    const wrap = document.createElement("label");
    const caption = document.createElement("span");
    caption.className = "slider-caption";
    const captionText = document.createElement("span");
    captionText.textContent = t(label);
    const readout = document.createElement("span");
    readout.className = "slider-value mono";
    readout.textContent = formatValue(key, Number(value));
    caption.append(captionText, readout);
    const input = document.createElement("input");
    input.type = "range";
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(value);
    input.setAttribute("aria-label", t(label));
    input.title = t("tip.reset");
    trackHistoryGesture(input);
    input.addEventListener("change", () => commitHistoryGesture());
    input.addEventListener("dblclick", () => {
      const def = defaults[key];
      if (parseFloat(input.value) === def) return;
      beginHistoryGesture();
      input.value = String(def);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      commitHistoryGesture();
    });
    input.addEventListener("input", () => {
      const next = parseFloat(input.value);
      readout.textContent = formatValue(key, Number.isFinite(next) ? next : 0);
      if (key === "speed") clip.speed = clampSpeed(next);
      else if (key === "fadeIn" || key === "fadeOut" || key === "videoFadeIn" || key === "videoFadeOut") clip[key] = Math.max(0, next);
      else clip.transform = clampTransform({ ...clip.transform, [key]: next });
      updateTotalDuration();
      if (key === "speed") {
        const rowEls = [...clipListEl.querySelectorAll(".clip-row")];
        const waveEls = [...(audioLaneEl?.querySelectorAll(".audio-clip") || [])];
        clips.forEach((item, index) => {
          if (rowEls[index]) rowEls[index].dataset.length = String(clipLength(item));
          if (waveEls[index]) waveEls[index].dataset.length = String(clipLength(item));
        });
        document.dispatchEvent(new Event("timeline-layout"));
      }
      applyActiveClipVolume();
      if (isPlaying && key === "speed") sourceVideo.playbackRate = clipSpeed(clips[activeClipIndex] || clip);
      refreshPreviewIfPaused();
    });
    wrap.append(caption, input);
    clipInspectorEl.appendChild(wrap);
  });
  if (videoTracks && videoTracks.trackCount() > 1) {
    const moveRow = document.createElement("div");
    moveRow.className = "move-track-row";
    const moveLabel = document.createElement("span");
    moveLabel.className = "ctrl-label";
    moveLabel.textContent = t("tracks.moveToOverlay");
    const moveSel = document.createElement("select");
    moveSel.id = "btn-move-to-overlay";
    moveSel.setAttribute("aria-label", t("tracks.moveToOverlay"));
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "—";
    moveSel.appendChild(placeholder);
    for (let tr = 2; tr <= videoTracks.trackCount(); tr++) {
      const opt = document.createElement("option");
      opt.value = String(tr);
      opt.textContent = "V" + tr;
      moveSel.appendChild(opt);
    }
    moveSel.addEventListener("change", () => {
      const tr = parseInt(moveSel.value, 10);
      if (tr >= 2) moveV1ClipToOverlay(clip.id, tr);
    });
    moveRow.append(moveLabel, moveSel);
    clipInspectorEl.appendChild(moveRow);
  }
  if (clipControlsEl.childNodes.length) {
    const speedField = clipInspectorEl.querySelector("label");
    if (speedField) speedField.after(clipControlsEl);
    else clipInspectorEl.appendChild(clipControlsEl);
  }
  renderClipEffects(clip);
}

function currentPlayheadTime() {
  const value = parseFloat(seekEl.value);
  return Number.isFinite(value) ? value : 0;
}

// True when the playhead is driven by the timeline clock instead of V1's <video>:
// past the end of V1, or on a timeline that only has overlay clips.
let tailPlayback = false;
let tailAnchor = { time: 0, at: 0 };

function previewGlobalTime() {
  const seek = currentPlayheadTime();
  if (!clips.length || tailPlayback || activeClipIndex < 0) return seek;
  if (seek > getV1Duration() + 0.001) return seek;
  return sourceTimeToGlobal(activeClipIndex, sourceVideo.currentTime);
}

function stopTailPlayback() {
  tailPlayback = false;
}

function startTailPlayback(from) {
  tailPlayback = true;
  tailAnchor = { time: from, at: performance.now() };
  sourceVideo.pause();
  sourceVideoB.pause();
  rafId = requestAnimationFrame(tailLoop);
}

function tailLoop() {
  if (!isPlaying || !tailPlayback) return;
  const time = tailAnchor.time + (performance.now() - tailAnchor.at) / 1000;
  const total = getTotalDuration();
  if (time >= total - 0.01) {
    finishPlayback();
    return;
  }
  if (!isSeeking) {
    seekEl.value = String(time);
    timeCurrentEl.textContent = formatTime(time);
  }
  drawCurrentFrame();
  audioTrack?.syncPlayback(time, true);
  videoTracks?.syncPlayback(time, true);
  rafId = requestAnimationFrame(tailLoop);
}

async function finishPlayback() {
  isPlaying = false;
  stopTailPlayback();
  sourceVideo.pause();
  audioTrack?.pauseAll();
  videoTracks?.pauseAll();
  iconPlay.classList.remove("hidden");
  iconPause.classList.add("hidden");
  btnPlay.setAttribute("aria-label", t("preview.play"));
  seekEl.value = 0;
  timeCurrentEl.textContent = "0:00";
  try {
    await seekToGlobalTime(0);
    drawCurrentFrame();
    audioTrack?.syncPlayback(0, false);
  } catch (err) {
    console.error(err);
    showFileError("import.mediaError");
  }
}

async function resumePlayback() {
  isPlaying = true;
  iconPlay.classList.add("hidden");
  iconPause.classList.remove("hidden");
  btnPlay.setAttribute("aria-label", t("preview.pause"));
  const from = currentPlayheadTime();
  if (!clips.length || from >= getV1Duration() - 0.001) {
    startTailPlayback(from);
    return;
  }
  stopTailPlayback();
  applyActiveClipVolume();
  await sourceVideo.play();
  playLoop();
}

function splitAtPlayhead() {
  if (!clips.length) return;
  if (!v1SelectionActive || videoTracks?.hasSelection() || audioTrack?.hasSelection()) return;
  const time = currentPlayheadTime();
  const { index, localTime } = globalTimeToClip(time);
  const clip = clips[index];
  const split = splitClipAtSourceTime(clip, localTime, nextClipId);
  if (!split) return;
  pushHistory();
  nextClipId++;
  const left = hydrateClip(split.left);
  const right = hydrateClip(split.right);
  left.effects = copyEffects(clip.effects);
  right.effects = copyEffects(clip.effects);
  clips.splice(index, 1, left, right);
  selectedClipId = right.id;
  afterTimelineMutation({ reset: false });
  seekToGlobalTime(time).then(() => drawCurrentFrame()).catch((err) => console.error(err));
}

function rippleDeleteSelected() {
  if (videoTracks?.deleteSelected()) return;
  if (audioTrack.deleteSelected()) return;
  if (!v1SelectionActive) return;
  const clip = clips.find((item) => item.id === selectedClipId);
  if (!clip) return;
  pushHistory();
  const index = clips.indexOf(clip);
  clips.splice(index, 1);
  selectedClipId = clips[Math.min(index, clips.length - 1)]?.id ?? null;
  afterTimelineMutation();
}

function moveV1ClipToOverlay(clipId, track) {
  const index = clips.findIndex((c) => c.id === clipId);
  if (index < 0 || !videoTracks) return;
  const clip = clips[index];
  hydrateClip(clip);
  const media = mediaOf(clip);
  if (!media) return;
  pushHistory();
  const start = clipGlobalStart(index);
  clips.splice(index, 1);
  videoTracks.addClipFromMedia({
    mediaId: media.id, name: media.file.name, file: media.file, objectUrl: media.objectUrl,
    duration: media.duration, width: media.width, height: media.height, input: media.input, videoTrack: media.videoTrack,
  }, track, start, clip.trimStart, clip.trimEnd);
  selectedClipId = clips[Math.min(index, clips.length - 1)]?.id ?? null;
  v1SelectionActive = false;
  activeClipIndex = -1;
  afterTimelineMutation({ reset: false });
  seekToGlobalTime(currentPlayheadTime()).then(() => drawCurrentFrame()).catch((err) => console.error(err));
}

function moveOverlayToV1() {
  if (!videoTracks?.hasSelection()) return;
  pushHistory();
  const ov = videoTracks.takeSelected();
  let media = mediaLibrary.find((item) => item.id === ov.mediaId);
  if (!media) {
    media = { id: ov.mediaId, file: ov.file, input: ov.input, videoTrack: ov.videoTrack, duration: ov.duration, width: ov.width, height: ov.height, thumbUrl: "", objectUrl: ov.objectUrl };
    mediaLibrary.push(media);
  }
  const clip = hydrateClip({
    id: nextClipId++, mediaId: media.id, trimStart: ov.trimStart, trimEnd: ov.trimEnd, speed: 1,
    volume: 1, muted: false, transitionOut: 0, fadeIn: 0, fadeOut: 0, transform: defaultTransform(),
  });
  clips.push(clip);
  selectedClipId = clip.id;
  v1SelectionActive = true;
  activeClipIndex = -1;
  renderLibrary();
  afterTimelineMutation({ reset: false });
  seekToGlobalTime(currentPlayheadTime()).then(() => drawCurrentFrame()).catch((err) => console.error(err));
}

function duplicateSelected() {
  if (!v1SelectionActive || videoTracks?.hasSelection() || audioTrack?.hasSelection()) return;
  const index = clips.findIndex((item) => item.id === selectedClipId);
  if (index < 0) return;
  const clip = clips[index];
  pushHistory();
  const copy = hydrateClip({
    ...clip,
    id: nextClipId++,
    transform: clampTransform({ ...clip.transform }),
    effects: copyEffects(clip.effects),
  });
  clips.splice(index + 1, 0, copy);
  selectedClipId = copy.id;
  afterTimelineMutation();
}

function isTypingTarget(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

async function nudgePlayhead(delta) {
  if (!hasAnyVideo()) return;
  const next = Math.max(0, Math.min(getTotalDuration(), currentPlayheadTime() + delta));
  seekEl.value = String(next);
  timeCurrentEl.textContent = formatTime(next);
  try {
    await seekToGlobalTime(next);
    drawCurrentFrame();
  } catch (err) {
    console.error(err);
  }
}

// ============================================================
// TEXT OVERLAYS
// ============================================================
btnAddOverlay.addEventListener("click", () => {
  overlays.push({
    id: nextOverlayId++,
    text: t("overlay.default"),
    start: 0,
    end: Math.min(3, getTotalDuration() || 3),
    color: "#ffffff",
    position: "bottom",
    size: 1,
  });
  renderOverlays();
  refreshPreviewIfPaused();
});

function renderOverlays() {
  overlayListEl.replaceChildren();
  overlays.forEach((ov) => {
    const row = document.createElement("div");
    row.className = "overlay-row";

    const text = document.createElement("input");
    text.type = "text";
    text.className = "ov-text";
    text.value = ov.text;
    text.placeholder = t("overlay.placeholder");

    const start = document.createElement("input");
    start.type = "number";
    start.className = "ov-start";
    start.min = "0";
    start.step = "0.1";
    start.value = ov.start.toFixed(1);
    start.title = t("overlay.start");
    start.setAttribute("aria-label", t("overlay.start"));

    const arrow = document.createElement("span");
    arrow.className = "mono";
    arrow.style.color = "var(--ink-soft)";
    arrow.style.fontSize = "0.75rem";
    arrow.textContent = "→";

    const end = document.createElement("input");
    end.type = "number";
    end.className = "ov-end";
    end.min = "0";
    end.step = "0.1";
    end.value = ov.end.toFixed(1);
    end.title = t("overlay.end");
    end.setAttribute("aria-label", t("overlay.end"));

    const position = document.createElement("select");
    position.className = "ov-position";
    [["top", "overlay.top"], ["center", "overlay.center"], ["bottom", "overlay.bottom"]].forEach(([value, key]) => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = t(key);
      if (ov.position === value) option.selected = true;
      position.appendChild(option);
    });

    const color = document.createElement("input");
    color.type = "color";
    color.className = "ov-color";
    color.value = ov.color;
    color.title = t("overlay.color");
    color.setAttribute("aria-label", t("overlay.color"));

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "overlay-remove";
    remove.title = t("overlay.remove");
    remove.setAttribute("aria-label", remove.title);
    remove.appendChild(svgIcon(["M18 6 6 18M6 6l12 12"]));

    const size = document.createElement("input");
    size.type = "range";
    size.className = "ov-size";
    size.min = "0.5";
    size.max = "2.5";
    size.step = "0.1";
    size.value = String(clampOverlaySize(ov.size));
    size.title = t("overlay.size");
    size.setAttribute("aria-label", t("overlay.size"));

    row.append(text, start, arrow, end, position, size, color, remove);

    text.addEventListener("input", (e) => { ov.text = e.target.value; refreshPreviewIfPaused(); });
    start.addEventListener("change", (e) => { ov.start = Math.max(0, parseFloat(e.target.value) || 0); refreshPreviewIfPaused(); });
    end.addEventListener("change", (e) => { ov.end = Math.max(ov.start + 0.1, parseFloat(e.target.value) || ov.start + 1); refreshPreviewIfPaused(); });
    position.addEventListener("change", (e) => { ov.position = e.target.value; refreshPreviewIfPaused(); });
    color.addEventListener("input", (e) => { ov.color = e.target.value; refreshPreviewIfPaused(); });
    size.addEventListener("input", (e) => { ov.size = clampOverlaySize(e.target.value); refreshPreviewIfPaused(); });
    remove.addEventListener("click", () => {
      overlays = overlays.filter((o) => o.id !== ov.id);
      renderOverlays();
      refreshPreviewIfPaused();
    });
    overlayListEl.appendChild(row);
  });
}

// ============================================================
// FILTERS
// ============================================================
const FILTER_PRESETS = {
  none: { brightness: 100, contrast: 100, saturate: 100, hue: 0, temperature: 0, tint: 0, vignette: 0 },
  warm: { brightness: 108, contrast: 105, saturate: 118, hue: 0, temperature: 18, tint: 0, vignette: 8 },
  cool: { brightness: 100, contrast: 108, saturate: 88, hue: 0, temperature: -16, tint: 0, vignette: 6 },
  bw: { brightness: 105, contrast: 112, saturate: 0, hue: 0, temperature: 0, tint: 0, vignette: 12 },
};

function applyPreset(name) {
  const p = FILTER_PRESETS[name];
  if (!p) return;
  filterBrightnessEl.value = p.brightness;
  filterContrastEl.value = p.contrast;
  filterSaturateEl.value = p.saturate;
  filterHueEl.value = p.hue;
  filterTemperatureEl.value = p.temperature;
  filterTintEl.value = p.tint;
  filterVignetteEl.value = p.vignette;
  refreshFilterReadouts();
}

filterPresetEl.addEventListener("change", () => {
  if (filterPresetEl.value !== "custom") applyPreset(filterPresetEl.value);
  refreshPreviewIfPaused();
});
const filterDefaults = new Map([filterBrightnessEl, filterContrastEl, filterSaturateEl, filterHueEl, filterTemperatureEl, filterTintEl, filterVignetteEl].map((el) => [el, el.value]));
const filterReadouts = new Map();
filterDefaults.forEach((def, el) => {
  const readout = document.createElement("span");
  readout.className = "slider-value mono";
  el.closest("label")?.appendChild(readout);
  filterReadouts.set(el, readout);
  el.title = t("tip.reset");
  el.addEventListener("dblclick", () => {
    if (el.value === def) return;
    el.value = def;
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
});

function refreshFilterReadouts() {
  filterReadouts.forEach((readout, el) => { readout.textContent = el.value; });
}
refreshFilterReadouts();

[filterBrightnessEl, filterContrastEl, filterSaturateEl, filterHueEl, filterTemperatureEl, filterTintEl, filterVignetteEl].forEach((el) => {
  el.addEventListener("input", () => {
    filterPresetEl.value = "custom";
    refreshPreviewIfPaused();
    refreshFilterReadouts();
  });
});

function getCanvasFilter() {
  return `brightness(${filterBrightnessEl.value}%) contrast(${filterContrastEl.value}%) saturate(${filterSaturateEl.value}%) hue-rotate(${clampHue(filterHueEl.value)}deg)`;
}

function applyGradeAndVignette(targetCtx, w, h) {
  const temperature = clampGradeShift(filterTemperatureEl.value);
  const tint = clampGradeShift(filterTintEl.value);
  if (temperature || tint) {
    const image = targetCtx.getImageData(0, 0, w, h);
    const data = image.data;
    for (let i = 0; i < data.length; i += 4) {
      data[i] = Math.max(0, Math.min(255, data[i] + temperature));
      data[i + 1] = Math.max(0, Math.min(255, data[i + 1] + tint));
      data[i + 2] = Math.max(0, Math.min(255, data[i + 2] - temperature));
    }
    targetCtx.putImageData(image, 0, 0);
  }
  const vignette = Math.max(0, Math.min(80, Number(filterVignetteEl.value) || 0)) / 100;
  if (vignette > 0) {
    const gradient = targetCtx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.25, w / 2, h / 2, Math.max(w, h) * 0.72);
    gradient.addColorStop(0, "rgba(0,0,0,0)");
    gradient.addColorStop(1, `rgba(0,0,0,${vignette})`);
    targetCtx.fillStyle = gradient;
    targetCtx.fillRect(0, 0, w, h);
  }
}

function drawWipeLayer(targetCtx, layer, w, h, progress) {
  targetCtx.save();
  targetCtx.beginPath();
  targetCtx.rect(0, 0, w * Math.max(0, Math.min(1, progress)), h);
  targetCtx.clip();
  targetCtx.drawImage(layer, 0, 0);
  targetCtx.restore();
}

function drawWipe(targetCtx, source, sw, sh, w, h, progress, clip) {
  targetCtx.save();
  targetCtx.beginPath();
  targetCtx.rect(0, 0, w * Math.max(0, Math.min(1, progress)), h);
  targetCtx.clip();
  drawSourceTransformed(targetCtx, source, sw, sh, w, h, 1, clip?.transform);
  targetCtx.restore();
}

// ============================================================
// TIMELINE MATH — convert a global playhead time into
// (clip index, local time within that clip's source file)
// ============================================================
function globalTimeToClip(t) {
  // Walk forward so a time inside a transition overlap maps to the outgoing clip,
  // which is the one that draws the transition.
  for (let i = 0; i < clips.length; i++) {
    const start = clipGlobalStart(i);
    if (t < start + clipLength(clips[i]) - 1e-6 || i === clips.length - 1) {
      const len = clipLength(clips[i]);
      const local = clips[i].trimStart + Math.max(0, Math.min(len, t - start)) * clipSpeed(clips[i]);
      return { index: i, localTime: local, clipGlobalStart: start };
    }
  }
  return { index: -1, localTime: 0, clipGlobalStart: 0 };
}

function clipGlobalStart(index) {
  let acc = 0;
  for (let i = 0; i < index; i++) {
    acc += clipLength(clips[i]);
    acc -= (clips[i].transitionOut || 0);
  }
  return acc;
}

function sourceTimeToGlobal(index, sourceTime) {
  const clip = clips[index];
  if (!clip) return 0;
  return clipGlobalStart(index) + Math.max(0, (sourceTime - clip.trimStart) / clipSpeed(clip));
}

// ============================================================
// OVERLAY DRAWING
// ============================================================
function drawOverlaysAt(globalTime) {
  drawOverlaysOnContext(ctx, canvas.width, canvas.height, globalTime);
}

// ============================================================
// PREVIEW PLAYBACK
// ============================================================
function applyActiveClipVolume() {
  const clip = clips[activeClipIndex];
  if (!clip) return;
  const fade = audioFadeGain(clip, sourceVideo.currentTime || clip.trimStart);
  sourceVideo.volume = (clip.muted ? 0 : clip.volume * fade) * (audioTrack ? audioTrack.a1Gain() : 1);
  sourceVideo.playbackRate = clipSpeed(clip);
  const v = audioTrack?.trackVoice("a1");
  if (v) syncMediaVoiceFilter(sourceVideo, v.enabled, v.strength);
}

function resetPlayhead() {
  isPlaying = false;
  stopTailPlayback();
  audioTrack?.pauseAll();
  videoTracks?.pauseAll();
  activeClipIndex = -1;
  iconPlay.classList.remove("hidden");
  iconPause.classList.add("hidden");
  btnPlay.setAttribute("aria-label", t("preview.play"));
  cancelAnimationFrame(rafId);
  seekEl.value = 0;
  timeCurrentEl.textContent = "0:00";
  updateTotalDuration();
  seekToGlobalTime(0).then(() => drawCurrentFrame()).catch((err) => {
    console.error(err);
    if (sourceVideo.readyState >= 2) drawCurrentFrame();
    else showFileError("import.mediaError");
  });
}

async function loadClipInto(media, clip) {
  hydrateClip(clip);
  if (media.dataset.mediaId === String(clip.mediaId) && media.readyState >= 1) {
    media.playbackRate = clipSpeed(clip);
    return;
  }
  const pending = waitForMediaEvent(media, "loadedmetadata");
  media.src = clip.objectUrl;
  media.dataset.mediaId = String(clip.mediaId);
  await pending;
  media.playbackRate = clipSpeed(clip);
}

async function seekToGlobalTime(time) {
  const { index, localTime } = globalTimeToClip(time);
  if (index !== -1) {
    if (index !== activeClipIndex) {
      activeClipIndex = index;
      await loadClipInto(sourceVideo, clips[index]);
      applyActiveClipVolume();
      transitionPrepared = false;
      preloadedForClip = -1;
      sourceVideoB.pause();
    }
    await seekMedia(sourceVideo, localTime);
  }
  await videoTracks?.seekTo(time);
  audioTrack?.syncPlayback(time, isPlaying);
}

let transitionPrepared = false;
let preloadedForClip = -1; // which clip index we've already preloaded sourceVideoB for

function drawSourceTransformed(targetCtx, source, sw, sh, w, h, alpha, transform) {
  if (!source || alpha <= 0) return;
  const tf = clampTransform(transform);
  const sx = sw * tf.cropL;
  const sy = sh * tf.cropT;
  const cw = Math.max(1, sw * (1 - tf.cropL - tf.cropR));
  const ch = Math.max(1, sh * (1 - tf.cropT - tf.cropB));
  const fit = Math.min(w / cw, h / ch) * tf.scale;
  const dw = cw * fit, dh = ch * fit;
  const dx = (w - dw) / 2 + tf.x * w;
  const dy = (h - dh) / 2 + tf.y * h;
  targetCtx.globalAlpha = alpha;
  targetCtx.drawImage(source, sx, sy, cw, ch, dx, dy, dw, dh);
  targetCtx.globalAlpha = 1;
}

const layerCanvases = new Map();
function layerCanvas(name, w, h) {
  let c = layerCanvases.get(name);
  if (!c) {
    c = document.createElement("canvas");
    layerCanvases.set(name, c);
  }
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  return c;
}

/** Draw one clip (transform + its effect stack) on an opaque black layer and return it. */
function renderClipLayer(name, source, sw, sh, w, h, clip, time) {
  const layer = layerCanvas(name, w, h);
  const lctx = layer.getContext("2d");
  lctx.save();
  lctx.filter = "none";
  lctx.globalAlpha = 1;
  lctx.fillStyle = "#000";
  lctx.fillRect(0, 0, w, h);
  if (source) drawSourceTransformed(lctx, source, sw, sh, w, h, 1, clip?.transform);
  lctx.restore();
  applyEffectStack(layer, clip?.effects, time);
  return layer;
}

function clipHasEffects(clip) {
  return Boolean(clip?.effects?.length);
}

function drawVideoLetterboxed(video, w, h, alpha, clip) {
  if (video.readyState < 2 || alpha <= 0) return;
  const vw = video.videoWidth || w, vh = video.videoHeight || h;
  if (!clipHasEffects(clip)) {
    drawSourceTransformed(ctx, video, vw, vh, w, h, alpha, clip?.transform);
    return;
  }
  const time = sourceTimeToGlobal(clips.indexOf(clip), video.currentTime);
  const layer = renderClipLayer("preview-" + (clip?.id ?? "x"), video, vw, vh, w, h, clip, time);
  ctx.globalAlpha = alpha;
  ctx.drawImage(layer, 0, 0);
  ctx.globalAlpha = 1;
}

function activeLut() {
  return customLuts.find((item) => item.id === activeLutId) || null;
}

function finishFrame(targetCtx, w, h) {
  applyGradeAndVignette(targetCtx, w, h);
  colorGradeUi?.applyToCanvas(targetCtx.canvas);
  const lut = activeLut();
  if (lut) applyLutToCanvas(targetCtx.canvas, lut.lut, lutIntensity);
}

/** Composite a custom luma transition between two rendered layers onto targetCtx. */
function drawLumaTransition(targetCtx, fromLayer, toLayer, mask, progress) {
  const w = targetCtx.canvas.width, h = targetCtx.canvas.height;
  const lctx = fromLayer.getContext("2d", { willReadFrequently: true });
  const base = lctx.getImageData(0, 0, w, h);
  if (toLayer && mask) {
    const next = toLayer.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, w, h);
    lumaBlend(base, next, mask, progress);
  }
  const out = layerCanvas("luma-out", w, h);
  out.getContext("2d").putImageData(base, 0, 0);
  targetCtx.drawImage(out, 0, 0);
}

function transitionMask(type) {
  if (!type.startsWith("luma:")) return null;
  const id = type.slice(5);
  return customTransitions.find((item) => item.id === id) || null;
}

function preloadNextClipForTransition() {
  const clip = clips[activeClipIndex];
  if (!clip || !clip.transitionOut || activeClipIndex >= clips.length - 1) return;
  if (preloadedForClip === activeClipIndex) return;
  preloadedForClip = activeClipIndex;
  const next = clips[activeClipIndex + 1];
  hydrateClip(next);
  sourceVideoB.src = next.objectUrl;
  sourceVideoB.dataset.mediaId = String(next.mediaId);
  sourceVideoB.playbackRate = clipSpeed(next);
  sourceVideoB.load();
}

async function activateTransition() {
  transitionPrepared = true;
  const nextClip = clips[activeClipIndex + 1];
  if (!nextClip) return;
  try {
    if (sourceVideoB.readyState < 1) await waitForMetadata(sourceVideoB);
    await seekMedia(sourceVideoB, nextClip.trimStart);
    if (isPlaying) sourceVideoB.play().catch(() => {});
    else drawCurrentFrame(); // paused: redraw once the incoming clip is ready
  } catch (err) {
    console.error(err);
  }
}

function drawCurrentFrame() {
  const w = canvas.width, h = canvas.height;
  ctx.save();
  ctx.filter = getCanvasFilter();
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, w, h);

  const clip = clips[activeClipIndex];
  const transDur = clip ? (clip.transitionOut || 0) : 0;
  const hasNext = activeClipIndex >= 0 && activeClipIndex < clips.length - 1;
  const timeLeft = clip ? (clip.trimEnd - sourceVideo.currentTime) / clipSpeed(clip) : Infinity;
  const inTransition = hasNext && transDur > 0 && timeLeft <= transDur && timeLeft > -0.2;
  if (hasNext && transDur > 0 && timeLeft <= transDur + 0.6) preloadNextClipForTransition();

  if (inTransition) {
    if (!transitionPrepared) activateTransition();
    const p = Math.max(0, Math.min(1, 1 - timeLeft / transDur));
    const nextClip = clips[activeClipIndex + 1];
    const type = clampTransitionType(clip.transitionType);
    const outAlpha = videoFadeAlpha(clip, sourceVideo.currentTime);
    const inAlpha = videoFadeAlpha(nextClip, sourceVideoB.currentTime || nextClip.trimStart);
    const mask = transitionMask(type);
    if (type.startsWith("luma:")) {
      const timeA = sourceTimeToGlobal(activeClipIndex, sourceVideo.currentTime);
      const fromLayer = renderClipLayer("tr-a", sourceVideo.readyState >= 2 ? sourceVideo : null, sourceVideo.videoWidth || w, sourceVideo.videoHeight || h, w, h, clip, timeA);
      const toLayer = sourceVideoB.readyState >= 2
        ? renderClipLayer("tr-b", sourceVideoB, sourceVideoB.videoWidth || w, sourceVideoB.videoHeight || h, w, h, nextClip, timeA)
        : null;
      drawLumaTransition(ctx, fromLayer, toLayer, mask, p);
    } else if (type === "wipe") {
      drawVideoLetterboxed(sourceVideo, w, h, outAlpha, clip);
      if (sourceVideoB.readyState >= 2) {
        if (clipHasEffects(nextClip)) {
          const timeB = sourceTimeToGlobal(activeClipIndex + 1, sourceVideoB.currentTime || nextClip.trimStart);
          drawWipeLayer(ctx, renderClipLayer("wipe-b", sourceVideoB, sourceVideoB.videoWidth || w, sourceVideoB.videoHeight || h, w, h, nextClip, timeB), w, h, p);
        } else {
          drawWipe(ctx, sourceVideoB, sourceVideoB.videoWidth || w, sourceVideoB.videoHeight || h, w, h, p, nextClip);
        }
      }
    } else if (type === "fadeblack") {
      if (p < 0.5) drawVideoLetterboxed(sourceVideo, w, h, outAlpha * (1 - p * 2), clip);
      else drawVideoLetterboxed(sourceVideoB, w, h, inAlpha * ((p - 0.5) * 2), nextClip);
    } else {
      drawVideoLetterboxed(sourceVideo, w, h, outAlpha * (1 - p), clip);
      drawVideoLetterboxed(sourceVideoB, w, h, inAlpha * p, nextClip);
    }
  } else {
    if (transitionPrepared) { sourceVideoB.pause(); transitionPrepared = false; }
    const v1Dur = getV1Duration();
    const curGlobal = previewGlobalTime();
    if (clip && sourceVideo.readyState >= 2 && curGlobal < v1Dur - 0.001) {
      drawVideoLetterboxed(sourceVideo, w, h, videoFadeAlpha(clip, sourceVideo.currentTime), clip);
    }
  }

  const globalTime = previewGlobalTime();
  videoTracks?.drawOnContext(ctx, w, h, globalTime);
  ctx.restore();
  finishFrame(ctx, w, h);
  applyActiveClipVolume();
  drawOverlaysAt(globalTime);
}

btnPlay.addEventListener("click", async () => {
  if (!hasAnyVideo()) return;
  if (isPlaying) {
    isPlaying = false;
    stopTailPlayback();
    sourceVideo.pause();
    sourceVideoB.pause();
    audioTrack.pauseAll();
    videoTracks?.pauseAll();
    iconPlay.classList.remove("hidden");
    iconPause.classList.add("hidden");
    btnPlay.setAttribute("aria-label", t("preview.play"));
    cancelAnimationFrame(rafId);
    return;
  }
  try {
    if (currentPlayheadTime() >= getTotalDuration() - 0.02) {
      seekEl.value = 0;
      await seekToGlobalTime(0);
    } else if (clips.length && activeClipIndex === -1) {
      await seekToGlobalTime(currentPlayheadTime());
    }
    await resumePlayback();
  } catch (err) {
    console.error(err);
    isPlaying = false;
    stopTailPlayback();
    audioTrack.pauseAll();
    videoTracks?.pauseAll();
    iconPlay.classList.remove("hidden");
    iconPause.classList.add("hidden");
    btnPlay.setAttribute("aria-label", t("preview.play"));
    showFileError("import.mediaError");
  }
});

function playLoop() {
  if (!isPlaying) return;
  if (tailPlayback) return;
  const clip = clips[activeClipIndex];
  if (clip && sourceVideo.currentTime >= clip.trimEnd - 0.03) {
    advanceToNextClip();
    return;
  }
  const globalTime = sourceTimeToGlobal(activeClipIndex, sourceVideo.currentTime);
  if (!isSeeking) {
    seekEl.value = globalTime;
    timeCurrentEl.textContent = formatTime(globalTime);
  }
  drawCurrentFrame();
  audioTrack.syncPlayback(globalTime, true);
  videoTracks?.syncPlayback(globalTime, true);
  rafId = requestAnimationFrame(playLoop);
}

async function advanceToNextClip() {
  sourceVideo.pause();
  if (activeClipIndex >= clips.length - 1) {
    if (isPlaying && getTotalDuration() > getV1Duration() + 0.02) {
      seekEl.value = String(getV1Duration());
      startTailPlayback(getV1Duration());
      return;
    }
    await finishPlayback();
    return;
  }
  activeClipIndex++;
  const clip = clips[activeClipIndex];
  const startAt = playbackStartAfterFade(clip, incomingFadeDuration(clips, activeClipIndex));
  try {
    await loadClipInto(sourceVideo, clip);
    applyActiveClipVolume();
    transitionPrepared = false;
    preloadedForClip = -1;
    sourceVideoB.pause();
    await seekMedia(sourceVideo, startAt);
    if (isPlaying) {
      applyActiveClipVolume();
      await sourceVideo.play();
      if (isPlaying) {
        rafId = requestAnimationFrame(playLoop);
      } else {
        sourceVideo.pause();
        audioTrack.pauseAll();
        videoTracks?.pauseAll();
      }
    } else {
      audioTrack.pauseAll();
      videoTracks?.pauseAll();
    }
  } catch (err) {
    console.error(err);
    isPlaying = false;
    audioTrack.pauseAll();
    videoTracks?.pauseAll();
    iconPlay.classList.remove("hidden");
    iconPause.classList.add("hidden");
    btnPlay.setAttribute("aria-label", t("preview.play"));
    showFileError("import.mediaError");
  }
}

seekEl.addEventListener("input", () => {
  isSeeking = true;
  timeCurrentEl.textContent = formatTime(parseFloat(seekEl.value));
});
seekEl.addEventListener("change", async () => {
  const wasPlaying = isPlaying;
  if (wasPlaying) { sourceVideo.pause(); isPlaying = false; stopTailPlayback(); cancelAnimationFrame(rafId); }
  try {
    await seekToGlobalTime(parseFloat(seekEl.value));
    drawCurrentFrame();
  } catch (err) {
    console.error(err);
    showFileError("import.mediaError");
  }
  isSeeking = false;
  audioTrack.syncPlayback(parseFloat(seekEl.value) || 0, false);
  if (wasPlaying) {
    try {
      await resumePlayback();
    } catch (err) {
      console.error(err);
      isPlaying = false;
      videoTracks?.pauseAll();
      audioTrack?.pauseAll();
    }
  } else {
    videoTracks?.syncPlayback(parseFloat(seekEl.value) || 0, false);
    iconPlay.classList.remove("hidden");
    iconPause.classList.add("hidden");
    btnPlay.setAttribute("aria-label", t("preview.play"));
  }
});

// ============================================================
// EXPORT — walks the timeline clip by clip, decoding real frames
// and audio via Mediabunny, drawing each frame (with filters and
// any active text overlay) onto an export canvas, and feeding the
// result into a new muxed video file for download.
// ============================================================
function setExportProgress(frac) {
  exportProgressWrap.classList.remove("hidden");
  exportProgressBar.style.width = `${Math.round(frac * 100)}%`;
}

function setExportStatus(key, className) {
  exportStatusKey = key;
  exportStatusEl.className = className ? `mono export-status ${className}` : "mono export-status";
  exportStatusEl.textContent = key ? t(key) : "";
}

function updateExportButtons() {
  const disabled = !hasAnyVideo() || Boolean(exportAbort);
  btnExport.disabled = disabled;
  if (btnExportAvi) btnExportAvi.disabled = disabled;
  topbarExportButtons.forEach((btn) => { btn.disabled = disabled; });
}

function setExportUiRunning(running) {
  updateExportButtons();
  btnCancelExport.classList.toggle("hidden", !running);
}

function canvasToJpeg(canvas, quality = 0.85) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(async (blob) => {
      if (!blob) return reject(new Error("jpeg"));
      resolve(new Uint8Array(await blob.arrayBuffer()));
    }, "image/jpeg", quality);
  });
}

/** Convert collected audio buffers to interleaved 16-bit PCM at a fixed rate/channel count. */
async function audioBuffersToPcm(buffers, sampleRate, channels, duration) {
  const total = Math.max(1, Math.round(duration * sampleRate));
  const offline = new OfflineAudioContext(channels, total, sampleRate);
  let at = 0;
  for (const buf of buffers) {
    if (at >= total) break;
    const src = offline.createBufferSource();
    src.buffer = buf;
    src.connect(offline.destination);
    src.start(at / sampleRate);
    at += buf.length * (sampleRate / buf.sampleRate);
  }
  const rendered = await offline.startRendering();
  const pcm = new Int16Array(total * channels);
  for (let ch = 0; ch < channels; ch++) {
    const data = rendered.getChannelData(Math.min(ch, rendered.numberOfChannels - 1));
    for (let i = 0; i < total; i++) {
      const v = Math.max(-1, Math.min(1, data[i]));
      pcm[i * channels + ch] = Math.round(v < 0 ? v * 0x8000 : v * 0x7fff);
    }
  }
  return pcm;
}

async function silentAudioBuffer(seconds, sampleRate, numberOfChannels) {
  const ctx2 = new OfflineAudioContext(numberOfChannels, Math.ceil(seconds * sampleRate), sampleRate);
  return ctx2.createBuffer(numberOfChannels, Math.ceil(seconds * sampleRate), sampleRate);
}

async function cancelActiveOutput() {
  const output = outputRef;
  outputRef = null;
  if (!output) return;
  try { await output.cancel(); } catch (err) { console.error(err); }
}

btnCancelExport.addEventListener("click", () => {
  exportAbort?.abort();
});

btnExport.addEventListener("click", () => startExport("mp4"));
btnExportAvi?.addEventListener("click", () => startExport("avi"));
topbarExportButtons.forEach((btn) => btn.addEventListener("click", () => startExport(btn.dataset.export)));

async function startExport(requestedFormat) {
  if (!hasAnyVideo() || exportAbort) return;
  const wantAvi = requestedFormat === "avi";
  exportAbort = new AbortController();
  const { signal } = exportAbort;
  setExportUiRunning(true);
  setExportStatus("export.preparing");
  setExportProgress(0);

  try {
    const mp4Video = await getFirstEncodableVideoCodec(new Mp4OutputFormat().getSupportedVideoCodecs());
    throwIfAborted(signal);
    const useMp4 = !!mp4Video;
    const outputFormat = useMp4 ? new Mp4OutputFormat() : new WebMOutputFormat();
    const videoCodec = useMp4 ? mp4Video : await getFirstEncodableVideoCodec(outputFormat.getSupportedVideoCodecs());
    const audioCodec = await getFirstEncodableAudioCodec(outputFormat.getSupportedAudioCodecs());
    throwIfAborted(signal);

    const firstDim = clips[0] || videoTracks?.firstDimensions() || { width: 1280, height: 720 };
    const evenDim = (n) => Math.max(2, Math.floor((Number(n) || 0) / 2) * 2);
    const outWidth = evenDim(firstDim.width);
    const outHeight = evenDim(firstDim.height);
    const exportCanvas = document.createElement("canvas");
    exportCanvas.width = outWidth;
    exportCanvas.height = outHeight;
    const exportCtx = exportCanvas.getContext("2d");

    const output = wantAvi ? null : new Output({ format: outputFormat, target: new BufferTarget() });
    outputRef = output;

    let videoSource = null;
    if (output) {
      videoSource = new CanvasSource(exportCanvas, { codec: videoCodec, quality: new Quality("high") });
      output.addVideoTrack(videoSource);
    }
    const aviFrames = [];
    const aviAudio = [];

    let audioSource = null;
    let targetSampleRate = 44100, targetChannels = 2;
    if (wantAvi || audioCodec) {
      for (const clip of clips) {
        throwIfAborted(signal);
        const track = await clip.input.getPrimaryAudioTrack();
        if (track) {
          targetSampleRate = await track.getSampleRate();
          targetChannels = await track.getNumberOfChannels();
          break;
        }
      }
      if (!wantAvi) {
        audioSource = new AudioBufferSource({ codec: audioCodec, quality: new Quality("high") });
        output.addAudioTrack(audioSource);
      }
    }
    const collectAudio = wantAvi || Boolean(audioSource);
    const a1Pieces = [];
    let a1Cursor = 0;
    const keepA1 = (buffer) => {
      a1Pieces.push({ start: a1Cursor, buffer });
      a1Cursor += buffer.duration;
    };

    if (output) await output.start();
    throwIfAborted(signal);

    const totalDuration = getTotalDuration();
    const v1Duration = getV1Duration();
    const overlaySinks = videoTracks ? await videoTracks.prepareExportSinks(outWidth) : new Map();
    let processedDuration = 0;

    function drawCanvasLetterboxed(srcCanvas, w, h, alpha, clip, time = 0) {
      if (!srcCanvas || alpha <= 0) return;
      if (clipHasEffects(clip)) {
        const layer = renderClipLayer("export-" + clip.id, srcCanvas, srcCanvas.width, srcCanvas.height, w, h, clip, time);
        exportCtx.globalAlpha = alpha;
        exportCtx.drawImage(layer, 0, 0);
        exportCtx.globalAlpha = 1;
        return;
      }
      drawSourceTransformed(exportCtx, srcCanvas, srcCanvas.width, srcCanvas.height, w, h, alpha, clip?.transform);
    }

    async function retimeAudioBuffer(buf, speed) {
      if (Math.abs(speed - 1) < 0.001) return buf;
      const frames = Math.max(1, Math.round(buf.length / speed));
      const offline = new OfflineAudioContext(buf.numberOfChannels, frames, buf.sampleRate);
      const src = offline.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = speed;
      src.connect(offline.destination);
      src.start();
      return offline.startRendering();
    }

    function applyClipAudioGain(buf, clip, sourceTime) {
      const fade = audioFadeGain(clip, sourceTime);
      const gain = (clip.muted ? 0 : clip.volume) * fade;
      if (gain === 1) return buf;
      for (let ch = 0; ch < buf.numberOfChannels; ch++) {
        const data = buf.getChannelData(ch);
        for (let i = 0; i < data.length; i++) data[i] *= gain;
        buf.copyToChannel(data, ch);
      }
      return buf;
    }

    for (let ci = 0; ci < clips.length; ci++) {
      throwIfAborted(signal);
      const clip = clips[ci];
      hydrateClip(clip);
      const speed = clipSpeed(clip);
      const transIn = ci > 0 ? (clips[ci - 1].transitionOut || 0) : 0;
      const transOut = ci < clips.length - 1 ? (clip.transitionOut || 0) : 0;
      const globalStart = processedDuration;
      const normalStart = clip.trimStart + transIn * speed;
      const normalEnd = clip.trimEnd - transOut * speed;

      const decodable = await clip.videoTrack.canDecode();
      if (decodable && normalEnd > normalStart) {
        const sink = new VideoSampleSink(clip.videoTrack);
        for await (const sample of sink.samples(normalStart, normalEnd)) {
          try {
            throwIfAborted(signal);
            exportCtx.save();
            exportCtx.filter = getCanvasFilter();
            exportCtx.fillStyle = "#000";
            exportCtx.fillRect(0, 0, outWidth, outHeight);
            const frame = document.createElement("canvas");
            frame.width = sample.displayWidth;
            frame.height = sample.displayHeight;
            sample.draw(frame.getContext("2d"), 0, 0, frame.width, frame.height);
            if (clipHasEffects(clip)) {
              const time = globalStart + Math.max(0, (sample.timestamp - normalStart) / speed);
              const layer = renderClipLayer("export-clip", frame, frame.width, frame.height, outWidth, outHeight, clip, time);
              exportCtx.globalAlpha = videoFadeAlpha(clip, sample.timestamp);
              exportCtx.drawImage(layer, 0, 0);
              exportCtx.globalAlpha = 1;
            } else {
              drawSourceTransformed(
                exportCtx, frame, frame.width, frame.height,
                outWidth, outHeight, videoFadeAlpha(clip, sample.timestamp), clip.transform
              );
            }
            const globalTime = globalStart + Math.max(0, (sample.timestamp - normalStart) / speed);
            if (videoTracks) await videoTracks.drawExportOverlays(exportCtx, outWidth, outHeight, globalTime, overlaySinks);
            exportCtx.restore();
            finishFrame(exportCtx, outWidth, outHeight);

            drawOverlaysOnContext(exportCtx, outWidth, outHeight, globalTime);

            const outTimestamp = globalStart + Math.max(0, (sample.timestamp - normalStart) / speed);
            if (wantAvi) aviFrames.push({ time: outTimestamp, data: await canvasToJpeg(exportCanvas) });
            else await videoSource.add(outTimestamp, Math.max(1 / 120, (sample.duration || 1 / 30) / speed));

            processedDuration = Math.max(processedDuration, outTimestamp);
            setExportProgress(totalDuration ? processedDuration / totalDuration : 0);
          } finally {
            sample.close();
          }
        }
      }

      if (transOut > 0 && ci < clips.length - 1) {
        const nextClip = clips[ci + 1];
        const fps = 20;
        const steps = Math.max(1, Math.round(transOut * fps));
        const thisSink = decodable ? new CanvasSink(clip.videoTrack, { width: outWidth }) : null;
        const nextDecodable = await nextClip.videoTrack.canDecode();
        const nextSink = nextDecodable ? new CanvasSink(nextClip.videoTrack, { width: outWidth }) : null;
        const blendStart = globalStart + Math.max(0, (normalEnd - normalStart) / speed);

        for (let s = 0; s <= steps; s++) {
          throwIfAborted(signal);
          const frac = s / steps;
          const tThis = clip.trimEnd - transOut * speed + frac * transOut * speed;
          const tNext = nextClip.trimStart + frac * transOut * clipSpeed(nextClip);

          exportCtx.save();
          exportCtx.filter = getCanvasFilter();
          exportCtx.fillStyle = "#000";
          exportCtx.fillRect(0, 0, outWidth, outHeight);

          const resThis = thisSink ? await thisSink.getCanvas(tThis) : null;
          throwIfAborted(signal);
          const type = clampTransitionType(clip.transitionType);
          const thisCanvas = resThis ? resThis.canvas : null;
          const resNext = nextSink ? await nextSink.getCanvas(tNext) : null;
          throwIfAborted(signal);
          const nextCanvas = resNext ? resNext.canvas : null;
          const blendTime = blendStart + frac * transOut;
          if (type.startsWith("luma:")) {
            const fromLayer = renderClipLayer("exp-tr-a", thisCanvas, thisCanvas?.width || outWidth, thisCanvas?.height || outHeight, outWidth, outHeight, clip, blendTime);
            const toLayer = nextCanvas ? renderClipLayer("exp-tr-b", nextCanvas, nextCanvas.width, nextCanvas.height, outWidth, outHeight, nextClip, blendTime) : null;
            drawLumaTransition(exportCtx, fromLayer, toLayer, transitionMask(type), frac);
          } else if (type === "wipe") {
            drawCanvasLetterboxed(thisCanvas, outWidth, outHeight, 1, clip, blendTime);
            if (nextCanvas) {
              if (clipHasEffects(nextClip)) {
                drawWipeLayer(exportCtx, renderClipLayer("exp-tr-b", nextCanvas, nextCanvas.width, nextCanvas.height, outWidth, outHeight, nextClip, blendTime), outWidth, outHeight, frac);
              } else {
                drawWipe(exportCtx, nextCanvas, nextCanvas.width, nextCanvas.height, outWidth, outHeight, frac, nextClip);
              }
            }
          } else if (type === "fadeblack") {
            if (frac < 0.5) drawCanvasLetterboxed(thisCanvas, outWidth, outHeight, 1 - frac * 2, clip, blendTime);
            else drawCanvasLetterboxed(nextCanvas, outWidth, outHeight, (frac - 0.5) * 2, nextClip, blendTime);
          } else {
            drawCanvasLetterboxed(thisCanvas, outWidth, outHeight, 1 - frac, clip, blendTime);
            drawCanvasLetterboxed(nextCanvas, outWidth, outHeight, frac, nextClip, blendTime);
          }
          const globalTime = blendStart + frac * transOut;
          if (videoTracks) await videoTracks.drawExportOverlays(exportCtx, outWidth, outHeight, globalTime, overlaySinks);
          exportCtx.restore();
          finishFrame(exportCtx, outWidth, outHeight);

          drawOverlaysOnContext(exportCtx, outWidth, outHeight, globalTime);

          const outTimestamp = blendStart + frac * transOut;
          if (wantAvi) aviFrames.push({ time: outTimestamp, data: await canvasToJpeg(exportCanvas) });
          else await videoSource.add(outTimestamp, 1 / fps);

          processedDuration = Math.max(processedDuration, outTimestamp);
          setExportProgress(totalDuration ? processedDuration / totalDuration : 0);
        }
      }

      if (collectAudio) {
        const audioTrack = await clip.input.getPrimaryAudioTrack();
        const audioDecodable = audioTrack && (await audioTrack.canDecode());
        const audioStart = clip.trimStart + transIn * speed;
        const audioLen = Math.max(0, (clip.trimEnd - audioStart) / speed);
        if (audioDecodable && audioLen > 0) {
          const sink = new AudioSampleSink(audioTrack);
          for await (const sample of sink.samples(audioStart, clip.trimEnd)) {
            try {
              throwIfAborted(signal);
              const buf = applyClipAudioGain(sample.toAudioBuffer(), clip, sample.timestamp);
              const retimed = await retimeAudioBuffer(buf, speed);
              keepA1(retimed);
            } finally {
              sample.close();
            }
          }
        } else if (audioLen > 0) {
          throwIfAborted(signal);
          const silence = await silentAudioBuffer(audioLen, targetSampleRate, targetChannels);
          keepA1(silence);
        }
      }

      processedDuration = globalStart + Math.max(0, (normalEnd - normalStart) / speed) + transOut;
      setExportProgress(totalDuration ? processedDuration / totalDuration : 0);
    }

    if (videoTracks && totalDuration > v1Duration + 0.02) {
      const tailFps = 20;
      const tailLen = totalDuration - v1Duration;
      const tailSteps = Math.max(1, Math.round(tailLen * tailFps));
      for (let s = 0; s <= tailSteps; s++) {
        throwIfAborted(signal);
        const outTimestamp = v1Duration + (s / tailSteps) * tailLen;
        exportCtx.save();
        exportCtx.filter = getCanvasFilter();
        exportCtx.fillStyle = "#000";
        exportCtx.fillRect(0, 0, outWidth, outHeight);
        await videoTracks.drawExportOverlays(exportCtx, outWidth, outHeight, outTimestamp, overlaySinks);
        exportCtx.restore();
        finishFrame(exportCtx, outWidth, outHeight);
        drawOverlaysOnContext(exportCtx, outWidth, outHeight, outTimestamp);
        if (wantAvi) aviFrames.push({ time: outTimestamp, data: await canvasToJpeg(exportCanvas) });
        else await videoSource.add(outTimestamp, 1 / tailFps);
        processedDuration = Math.max(processedDuration, outTimestamp);
        setExportProgress(totalDuration ? processedDuration / totalDuration : 0);
      }
    }

    if (collectAudio) {
      const mixed = await mixExportAudio(a1Pieces, totalDuration, targetSampleRate, targetChannels);
      throwIfAborted(signal);
      if (wantAvi) aviAudio.push(mixed);
      else await audioSource.add(mixed);
    }

    throwIfAborted(signal);
    let blob;
    let extension;
    if (wantAvi) {
      if (!aviFrames.length) throw new Error("no frames");
      aviFrames.sort((a, b) => a.time - b.time);
      const fps = estimateFps(aviFrames.map((f) => f.time));
      const frames = resampleFrames(aviFrames, fps, totalDuration);
      const pcm = await audioBuffersToPcm(aviAudio, targetSampleRate, targetChannels, frames.length / fps);
      throwIfAborted(signal);
      const avi = buildAvi({ width: outWidth, height: outHeight, fps, frames, audio: pcm, sampleRate: targetSampleRate, channels: targetChannels });
      blob = new Blob([avi], { type: "video/x-msvideo" });
      extension = "avi";
    } else {
      await output.finalize();
      outputRef = null;
      throwIfAborted(signal);
      blob = new Blob([output.target.buffer], { type: outputFormat.mimeType });
      extension = useMp4 ? "mp4" : "webm";
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${t("export.filename")}.${extension}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);

    setExportStatus("export.done", "success");
  } catch (err) {
    if (isAbortError(err) || signal.aborted) {
      await cancelActiveOutput();
      setExportStatus("export.cancelled");
    } else {
      console.error(err);
      await cancelActiveOutput();
      setExportStatus("export.error", "error");
    }
  } finally {
    exportAbort = null;
    setExportUiRunning(false);
  }
}

btnUndo?.addEventListener("click", undo);
btnRedo?.addEventListener("click", redo);
btnSplit?.addEventListener("click", splitAtPlayhead);
btnDeleteClip?.addEventListener("click", rippleDeleteSelected);
btnDuplicate?.addEventListener("click", duplicateSelected);

window.addEventListener("beforeunload", (e) => {
  if (!clips.length) return;
  e.preventDefault();
  e.returnValue = "";
});

function toggleShortcuts(open) {
  if (!shortcutsDialog) return;
  if (open ?? !shortcutsDialog.open) shortcutsDialog.showModal();
  else shortcutsDialog.close();
}
document.getElementById("btn-shortcuts")?.addEventListener("click", () => toggleShortcuts(true));
shortcutsDialog?.addEventListener("click", (e) => {
  if (e.target === shortcutsDialog) shortcutsDialog.close();
});

async function seekPlayheadTo(time) {
  if (!hasAnyVideo()) return;
  const next = Math.max(0, Math.min(getTotalDuration(), time));
  seekEl.value = String(next);
  timeCurrentEl.textContent = formatTime(next);
  try {
    await seekToGlobalTime(next);
    drawCurrentFrame();
  } catch (err) {
    console.error(err);
  }
}

document.addEventListener("keydown", (e) => {
  if (isTypingTarget(e.target) || shortcutsDialog?.open) return;
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === "z") {
    e.preventDefault();
    if (e.shiftKey) redo();
    else undo();
    return;
  }
  if (mod && e.key.toLowerCase() === "y") {
    e.preventDefault();
    redo();
    return;
  }
  if (!hasAnyVideo()) return;
  if (e.key === " " && e.target !== dropzone && !dropzone.contains(e.target)) {
    e.preventDefault();
    btnPlay.click();
    return;
  }
  if (e.key === "b" || e.key === "B") {
    e.preventDefault();
    splitAtPlayhead();
    return;
  }
  if (e.key === "Delete" || e.key === "Backspace") {
    e.preventDefault();
    rippleDeleteSelected();
    return;
  }
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    e.preventDefault();
    const step = e.shiftKey ? 1 : 1 / 30;
    nudgePlayhead(e.key === "ArrowLeft" ? -step : step);
    return;
  }
  if (mod && e.key.toLowerCase() === "d") {
    e.preventDefault();
    duplicateSelected();
    return;
  }
  if (e.key === "Home") {
    e.preventDefault();
    seekPlayheadTo(0);
  } else if (e.key === "End") {
    e.preventDefault();
    seekPlayheadTo(getTotalDuration());
  } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
    e.preventDefault();
    document.getElementById(e.key === "ArrowUp" ? "btn-prev-clip" : "btn-next-clip")?.click();
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "?" && !isTypingTarget(e.target) && !e.ctrlKey && !e.metaKey) {
    e.preventDefault();
    toggleShortcuts();
  }
});

function drawOverlaysOnContext(targetCtx, w, h, globalTime) {
  const active = overlays.filter((o) => globalTime >= o.start && globalTime < o.end && o.text.trim());
  if (!active.length) return;
  active.forEach((ov) => {
    const fontSize = Math.round(h * 0.06 * clampOverlaySize(ov.size));
    targetCtx.font = `700 ${fontSize}px "Work Sans", sans-serif`;
    targetCtx.textAlign = "center";
    const y = ov.position === "top" ? fontSize * 1.6 : ov.position === "center" ? h / 2 : h - fontSize * 1.2;
    const metrics = targetCtx.measureText(ov.text);
    const padX = 20, padY = 12;
    targetCtx.fillStyle = "rgba(0,0,0,0.45)";
    targetCtx.fillRect(w / 2 - metrics.width / 2 - padX, y - fontSize, metrics.width + padX * 2, fontSize + padY);
    targetCtx.fillStyle = ov.color;
    targetCtx.textBaseline = "alphabetic";
    targetCtx.fillText(ov.text, w / 2, y);
  });
}

// ============================================================
// CUSTOM LIBRARY — imported LUTs (.cube), luma transitions (.png) and effect presets (.json)
// ============================================================
const clipEffectsBlock = document.getElementById("clip-effects-block");
const clipEffectsEl = document.getElementById("clip-effects");
const lutSelectEl = document.getElementById("lut-select");
const lutIntensityEl = document.getElementById("lut-intensity");
const lutIntensityValueEl = document.getElementById("lut-intensity-value");

const BUILTIN_EFFECTS = EFFECT_TYPES.map((type) => ({ id: "builtin-" + type, type, intensity: type === "mirror" ? 1 : 0.5 }));

function effectName(fx) {
  return fx.name || t("vfx." + fx.type);
}

function libraryId(prefix) {
  return prefix + "-" + Date.now().toString(36) + "-" + (nextLibraryId++);
}

function openLibraryDb() {
  return new Promise((resolve, reject) => {
    if (!("indexedDB" in window)) { resolve(null); return; }
    const req = indexedDB.open("video-editor-library", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("items", { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function libraryTx(mode, fn) {
  try {
    const db = await openLibraryDb();
    if (!db) return null;
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("items", mode);
      const result = fn(tx.objectStore("items"));
      tx.oncomplete = () => resolve(result?.result ?? null);
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn("library storage unavailable", err);
    return null;
  }
}

function saveLibraryItem(item) {
  return libraryTx("readwrite", (store) => store.put(item));
}

function deleteLibraryItem(id) {
  return libraryTx("readwrite", (store) => store.delete(id));
}

async function loadLibrary() {
  const items = await libraryTx("readonly", (store) => store.getAll());
  if (!Array.isArray(items)) return;
  for (const item of items) {
    try {
      if (item.kind === "lut") {
        const lut = parseCube(item.text);
        customLuts.push({ id: item.id, name: item.name, lut });
      } else if (item.kind === "transition" && item.blob) {
        const mask = await decodeMaskBlob(item.blob);
        customTransitions.push({ id: item.id, name: item.name, blob: item.blob, ...mask });
      } else if (item.kind === "effect" && EFFECT_TYPES.includes(item.type)) {
        customEffects.push({ id: item.id, name: item.name, type: item.type, intensity: clampIntensity(item.intensity) });
      }
    } catch (err) {
      console.warn("skipping stored library item", item?.id, err);
    }
  }
  renderLibrary();
  if (clips.length) renderTimeline();
}

async function decodeMaskBlob(blob) {
  const bitmap = await createImageBitmap(blob);
  try {
    if (bitmap.width < 2 || bitmap.height < 2) throw new FormatError("trans.tooSmall");
    const scale = Math.min(1, 640 / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(2, Math.round(bitmap.width * scale));
    const h = Math.max(2, Math.round(bitmap.height * scale));
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const cx = c.getContext("2d", { willReadFrequently: true });
    cx.drawImage(bitmap, 0, 0, w, h);
    return { width: w, height: h, luma: lumaFromPixels(cx.getImageData(0, 0, w, h).data) };
  } finally {
    bitmap.close?.();
  }
}

function showLibraryError(id, key) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = key ? t(key) : "";
  el.classList.toggle("hidden", !key);
  el.dataset.key = key || "";
}

function baseName(file) {
  return (file.name || "").replace(/\.[^.]+$/, "").slice(0, 60) || file.name;
}

async function importLutFile(file) {
  showLibraryError("lut-error", "");
  if (!/\.cube$/i.test(file.name)) return showLibraryError("lut-error", "lut.badExt");
  if (file.size > MAX_CUBE_BYTES) return showLibraryError("lut-error", "lib.tooBig");
  let lut;
  try {
    lut = parseCube(await file.text());
  } catch (err) {
    return showLibraryError("lut-error", err instanceof FormatError ? err.code : "cube.badLine");
  }
  const item = { id: libraryId("lut"), name: lut.title || baseName(file), lut };
  customLuts.push(item);
  await saveLibraryItem({ id: item.id, kind: "lut", name: item.name, text: await file.text() });
  pushHistory();
  activeLutId = item.id;
  lutIntensity = 1;
  renderLibrary();
  refreshPreviewIfPaused();
}

async function importTransitionFile(file) {
  showLibraryError("transition-error", "");
  if (!/\.png$/i.test(file.name) && file.type !== "image/png") return showLibraryError("transition-error", "trans.badExt");
  if (file.size > MAX_MASK_BYTES) return showLibraryError("transition-error", "lib.tooBig");
  const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (head.length < 8 || signature.some((b, i) => head[i] !== b)) return showLibraryError("transition-error", "trans.badPng");
  let mask;
  try {
    mask = await decodeMaskBlob(file);
  } catch (err) {
    return showLibraryError("transition-error", err instanceof FormatError ? err.code : "trans.badPng");
  }
  const item = { id: libraryId("mask"), name: baseName(file), blob: file, ...mask };
  customTransitions.push(item);
  await saveLibraryItem({ id: item.id, kind: "transition", name: item.name, blob: file });
  renderLibrary();
  if (clips.length) renderTimeline();
}

async function importEffectFile(file) {
  showLibraryError("effect-error", "");
  if (!/\.json$/i.test(file.name)) return showLibraryError("effect-error", "effect.badExt");
  if (file.size > MAX_EFFECT_BYTES) return showLibraryError("effect-error", "lib.tooBig");
  let preset;
  try {
    preset = parseEffectPreset(await file.text());
  } catch (err) {
    return showLibraryError("effect-error", err instanceof FormatError ? err.code : "effect.badJson");
  }
  const item = { id: libraryId("fx"), ...preset };
  customEffects.push(item);
  await saveLibraryItem({ id: item.id, kind: "effect", ...preset });
  renderLibrary();
}

function bindImport(buttonId, inputId, handler) {
  const input = document.getElementById(inputId);
  document.getElementById(buttonId)?.addEventListener("click", () => input?.click());
  input?.addEventListener("change", async () => {
    const file = input.files?.[0];
    input.value = "";
    if (file) await handler(file);
  });
}
bindImport("btn-import-lut", "lut-input", importLutFile);
bindImport("btn-import-lut-pool", "lut-input", importLutFile);
bindImport("btn-import-transition", "transition-input", importTransitionFile);
bindImport("btn-import-effect", "effect-input", importEffectFile);

function libraryRow(label, onApply, onRemove, applyTitle) {
  const row = document.createElement("div");
  row.className = "lib-row";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "fx-item lib-apply";
  btn.textContent = label;
  btn.title = applyTitle;
  btn.addEventListener("click", onApply);
  row.appendChild(btn);
  if (onRemove) {
    const del = document.createElement("button");
    del.type = "button";
    del.className = "lib-remove";
    del.textContent = "×";
    del.title = t("lib.remove");
    del.setAttribute("aria-label", t("lib.remove") + ": " + label);
    del.addEventListener("click", onRemove);
    row.appendChild(del);
  }
  return row;
}

function setActiveLut(id) {
  if (activeLutId === id) return;
  pushHistory();
  activeLutId = id;
  renderLibrary();
  refreshPreviewIfPaused();
}

function applyTransitionType(value) {
  const clip = clips.find((item) => item.id === selectedClipId);
  if (!clip) return;
  const index = clips.indexOf(clip);
  if (index >= clips.length - 1) return;
  pushHistory();
  clip.transitionType = clampTransitionType(value);
  if (!clip.transitionOut) {
    const next = clips[index + 1];
    clip.transitionOut = Math.min(0.5, maxTransitionDuration(clip, next));
    clampAllTransitions(clips);
  }
  renderTimeline();
  renderInspector();
  updateTotalDuration();
  refreshPreviewIfPaused();
}

function addEffectToSelected(fx) {
  const clip = clips.find((item) => item.id === selectedClipId);
  if (!clip) return;
  pushHistory();
  clip.effects = copyEffects(clip.effects);
  clip.effects.push({ type: fx.type, intensity: clampIntensity(fx.intensity), name: fx.name || "" });
  renderInspector();
  refreshPreviewIfPaused();
}

function removeLibraryEntry(list, id, kind) {
  const index = list.findIndex((item) => item.id === id);
  if (index < 0) return;
  list.splice(index, 1);
  deleteLibraryItem(id);
  if (kind === "lut" && activeLutId === id) activeLutId = null;
  renderLibrary();
  if (clips.length) {
    renderTimeline();
    renderInspector();
  }
  refreshPreviewIfPaused();
}

function renderLibrary() {
  if (lutSelectEl) {
    lutSelectEl.replaceChildren();
    const none = document.createElement("option");
    none.value = "";
    none.textContent = t("lut.none");
    lutSelectEl.appendChild(none);
    customLuts.forEach((item) => {
      const option = document.createElement("option");
      option.value = item.id;
      option.textContent = item.name;
      lutSelectEl.appendChild(option);
    });
    if (activeLutId && !customLuts.some((item) => item.id === activeLutId)) activeLutId = null;
    lutSelectEl.value = activeLutId || "";
  }
  if (lutIntensityEl) {
    lutIntensityEl.value = String(lutIntensity);
    lutIntensityEl.disabled = !activeLutId;
    if (lutIntensityValueEl) lutIntensityValueEl.textContent = Math.round(lutIntensity * 100) + "%";
  }

  const lutPool = document.getElementById("custom-luts");
  const lutList = document.getElementById("lut-library");
  [lutPool, lutList].forEach((container) => {
    if (!container) return;
    container.replaceChildren();
    customLuts.forEach((item) => {
      const row = libraryRow(item.name, () => setActiveLut(item.id), () => removeLibraryEntry(customLuts, item.id, "lut"), t("lut.apply"));
      row.classList.toggle("is-active", item.id === activeLutId);
      if (item.id === activeLutId) row.querySelector("button").classList.add("is-active");
      container.appendChild(row);
    });
  });

  const transPool = document.getElementById("custom-transitions");
  if (transPool) {
    transPool.replaceChildren();
    customTransitions.forEach((item) => {
      transPool.appendChild(libraryRow(item.name, () => applyTransitionType("luma:" + item.id), () => removeLibraryEntry(customTransitions, item.id, "transition"), t("trans.apply")));
    });
  }

  const pool = document.getElementById("vfx-pool");
  if (pool) {
    pool.replaceChildren();
    BUILTIN_EFFECTS.forEach((fx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "fx-item";
      btn.dataset.vfx = fx.type;
      btn.textContent = t("vfx." + fx.type);
      btn.title = t("vfx.apply");
      btn.addEventListener("click", () => addEffectToSelected(fx));
      pool.appendChild(btn);
    });
  }
  const customPool = document.getElementById("custom-effects");
  if (customPool) {
    customPool.replaceChildren();
    customEffects.forEach((fx) => {
      customPool.appendChild(libraryRow(fx.name, () => addEffectToSelected(fx), () => removeLibraryEntry(customEffects, fx.id, "effect"), t("vfx.apply")));
    });
  }
}

lutSelectEl?.addEventListener("change", () => setActiveLut(lutSelectEl.value || null));
lutIntensityEl?.addEventListener("pointerdown", beginHistoryGesture);
lutIntensityEl?.addEventListener("keydown", beginHistoryGesture, true);
lutIntensityEl?.addEventListener("input", () => {
  lutIntensity = clampIntensity(lutIntensityEl.value, 1);
  if (lutIntensityValueEl) lutIntensityValueEl.textContent = Math.round(lutIntensity * 100) + "%";
  refreshPreviewIfPaused();
});
lutIntensityEl?.addEventListener("change", () => commitHistoryGesture());

function renderClipEffects(clip) {
  if (!clipEffectsEl) return;
  clipEffectsEl.replaceChildren();
  const effects = clip?.effects || [];
  if (!effects.length) {
    const empty = document.createElement("p");
    empty.className = "panel-note";
    empty.textContent = t("vfx.empty");
    clipEffectsEl.appendChild(empty);
    return;
  }
  effects.forEach((fx, index) => {
    const row = document.createElement("div");
    row.className = "clip-effect";
    const head = document.createElement("div");
    head.className = "slider-caption";
    const name = document.createElement("span");
    name.textContent = effectName(fx);
    const value = document.createElement("span");
    value.className = "slider-value mono";
    value.textContent = Math.round(fx.intensity * 100) + "%";
    head.append(name, value);
    const line = document.createElement("div");
    line.className = "clip-effect-line";
    const slider = document.createElement("input");
    slider.type = "range";
    slider.min = "0";
    slider.max = "1";
    slider.step = "0.05";
    slider.value = String(fx.intensity);
    slider.setAttribute("aria-label", t("vfx.intensity") + ": " + effectName(fx));
    trackHistoryGesture(slider);
    slider.addEventListener("input", () => {
      fx.intensity = clampIntensity(slider.value);
      value.textContent = Math.round(fx.intensity * 100) + "%";
      refreshPreviewIfPaused();
    });
    slider.addEventListener("change", () => commitHistoryGesture());
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "lib-remove";
    remove.textContent = "×";
    remove.title = t("vfx.remove");
    remove.setAttribute("aria-label", t("vfx.remove") + ": " + effectName(fx));
    remove.addEventListener("click", () => {
      pushHistory();
      clip.effects = copyEffects(clip.effects);
      clip.effects.splice(index, 1);
      renderClipEffects(clip);
      refreshPreviewIfPaused();
    });
    line.append(slider, remove);
    row.append(head, line);
    clipEffectsEl.appendChild(row);
  });
}

renderLibrary();
loadLibrary();

// ============================================================
// AUDIO TRACK (A2) — independent music/voice clips mixed with A1
// ============================================================

audioTrack = createAudioTrack({
  t,
  pushHistory,
  beginGesture: beginHistoryGesture,
  commitGesture: commitHistoryGesture,
  trackGesture: trackHistoryGesture,
  videoDuration: () => (hasAnyVideo() ? getTotalDuration() : 0),
  playhead: () => currentPlayheadTime(),
  isPlaying: () => isPlaying,
  applyVideoVolume: () => applyActiveClipVolume(),
  onSelectAudio: () => {
    v1SelectionActive = false;
    renderTimeline();
    videoTracks?.clearSelection();
    videoTracks?.render();
    renderInspector();
  },
  refresh: () => {
    audioTrack.render();
    document.dispatchEvent(new Event("timeline-layout"));
  },
});
audioTrack.render();

videoTracks = createVideoTracks({
  t,
  pushHistory,
  beginGesture: beginHistoryGesture,
  commitGesture: commitHistoryGesture,
  totalDuration: () => getTotalDuration(),
  drawTransformed: drawSourceTransformed,
  seekMedia,
  createCanvasSink: (track, width) => new CanvasSink(track, { width }),
  moveOverlayToV1: () => moveOverlayToV1(),
  probeVideoFile: async (file) => {
    try {
      const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
      const videoTrack = await input.getPrimaryVideoTrack();
      if (!videoTrack) return null;
      const duration = await input.computeDuration();
      const width = await videoTrack.getDisplayWidth();
      const height = await videoTrack.getDisplayHeight();
      const objectUrl = URL.createObjectURL(file);
      return { mediaId: nextMediaId++, input, videoTrack, duration, width, height, objectUrl };
    } catch (err) {
      console.error(err);
      showFileError("import.mediaError");
      return null;
    }
  },
  onSelectOverlay: () => {
    v1SelectionActive = false;
    renderTimeline();
    audioTrack?.clearSelection();
    audioTrack?.render();
    renderInspector();
  },
  refreshPreview: () => {
    const cur = parseFloat(seekEl.value) || 0;
    videoTracks.seekTo(cur).then(() => drawCurrentFrame()).catch(() => {});
  },
  refresh: () => {
    if (hasAnyVideo()) {
      timelinePanel.classList.remove("hidden");
      previewPanel.classList.remove("hidden");
      fxPanel.classList.remove("hidden");
      exportPanel.classList.remove("hidden");
      if (!clips.length) {
        const d = videoTracks.firstDimensions();
        if (d) { canvas.width = d.width; canvas.height = d.height; }
      }
    }
    updateTotalDuration();
    updateExportButtons();
    audioTrack?.render();
    videoTracks?.render();
    document.dispatchEvent(new Event("timeline-layout"));
    const cur = parseFloat(seekEl.value) || 0;
    videoTracks.seekTo(cur).then(() => drawCurrentFrame()).catch(() => {});
  },
});
videoTracks.render();

colorGradeUi = createColorGradeUi({
  t,
  pushHistory,
  beginGesture: beginHistoryGesture,
  commitGesture: commitHistoryGesture,
  trackGesture: trackHistoryGesture,
  onChange: () => refreshPreviewIfPaused(),
});

/** Mix A1 pieces (already placed one after another) with the A2 clips into one buffer cut at the video end. */
async function mixExportAudio(pieces, totalDuration, sampleRate, channels) {
  const total = Math.max(1, Math.round(totalDuration * sampleRate));
  const a1Buf = Array.from({ length: channels }, () => new Float32Array(total));
  const a1 = audioTrack.a1Gain();
  for (const piece of pieces) {
    const buf = piece.buffer;
    const offset = Math.round(piece.start * sampleRate);
    const ratio = buf.sampleRate / sampleRate;
    for (let i = 0; i < Math.round(buf.duration * sampleRate); i++) {
      const at = offset + i;
      if (at >= total) break;
      const pos = i * ratio;
      const j = Math.floor(pos);
      if (j >= buf.length) break;
      const frac = pos - j;
      for (let ch = 0; ch < channels; ch++) {
        const src = buf.getChannelData(Math.min(ch, buf.numberOfChannels - 1));
        const a = src[j];
        const b = j + 1 < buf.length ? src[j + 1] : a;
        a1Buf[ch][at] += (a + (b - a) * frac) * a1;
      }
    }
  }
  const a1Voice = audioTrack.trackVoice("a1");
  if (a1Voice.enabled && a1Voice.strength > 0) processVoiceIsolation(a1Buf, sampleRate, a1Voice.strength);

  const extraTracks = audioTrack.exportTracks ? audioTrack.exportTracks() : [];
  const extraBufs = extraTracks.map((tr) => {
    const buf = Array.from({ length: channels }, () => new Float32Array(total));
    mixAudioClips(buf, sampleRate, tr.clips, tr.gain);
    if (tr.voice?.enabled && tr.voice.strength > 0) processVoiceIsolation(buf, sampleRate, tr.voice.strength);
    return buf;
  });

  const output = Array.from({ length: channels }, (_, ch) => {
    const out = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      let sum = a1Buf[ch][i];
      for (const eb of extraBufs) sum += eb[ch][i];
      out[i] = Math.max(-1, Math.min(1, sum));
    }
    return out;
  });
  const ctx = new OfflineAudioContext(channels, total, sampleRate);
  const result = ctx.createBuffer(channels, total, sampleRate);
  for (let ch = 0; ch < channels; ch++) result.copyToChannel(output[ch], ch);
  return result;
}
