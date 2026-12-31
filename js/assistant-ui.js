/** Collapsible AI chat assistant panel: OpenAI-compatible tool calling, settings, and 1-step undo. */
import {
  ASSISTANT_STORAGE_KEY, PROVIDER_PRESETS, DEFAULT_ASSISTANT_SETTINGS,
  TOOL_DEFINITIONS, normalizeBaseUrl, dispatchToolCalls, buildSystemPrompt, callChatCompletions,
} from "./assistant.js";
import { detectSilentRegions, applySilenceCutsToClip } from "./silence.js";
import { normalizeChromaKey } from "./chroma.js";
import {
  clampTrim, clipLength, clipSpeed, clampOverlaySize, splitClipAtSourceTime,
} from "./logic.js";
import {
  state, t, seekEl, timeCurrentEl, formatTime, mediaOf, hydrateClip, copyEffects,
  snapshotState, updateHistoryButtons, getTotalDuration, hasAnyVideo,
  filterPresetEl, filterBrightnessEl, filterContrastEl, filterSaturateEl,
  filterHueEl, filterTemperatureEl, filterTintEl, filterVignetteEl,
  undo,
} from "./state.js";
import {
  afterTimelineMutation, globalTimeToClip, clipGlobalStart, currentPlayheadTime,
  renderTimeline, renderInspector,
} from "./timeline.js";
import { seekToGlobalTime, drawCurrentFrame, refreshPreviewIfPaused, applyActiveClipVolume } from "./preview.js";
import { renderOverlays } from "./library.js";

const FILTER_PRESETS = {
  none: { brightness: 100, contrast: 100, saturate: 100, hue: 0, temperature: 0, tint: 0, vignette: 0 },
  warm: { brightness: 108, contrast: 105, saturate: 118, hue: 0, temperature: 18, tint: 0, vignette: 8 },
  cool: { brightness: 100, contrast: 108, saturate: 88, hue: 0, temperature: -16, tint: 0, vignette: 6 },
  bw: { brightness: 105, contrast: 112, saturate: 0, hue: 0, temperature: 0, tint: 0, vignette: 12 },
};

function readSettings() {
  try {
    const raw = localStorage.getItem(ASSISTANT_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_ASSISTANT_SETTINGS };
    const parsed = JSON.parse(raw);
    return {
      baseUrl: typeof parsed?.baseUrl === "string" ? parsed.baseUrl : DEFAULT_ASSISTANT_SETTINGS.baseUrl,
      model: typeof parsed?.model === "string" ? parsed.model : DEFAULT_ASSISTANT_SETTINGS.model,
      apiKey: typeof parsed?.apiKey === "string" ? parsed.apiKey : "",
    };
  } catch {
    return { ...DEFAULT_ASSISTANT_SETTINGS };
  }
}

function saveSettings(settings) {
  try {
    localStorage.setItem(ASSISTANT_STORAGE_KEY, JSON.stringify({
      baseUrl: String(settings.baseUrl || "").trim(),
      model: String(settings.model || "").trim(),
      apiKey: String(settings.apiKey || "").trim(),
    }));
  } catch { /* ignore storage quota / private mode */ }
}

function readFilters() {
  return {
    preset: filterPresetEl?.value || "none",
    brightness: Number(filterBrightnessEl?.value ?? 100),
    contrast: Number(filterContrastEl?.value ?? 100),
    saturate: Number(filterSaturateEl?.value ?? 100),
    hue: Number(filterHueEl?.value ?? 0),
    temperature: Number(filterTemperatureEl?.value ?? 0),
    tint: Number(filterTintEl?.value ?? 0),
    vignette: Number(filterVignetteEl?.value ?? 0),
  };
}

function writeFilters(next) {
  if (filterPresetEl && next.preset != null) filterPresetEl.value = next.preset;
  if (filterBrightnessEl && next.brightness != null) filterBrightnessEl.value = String(next.brightness);
  if (filterContrastEl && next.contrast != null) filterContrastEl.value = String(next.contrast);
  if (filterSaturateEl && next.saturate != null) filterSaturateEl.value = String(next.saturate);
  if (filterHueEl && next.hue != null) filterHueEl.value = String(next.hue);
  if (filterTemperatureEl && next.temperature != null) filterTemperatureEl.value = String(next.temperature);
  if (filterTintEl && next.tint != null) filterTintEl.value = String(next.tint);
  if (filterVignetteEl && next.vignette != null) filterVignetteEl.value = String(next.vignette);
  document.dispatchEvent(new Event("filters-restored"));
  refreshPreviewIfPaused();
}

function buildProjectSummary() {
  const v1Clips = state.clips.map((c, idx) => {
    const media = mediaOf(c);
    return {
      id: c.id,
      number: idx + 1,
      name: media?.file?.name || `clip-${c.id}`,
      start: Number(clipGlobalStart(idx).toFixed(3)),
      duration: Number(clipLength(c).toFixed(3)),
      trimStart: Number(c.trimStart.toFixed(3)),
      trimEnd: Number(c.trimEnd.toFixed(3)),
      sourceDuration: Number((c.duration || media?.duration || c.trimEnd).toFixed(3)),
      speed: clipSpeed(c),
      volume: Number((c.volume ?? 1).toFixed(2)),
      muted: Boolean(c.muted),
    };
  });
  const audioSum = state.audioTrack?.getSummary?.() || { trackCount: 2, tracks: {}, clips: [] };
  const videoSum = state.videoTracks?.getSummary?.() || { trackCount: 1, clips: [] };
  return {
    totalDuration: Number(getTotalDuration().toFixed(3)),
    playhead: Number(currentPlayheadTime().toFixed(3)),
    v1Clips,
    overlayTracks: videoSum.trackCount,
    overlayClips: videoSum.clips,
    audioTracks: audioSum.tracks,
    audioClips: audioSum.clips,
    titles: state.overlays.map((ov, idx) => ({
      id: ov.id,
      number: idx + 1,
      text: ov.text,
      start: Number(ov.start.toFixed(3)),
      end: Number(ov.end.toFixed(3)),
      position: ov.position,
      color: ov.color,
      size: clampOverlaySize(ov.size),
    })),
    filters: readFilters(),
  };
}

function resolveV1Clip(clipId, clipNumber) {
  if (clipId != null) {
    const index = state.clips.findIndex((c) => c.id === clipId);
    return index >= 0 ? { clip: state.clips[index], index } : null;
  }
  if (clipNumber != null) {
    const index = clipNumber - 1;
    return index >= 0 && index < state.clips.length ? { clip: state.clips[index], index } : null;
  }
  return null;
}

async function decodeMediaAudio(media) {
  if (!media?.file) return null;
  if (media._decodedAudio) return media._decodedAudio;
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return null;
  const audioCtx = new AudioCtx();
  try {
    const buffer = await audioCtx.decodeAudioData(await media.file.arrayBuffer());
    const channels = [];
    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
      channels.push(buffer.getChannelData(ch).slice());
    }
    media._decodedAudio = { sampleRate: buffer.sampleRate, channels };
    return media._decodedAudio;
  } catch {
    return null;
  } finally {
    audioCtx.close().catch(() => {});
  }
}

function createEditorHandlers() {
  return {
    split_clip: async ({ time }) => {
      if (!state.clips.length) return { ok: false, error: t("ai.err.noClips") };
      const { index, localTime } = globalTimeToClip(time);
      if (index < 0) return { ok: false, error: t("ai.err.timeOutOfRange") };
      const clip = state.clips[index];
      const split = splitClipAtSourceTime(clip, localTime, state.nextClipId);
      if (!split) return { ok: false, error: t("ai.err.splitTooClose") };
      state.nextClipId++;
      const left = hydrateClip(split.left);
      const right = hydrateClip(split.right);
      left.effects = copyEffects(clip.effects);
      right.effects = copyEffects(clip.effects);
      state.clips.splice(index, 1, left, right);
      state.selectedClipId = right.id;
      state.v1SelectionActive = true;
      return { ok: true, mutated: true, summary: t("ai.act.split", { time: time.toFixed(2) }) };
    },

    delete_clip: async ({ track, clipId, clipNumber }) => {
      if (track === "v1") {
        const found = resolveV1Clip(clipId, clipNumber);
        if (!found) return { ok: false, error: t("ai.err.clipNotFound") };
        state.clips.splice(found.index, 1);
        state.selectedClipId = state.clips[Math.min(found.index, state.clips.length - 1)]?.id ?? null;
        return { ok: true, mutated: true, summary: t("ai.act.deleteClip", { id: found.clip.id, track: "V1" }) };
      }
      if (track.startsWith("v")) {
        const id = clipId ?? state.videoTracks?.getSummary?.().clips.filter((c) => c.track === Number(track.slice(1)))[(clipNumber || 1) - 1]?.id;
        if (!id || !state.videoTracks?.deleteClipById?.(id)) return { ok: false, error: t("ai.err.clipNotFound") };
        return { ok: true, mutated: true, summary: t("ai.act.deleteClip", { id, track: track.toUpperCase() }) };
      }
      const id = clipId ?? state.audioTrack?.getSummary?.().clips.filter((c) => c.track === track)[(clipNumber || 1) - 1]?.id;
      if (!id || !state.audioTrack?.deleteClipById?.(id)) return { ok: false, error: t("ai.err.clipNotFound") };
      return { ok: true, mutated: true, summary: t("ai.act.deleteClip", { id, track: track.toUpperCase() }) };
    },

    trim_clip: async ({ track, clipId, clipNumber, trimStart, trimEnd }) => {
      if (track === "v1") {
        const found = resolveV1Clip(clipId, clipNumber);
        if (!found) return { ok: false, error: t("ai.err.clipNotFound") };
        const clip = found.clip;
        const dur = clip.duration || mediaOf(clip)?.duration || clip.trimEnd;
        const clamped = clampTrim(dur, trimStart ?? clip.trimStart, trimEnd ?? clip.trimEnd);
        clip.trimStart = clamped.trimStart;
        clip.trimEnd = clamped.trimEnd;
        return {
          ok: true,
          mutated: true,
          summary: t("ai.act.trim", { id: clip.id, start: clamped.trimStart.toFixed(2), end: clamped.trimEnd.toFixed(2) }),
        };
      }
      if (track.startsWith("v")) {
        const id = clipId ?? state.videoTracks?.getSummary?.().clips.filter((c) => c.track === Number(track.slice(1)))[(clipNumber || 1) - 1]?.id;
        const res = id ? state.videoTracks?.trimClipById?.(id, trimStart, trimEnd) : null;
        if (!res) return { ok: false, error: t("ai.err.clipNotFound") };
        return { ok: true, mutated: true, summary: t("ai.act.trim", { id, start: res.trimStart.toFixed(2), end: res.trimEnd.toFixed(2) }) };
      }
      const id = clipId ?? state.audioTrack?.getSummary?.().clips.filter((c) => c.track === track)[(clipNumber || 1) - 1]?.id;
      const res = id ? state.audioTrack?.trimClipById?.(id, trimStart, trimEnd) : null;
      if (!res) return { ok: false, error: t("ai.err.clipNotFound") };
      return { ok: true, mutated: true, summary: t("ai.act.trim", { id, start: res.trimStart.toFixed(2), end: res.trimEnd.toFixed(2) }) };
    },

    move_clip: async ({ track, clipId, clipNumber, toIndex, start, targetTrack }) => {
      if (track === "v1") {
        const found = resolveV1Clip(clipId, clipNumber);
        if (!found) return { ok: false, error: t("ai.err.clipNotFound") };
        const dest = Math.max(0, Math.min(state.clips.length - 1, toIndex - 1));
        const [moved] = state.clips.splice(found.index, 1);
        state.clips.splice(dest, 0, moved);
        state.selectedClipId = moved.id;
        return { ok: true, mutated: true, summary: t("ai.act.moveV1", { id: moved.id, pos: dest + 1 }) };
      }
      if (track.startsWith("v")) {
        const id = clipId ?? state.videoTracks?.getSummary?.().clips.filter((c) => c.track === Number(track.slice(1)))[(clipNumber || 1) - 1]?.id;
        const destTrackNum = targetTrack && targetTrack.startsWith("v") ? Number(targetTrack.slice(1)) : null;
        if (!id || !state.videoTracks?.moveClipById?.(id, start, destTrackNum)) return { ok: false, error: t("ai.err.clipNotFound") };
        return { ok: true, mutated: true, summary: t("ai.act.moveTrack", { id, time: (start ?? 0).toFixed(2) }) };
      }
      const id = clipId ?? state.audioTrack?.getSummary?.().clips.filter((c) => c.track === track)[(clipNumber || 1) - 1]?.id;
      const destTrackKey = targetTrack && targetTrack.startsWith("a") ? targetTrack : null;
      if (!id || !state.audioTrack?.moveClipById?.(id, start, destTrackKey)) return { ok: false, error: t("ai.err.clipNotFound") };
      return { ok: true, mutated: true, summary: t("ai.act.moveTrack", { id, time: (start ?? 0).toFixed(2) }) };
    },

    set_track_audio: async ({ track, volume, muted, voiceIsolation, voiceStrength }) => {
      if (!state.audioTrack?.setTrackSettings) return { ok: false, error: t("ai.err.audioUnavailable") };
      const ok = state.audioTrack.setTrackSettings(track, { volume, muted, voiceIsolation, voiceStrength });
      if (!ok) return { ok: false, error: t("ai.err.invalidTrack") };
      const parts = [];
      if (volume != null) parts.push(`${Math.round(volume * 100)}%`);
      if (muted != null) parts.push(muted ? t("ai.act.muted") : t("ai.act.unmuted"));
      if (voiceIsolation != null) parts.push(voiceIsolation ? t("ai.act.voiceOn") : t("ai.act.voiceOff"));
      return { ok: true, mutated: true, summary: t("ai.act.trackAudio", { track: track.toUpperCase(), detail: parts.join(", ") }) };
    },

    set_clip_audio: async ({ clipId, clipNumber, volume, muted, speed, fadeIn, fadeOut }) => {
      const found = resolveV1Clip(clipId, clipNumber);
      if (!found) return { ok: false, error: t("ai.err.clipNotFound") };
      const clip = found.clip;
      if (volume != null) clip.volume = Math.max(0, Math.min(2, volume));
      if (muted != null) clip.muted = muted;
      if (speed != null) clip.speed = Math.max(0.25, Math.min(4, speed));
      if (fadeIn != null) clip.fadeIn = Math.max(0, Math.min(5, fadeIn));
      if (fadeOut != null) clip.fadeOut = Math.max(0, Math.min(5, fadeOut));
      applyActiveClipVolume();
      return { ok: true, mutated: true, summary: t("ai.act.clipAudio", { id: clip.id }) };
    },

    add_title: async ({ text, start, end, position, color, size }) => {
      const total = getTotalDuration();
      const s = Math.max(0, start);
      const e = end != null ? Math.max(s + 0.1, end) : Math.max(s + 0.5, Math.min(total > s ? total : s + 3, s + 3));
      const ov = {
        id: state.nextOverlayId++,
        text,
        start: s,
        end: e,
        position,
        color,
        size: clampOverlaySize(size),
      };
      state.overlays.push(ov);
      renderOverlays();
      refreshPreviewIfPaused();
      return { ok: true, mutated: true, summary: t("ai.act.addTitle", { text, start: s.toFixed(1), end: e.toFixed(1) }) };
    },

    edit_title: async ({ overlayId, overlayNumber, text, start, end, position, color, size, remove }) => {
      let idx = -1;
      if (overlayId != null) idx = state.overlays.findIndex((o) => o.id === overlayId);
      else if (overlayNumber != null) idx = overlayNumber - 1;
      if (idx < 0 || idx >= state.overlays.length) return { ok: false, error: t("ai.err.titleNotFound") };
      const ov = state.overlays[idx];
      if (remove) {
        state.overlays.splice(idx, 1);
        renderOverlays();
        refreshPreviewIfPaused();
        return { ok: true, mutated: true, summary: t("ai.act.removeTitle", { id: ov.id }) };
      }
      if (text != null) ov.text = text;
      if (start != null) ov.start = Math.max(0, start);
      if (end != null) ov.end = Math.max(ov.start + 0.1, end);
      if (position != null) ov.position = position;
      if (color != null) ov.color = color;
      if (size != null) ov.size = clampOverlaySize(size);
      renderOverlays();
      refreshPreviewIfPaused();
      return { ok: true, mutated: true, summary: t("ai.act.editTitle", { id: ov.id }) };
    },

    adjust_color: async (args) => {
      const cur = readFilters();
      const next = { ...cur };
      let touchedSlider = false;
      if (args.preset != null && FILTER_PRESETS[args.preset]) {
        Object.assign(next, FILTER_PRESETS[args.preset], { preset: args.preset });
      }
      const clamp = (v, min, max) => Math.round(Math.max(min, Math.min(max, v)));
      if (args.brightness != null) { next.brightness = clamp(args.brightness, 50, 150); touchedSlider = true; }
      if (args.contrast != null) { next.contrast = clamp(args.contrast, 50, 150); touchedSlider = true; }
      if (args.saturate != null) { next.saturate = clamp(args.saturate, 0, 200); touchedSlider = true; }
      if (args.hue != null) { next.hue = clamp(args.hue, -180, 180); touchedSlider = true; }
      if (args.temperature != null) { next.temperature = clamp(args.temperature, -100, 100); touchedSlider = true; }
      if (args.tint != null) { next.tint = clamp(args.tint, -100, 100); touchedSlider = true; }
      if (args.vignette != null) { next.vignette = clamp(args.vignette, 0, 100); touchedSlider = true; }
      if (args.brightnessDelta != null) { next.brightness = clamp(next.brightness + args.brightnessDelta, 50, 150); touchedSlider = true; }
      if (args.contrastDelta != null) { next.contrast = clamp(next.contrast + args.contrastDelta, 50, 150); touchedSlider = true; }
      if (args.saturateDelta != null) { next.saturate = clamp(next.saturate + args.saturateDelta, 0, 200); touchedSlider = true; }
      if (touchedSlider && args.preset == null) next.preset = "custom";
      writeFilters(next);
      return { ok: true, mutated: true, summary: t("ai.act.color") };
    },

    chroma_key: async ({ track, clipId, clipNumber, enabled, color, similarity, softness, spill }) => {
      let clip = null;
      if (track === "v1") {
        clip = resolveV1Clip(clipId, clipNumber ?? (clipId == null ? 1 : null))?.clip || null;
      } else {
        clip = state.videoTracks?.findClip?.(Number(track.slice(1)), clipId, clipNumber ?? (clipId == null ? 1 : null)) || null;
      }
      if (!clip) return { ok: false, error: t("ai.err.clipNotFound") };
      const next = { ...normalizeChromaKey(clip.chromaKey), enabled };
      if (color != null) next.color = color;
      if (similarity != null) next.similarity = similarity;
      if (softness != null) next.softness = softness;
      if (spill != null) next.spill = spill;
      clip.chromaKey = next;
      renderInspector();
      state.videoTracks?.render();
      return { ok: true, mutated: true, summary: t(enabled ? "ai.act.chromaOn" : "ai.act.chromaOff", { track: track.toUpperCase(), id: clip.id }) };
    },

    seek: async ({ time }) => {
      if (!hasAnyVideo()) return { ok: false, error: t("ai.err.noClips") };
      const target = Math.max(0, Math.min(getTotalDuration(), time));
      seekEl.value = String(target);
      timeCurrentEl.textContent = formatTime(target);
      await seekToGlobalTime(target).catch(() => {});
      drawCurrentFrame();
      return { ok: true, mutated: false, summary: t("ai.act.seek", { time: target.toFixed(2) }) };
    },

    remove_silences: async ({ clipId, clipNumber, thresholdDb, minDuration, padding }) => {
      if (!state.clips.length) return { ok: false, error: t("ai.err.noClips") };
      let targetIndices;
      if (clipId != null || clipNumber != null) {
        const found = resolveV1Clip(clipId, clipNumber);
        if (!found) return { ok: false, error: t("ai.err.clipNotFound") };
        targetIndices = new Set([found.index]);
      } else {
        targetIndices = new Set(state.clips.map((_, i) => i));
      }

      const nextClips = [];
      let totalCutCount = 0;
      let totalRemovedSec = 0;
      let anyDecoded = false;

      for (let i = 0; i < state.clips.length; i++) {
        const clip = state.clips[i];
        if (!targetIndices.has(i)) {
          nextClips.push(clip);
          continue;
        }
        const media = mediaOf(clip);
        const decoded = await decodeMediaAudio(media);
        if (!decoded) {
          nextClips.push(clip);
          continue;
        }
        anyDecoded = true;
        const { silences, keptSegments, totalRemoved } = detectSilentRegions(decoded.channels, decoded.sampleRate, {
          thresholdDb,
          minDuration,
          padding,
          rangeStart: clip.trimStart,
          rangeEnd: clip.trimEnd,
        });
        if (!silences.length || !keptSegments.length) {
          nextClips.push(clip);
          continue;
        }
        const replacement = applySilenceCutsToClip(clip, keptSegments, () => state.nextClipId++);
        if (!replacement) {
          nextClips.push(clip);
          continue;
        }
        replacement.forEach((sub) => nextClips.push(hydrateClip(sub)));
        totalCutCount += silences.length;
        totalRemovedSec += totalRemoved / clipSpeed(clip);
      }

      if (!anyDecoded) {
        return { ok: false, error: t("ai.err.noAudioTrack") };
      }
      if (totalCutCount === 0) {
        return { ok: true, mutated: false, summary: t("ai.act.noSilences") };
      }

      state.clips = nextClips;
      state.selectedClipId = state.clips[0]?.id ?? null;
      state.v1SelectionActive = true;
      return {
        ok: true,
        mutated: true,
        summary: t("ai.act.silencesRemoved", { count: totalCutCount, seconds: totalRemovedSec.toFixed(2) }),
      };
    },
  };
}

export function initAssistantUi() {
  const panel = document.getElementById("ai-panel");
  const toggleBtn = document.getElementById("btn-toggle-ai");
  const closeBtn = document.getElementById("ai-close");
  const settingsBtn = document.getElementById("ai-settings-toggle");
  const clearBtn = document.getElementById("ai-clear");
  const settingsBox = document.getElementById("ai-settings");
  const baseUrlInput = document.getElementById("ai-base-url");
  const modelInput = document.getElementById("ai-model");
  const apiKeyInput = document.getElementById("ai-api-key");
  const saveBtn = document.getElementById("ai-save-settings");
  const settingsStatus = document.getElementById("ai-settings-status");
  const messagesEl = document.getElementById("ai-messages");
  const form = document.getElementById("ai-form");
  const inputEl = document.getElementById("ai-input");
  const sendBtn = document.getElementById("ai-send");
  const presetsWrap = document.getElementById("ai-presets");

  if (!panel || !toggleBtn) return null;

  let settings = readSettings();
  let conversation = []; // { role: "user"|"assistant"|"tool", content, tool_calls?, tool_call_id? }
  let busy = false;
  let activeAbort = null;

  function syncSettingsInputs() {
    if (baseUrlInput) baseUrlInput.value = settings.baseUrl;
    if (modelInput) modelInput.value = settings.model;
    if (apiKeyInput) apiKeyInput.value = settings.apiKey;
  }
  syncSettingsInputs();

  function setOpen(open) {
    panel.classList.toggle("hidden", !open);
    toggleBtn.setAttribute("aria-pressed", String(open));
    document.body.classList.toggle("ai-open", open);
    if (open) inputEl?.focus();
  }

  toggleBtn.addEventListener("click", () => {
    setOpen(panel.classList.contains("hidden"));
  });
  closeBtn?.addEventListener("click", () => setOpen(false));

  settingsBtn?.addEventListener("click", () => {
    const nextHidden = !settingsBox.classList.contains("hidden");
    settingsBox.classList.toggle("hidden", nextHidden);
    settingsBtn.setAttribute("aria-expanded", String(!nextHidden));
  });

  presetsWrap?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-ai-preset]");
    if (!btn) return;
    const preset = PROVIDER_PRESETS[btn.dataset.aiPreset];
    if (!preset) return;
    if (baseUrlInput) baseUrlInput.value = preset.baseUrl;
    if (modelInput) modelInput.value = preset.model;
    settingsStatus.textContent = "";
  });

  saveBtn?.addEventListener("click", () => {
    const nextUrl = normalizeBaseUrl(baseUrlInput.value);
    const nextModel = String(modelInput.value || "").trim();
    if (!nextUrl) {
      settingsStatus.textContent = t("ai.err.invalidUrl");
      settingsStatus.className = "ai-settings-status is-error";
      return;
    }
    if (!nextModel) {
      settingsStatus.textContent = t("ai.err.missingModel");
      settingsStatus.className = "ai-settings-status is-error";
      return;
    }
    settings = { baseUrl: nextUrl, model: nextModel, apiKey: String(apiKeyInput.value || "").trim() };
    saveSettings(settings);
    settingsStatus.textContent = t("ai.settings.saved");
    settingsStatus.className = "ai-settings-status is-ok";
    setTimeout(() => {
      if (settingsBox && !settingsBox.classList.contains("hidden")) {
        settingsBox.classList.add("hidden");
        settingsBtn?.setAttribute("aria-expanded", "false");
      }
    }, 500);
  });

  function renderEmptyState() {
    messagesEl.replaceChildren();
    const empty = document.createElement("div");
    empty.className = "ai-empty";
    empty.textContent = t("ai.empty");
    messagesEl.appendChild(empty);
  }
  renderEmptyState();

  function appendMessage({ role, text, actions = [], isError = false, showUndo = false }) {
    messagesEl.querySelector(".ai-empty")?.remove();
    const item = document.createElement("div");
    item.className = `ai-msg ai-msg-${role}${isError ? " is-error" : ""}`;

    if (text) {
      const p = document.createElement("p");
      p.className = "ai-msg-text";
      p.textContent = text;
      item.appendChild(p);
    }

    if (actions.length) {
      const list = document.createElement("ul");
      list.className = "ai-actions";
      for (const act of actions) {
        const li = document.createElement("li");
        li.className = act.ok ? "ai-action-ok" : "ai-action-err";
        li.textContent = act.ok ? `✓ ${act.summary || act.name}` : `✗ ${act.name}: ${act.error}`;
        list.appendChild(li);
      }
      item.appendChild(list);
    }

    if (showUndo) {
      const undoBtn = document.createElement("button");
      undoBtn.type = "button";
      undoBtn.className = "btn-secondary ai-undo-btn";
      undoBtn.textContent = t("ai.undoTurn");
      undoBtn.addEventListener("click", () => {
        undo();
        undoBtn.disabled = true;
      });
      item.appendChild(undoBtn);
    }

    messagesEl.appendChild(item);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    return item;
  }

  clearBtn?.addEventListener("click", () => {
    activeAbort?.abort();
    conversation = [];
    renderEmptyState();
  });

  function formatApiError(res) {
    if (res.code === "tools_unsupported") return t("ai.err.toolsUnsupported");
    if (res.code === "auth_error") return t("ai.err.auth");
    if (res.code === "network_local") return t("ai.err.networkLocal");
    if (res.code === "network_error") return t("ai.err.network");
    if (res.code === "invalid_url") return t("ai.err.invalidUrl");
    if (res.code === "missing_model") return t("ai.err.missingModel");
    return res.error || t("ai.err.generic");
  }

  async function handleSubmit(e) {
    e.preventDefault();
    if (busy) return;
    const prompt = String(inputEl.value || "").trim();
    if (!prompt) return;

    // Pull latest settings from inputs if user typed without clicking save
    const currentUrl = normalizeBaseUrl(baseUrlInput?.value || settings.baseUrl);
    const currentModel = String(modelInput?.value || settings.model || "").trim();
    const currentKey = String(apiKeyInput?.value ?? settings.apiKey ?? "").trim();
    if (!currentUrl || !currentModel) {
      settingsBox?.classList.remove("hidden");
      settingsBtn?.setAttribute("aria-expanded", "true");
      appendMessage({ role: "assistant", text: !currentUrl ? t("ai.err.invalidUrl") : t("ai.err.missingModel"), isError: true });
      return;
    }
    settings = { baseUrl: currentUrl, model: currentModel, apiKey: currentKey };
    saveSettings(settings);

    inputEl.value = "";
    appendMessage({ role: "user", text: prompt });
    conversation.push({ role: "user", content: prompt });

    busy = true;
    sendBtn.disabled = true;
    const thinkingEl = appendMessage({ role: "assistant", text: t("ai.thinking") });
    activeAbort = new AbortController();

    const preTurnSnapshot = snapshotState();
    const allActions = [];
    let turnMutated = false;
    let finalReply = "";
    let errorMsg = "";

    try {
      const handlers = createEditorHandlers();

      for (let round = 0; round < 2; round++) {
        const sysMsg = { role: "system", content: buildSystemPrompt(state.currentLang, buildProjectSummary()) };
        const res = await callChatCompletions({
          baseUrl: settings.baseUrl,
          model: settings.model,
          apiKey: settings.apiKey,
          messages: [sysMsg, ...conversation.slice(-16)],
          tools: TOOL_DEFINITIONS,
          signal: activeAbort.signal,
        });

        if (!res.ok) {
          errorMsg = formatApiError(res);
          break;
        }

        const msg = res.message;
        if (!msg.tool_calls.length) {
          finalReply = msg.content || "";
          conversation.push({ role: "assistant", content: finalReply });
          break;
        }

        conversation.push({ role: "assistant", content: msg.content || "", tool_calls: msg.tool_calls });

        // Lock history during the turn so all mutations collapse into a single undo step.
        state.historyLock = true;
        let dispatched;
        try {
          dispatched = await dispatchToolCalls(msg.tool_calls, handlers);
        } finally {
          state.historyLock = false;
        }

        if (dispatched.anyMutated) turnMutated = true;
        allActions.push(...dispatched.results);

        for (const r of dispatched.results) {
          conversation.push({
            role: "tool",
            tool_call_id: r.id,
            content: JSON.stringify(r.ok ? { ok: true, summary: r.summary } : { ok: false, error: r.error }),
          });
        }

        if (msg.content) finalReply = msg.content;
      }

      if (turnMutated) {
        state.undoStack.push(preTurnSnapshot);
        if (state.undoStack.length > 80) state.undoStack.shift();
        state.redoStack = [];
        updateHistoryButtons();
        afterTimelineMutation({ reset: false });
        renderTimeline();
        renderInspector();
        renderOverlays();
        state.audioTrack?.render();
        state.videoTracks?.render();
        refreshPreviewIfPaused();
      }
    } catch (err) {
      state.historyLock = false;
      errorMsg = String(err?.message || err || t("ai.err.generic"));
    } finally {
      thinkingEl.remove();
      busy = false;
      sendBtn.disabled = false;
      activeAbort = null;
    }

    if (errorMsg) {
      appendMessage({ role: "assistant", text: errorMsg, actions: allActions, isError: true, showUndo: turnMutated });
    } else {
      const replyText = finalReply || (allActions.length ? t("ai.done") : t("ai.noReply"));
      appendMessage({ role: "assistant", text: replyText, actions: allActions, showUndo: turnMutated });
    }
  }

  form?.addEventListener("submit", handleSubmit);
  inputEl?.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      form?.requestSubmit();
    }
  });

  return {
    setOpen,
    renderLang: () => {
      const empty = messagesEl?.querySelector(".ai-empty");
      if (empty) empty.textContent = t("ai.empty");
    },
  };
}
