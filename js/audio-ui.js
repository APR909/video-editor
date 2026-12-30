// Independent audio track (A2): import, timeline lane, clip controls, track mixing and preview playback.
// Bound to the editor through a small API so main.js keeps ownership of history and export.
import {
  isAudioFile, clamp01, audioClipLength, audioTrackClipGain, trackGain, clampAudioTrim, MAX_AUDIO_BYTES,
} from "./audiotrack.js";
import { clampStrength, syncMediaVoiceFilter } from "./voice.js";

export function createAudioTrack(api) {
  const t = (key, vars) => api.t(key, vars);
  let media = [];  // { id, name, duration, url, peaks, buffer: { sampleRate, length, channels } }
  let clips = [];  // { id, mediaId, start, trimStart, trimEnd, volume, fadeIn, fadeOut }
  let tracks = {
    a1: { volume: 1, muted: false, voiceIsolation: false, voiceStrength: 0.7 },
    a2: { volume: 1, muted: false, voiceIsolation: false, voiceStrength: 0.7 },
  };
  let nextMediaId = 1;
  let nextClipId = 1;
  let selectedId = null;
  const players = new Map(); // clip id -> HTMLAudioElement

  const lane = document.getElementById("audio-track-lane");
  const fileInput = document.getElementById("audio-input");
  const addButton = document.getElementById("btn-add-audio");
  const errorEl = document.getElementById("audio-error");
  const mixer = document.getElementById("track-mixer");
  const inspector = document.getElementById("audio-inspector");

  const mediaOf = (clip) => media.find((m) => m.id === clip.mediaId);
  const selected = () => clips.find((c) => c.id === selectedId) || null;

  function showError(key) {
    if (!errorEl) return;
    errorEl.textContent = key ? t(key) : "";
    errorEl.classList.toggle("hidden", !key);
  }

  function snapshot() {
    return {
      media: media.map((m) => ({ ...m })),
      clips: clips.map((c) => ({ ...c })),
      tracks: { a1: { ...tracks.a1 }, a2: { ...tracks.a2 } },
      nextMediaId, nextClipId, selectedId,
    };
  }

  function restore(snap) {
    if (!snap) return;
    media = snap.media.map((m) => ({ ...m }));
    clips = snap.clips.map((c) => ({ ...c }));
    tracks = { a1: { ...snap.tracks.a1 }, a2: { ...snap.tracks.a2 } };
    nextMediaId = snap.nextMediaId;
    nextClipId = snap.nextClipId;
    selectedId = clips.some((c) => c.id === snap.selectedId) ? snap.selectedId : null;
    syncPlayers();
  }

  async function decode(file) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx();
    try {
      const decoded = await ctx.decodeAudioData(await file.arrayBuffer());
      const channels = [];
      for (let ch = 0; ch < decoded.numberOfChannels; ch++) channels.push(decoded.getChannelData(ch).slice());
      return { duration: decoded.duration, sampleRate: decoded.sampleRate, length: decoded.length, channels };
    } finally {
      ctx.close().catch(() => {});
    }
  }

  function peaksOf(buffer, buckets = 240) {
    const data = buffer.channels[0];
    const size = Math.max(1, Math.floor(data.length / buckets));
    const peaks = [];
    for (let b = 0; b < buckets; b++) {
      let max = 0;
      for (let i = b * size; i < Math.min(data.length, (b + 1) * size); i++) max = Math.max(max, Math.abs(data[i]));
      peaks.push(max);
    }
    return peaks;
  }

  function nextStart() {
    return clips.reduce((end, c) => Math.max(end, c.start + audioClipLength(c)), 0);
  }

  async function importFiles(files) {
    showError("");
    for (const file of files) {
      if (!isAudioFile(file)) { showError("audio.notAudio"); continue; }
      if (file.size > MAX_AUDIO_BYTES) { showError("audio.tooBig"); continue; }
      let buffer;
      try {
        buffer = await decode(file);
      } catch (err) {
        showError("audio.unreadable");
        continue;
      }
      if (!buffer.duration || !Number.isFinite(buffer.duration)) { showError("audio.unreadable"); continue; }
      api.pushHistory();
      const item = { id: nextMediaId++, name: file.name, duration: buffer.duration, url: URL.createObjectURL(file), peaks: peaksOf(buffer), buffer };
      media.push(item);
      const clip = { id: nextClipId++, mediaId: item.id, start: nextStart(), trimStart: 0, trimEnd: buffer.duration, volume: 1, fadeIn: 0, fadeOut: 0 };
      clips.push(clip);
      selectedId = clip.id;
      api.onSelectAudio();
    }
    syncPlayers();
    render();
    api.refresh();
  }

  function syncPlayers() {
    for (const [id, el] of players) {
      if (!clips.some((c) => c.id === id)) {
        el.pause();
        players.delete(id);
      }
    }
    for (const clip of clips) {
      const m = mediaOf(clip);
      let el = players.get(clip.id);
      if (!el && m) {
        el = new Audio();
        el.preload = "auto";
        el.src = m.url;
        players.set(clip.id, el);
      } else if (el && m && !el.src.endsWith(m.url)) {
        el.src = m.url;
      }
    }
  }

  function pauseAll() {
    players.forEach((el) => { if (!el.paused) el.pause(); });
  }

  /** Keep A2 playback aligned with the timeline. Called from the play loop, seeks and pauses. */
  function syncPlayback(time, playing) {
    const videoEnd = api.videoDuration();
    for (const clip of clips) {
      const el = players.get(clip.id);
      if (!el) continue;
      const len = audioClipLength(clip);
      const local = time - clip.start;
      const active = playing && local >= -0.02 && local < len && (videoEnd <= 0 || time < videoEnd);
      const gain = audioTrackClipGain(clip, Math.max(clip.start, time)) * trackGain(tracks.a2);
      el.volume = Math.max(0, Math.min(1, gain));
      syncMediaVoiceFilter(el, tracks.a2.voiceIsolation, tracks.a2.voiceStrength);
      if (!active) {
        if (!el.paused) el.pause();
        continue;
      }
      const target = clip.trimStart + Math.max(0, local);
      if (el.paused) {
        try { el.currentTime = target; } catch { /* not ready yet */ }
        el.play().catch(() => {});
      } else if (Math.abs(el.currentTime - target) > 0.15) {
        el.currentTime = target;
      }
    }
  }

  function displayDuration() {
    const video = api.videoDuration();
    if (video > 0) return video;
    return clips.reduce((end, c) => Math.max(end, c.start + audioClipLength(c)), 0);
  }

  function drawWave(canvas, clip) {
    const m = mediaOf(clip);
    const width = Math.max(1, Math.round(canvas.clientWidth || 120));
    const height = 34;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, width, height);
    if (!m || !m.peaks.length) return;
    const mid = height / 2;
    const len = audioClipLength(clip);
    ctx.fillStyle = "#7fd1ff";
    for (let x = 0; x < width; x++) {
      const sourceTime = clip.trimStart + (x / width) * len;
      const idx = Math.min(m.peaks.length - 1, Math.floor((sourceTime / m.duration) * m.peaks.length));
      const h = Math.max(1, (m.peaks[idx] || 0) * (height - 6));
      ctx.fillRect(x, mid - h / 2, 1, h);
    }
  }

  function renderLane() {
    if (!lane) return;
    lane.replaceChildren();
    const dur = displayDuration();
    for (const clip of clips) {
      const m = mediaOf(clip);
      const el = document.createElement("div");
      el.className = "a2-clip" + (clip.id === selectedId ? " is-selected" : "");
      el.dataset.audioId = String(clip.id);
      if (dur > 0) {
        el.style.left = (clip.start / dur) * 100 + "%";
        el.style.width = Math.max(0.5, (audioClipLength(clip) / dur) * 100) + "%";
      }
      const canvas = document.createElement("canvas");
      canvas.className = "a2-wave";
      const label = document.createElement("span");
      label.className = "a2-name";
      label.textContent = m ? m.name : "";
      el.append(canvas, label);
      el.title = m ? m.name : "";
      bindDrag(el, clip);
      lane.appendChild(el);
      requestAnimationFrame(() => drawWave(canvas, clip));
    }
  }

  function bindDrag(el, clip) {
    let startX = 0;
    let startValue = 0;
    let moved = false;
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      startX = e.clientX;
      startValue = clip.start;
      moved = false;
      el.setPointerCapture(e.pointerId);
    });
    el.addEventListener("pointermove", (e) => {
      if (!el.hasPointerCapture(e.pointerId)) return;
      const dx = e.clientX - startX;
      if (!moved && Math.abs(dx) < 3) return;
      if (!moved) {
        moved = true;
        api.pushHistory();
      }
      const dur = displayDuration();
      const width = lane.getBoundingClientRect().width || 1;
      clip.start = Math.max(0, startValue + (dx / width) * (dur || 1));
      if (dur > 0) el.style.left = (clip.start / dur) * 100 + "%";
    });
    const finish = (e) => {
      if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId);
      selectedId = clip.id;
      api.onSelectAudio();
      render();
      api.refresh();
    };
    el.addEventListener("pointerup", finish);
    el.addEventListener("pointercancel", finish);
  }

  function numberField(labelKey, value, min, max, step, onInput, onChange) {
    const label = document.createElement("label");
    label.className = "editor-control";
    const caption = document.createElement("span");
    caption.className = "ctrl-label";
    caption.textContent = t(labelKey);
    const input = document.createElement("input");
    input.type = "number";
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = value.toFixed(2);
    input.setAttribute("aria-label", t(labelKey));
    input.addEventListener("input", () => {
      const n = parseFloat(input.value);
      if (Number.isFinite(n)) onInput(n);
    });
    input.addEventListener("change", () => {
      onChange();
      render();
      api.refresh();
    });
    label.append(caption, input);
    return label;
  }

  function renderInspector() {
    if (!inspector) return;
    const clip = selected();
    inspector.replaceChildren();
    inspector.classList.toggle("hidden", !clip);
    if (!clip) return;
    const m = mediaOf(clip);
    const title = document.createElement("p");
    title.className = "eyebrow mono";
    title.textContent = t("audio.clipTitle");
    const name = document.createElement("p");
    name.className = "a2-inspector-name";
    name.textContent = m ? m.name : "";
    inspector.append(title, name);
    const dur = m ? m.duration : clip.trimEnd;
    const len = audioClipLength(clip);
    const commit = () => api.commitGesture();
    const gesture = () => api.beginGesture();
    const fields = [
      ["audio.start", clip.start, 0, 36000, 0.1, (n) => { clip.start = Math.max(0, n); }],
      ["audio.trimStart", clip.trimStart, 0, dur, 0.1, (n) => { const c = clampAudioTrim(dur, n, clip.trimEnd); clip.trimStart = c.trimStart; clip.trimEnd = c.trimEnd; }],
      ["audio.trimEnd", clip.trimEnd, 0, dur, 0.1, (n) => { const c = clampAudioTrim(dur, clip.trimStart, n); clip.trimStart = c.trimStart; clip.trimEnd = c.trimEnd; }],
      ["audio.volume", clip.volume, 0, 1, 0.05, (n) => { clip.volume = clamp01(n); }],
      ["audio.fadeIn", clip.fadeIn, 0, len, 0.1, (n) => { clip.fadeIn = Math.max(0, Math.min(len, n)); }],
      ["audio.fadeOut", clip.fadeOut, 0, len, 0.1, (n) => { clip.fadeOut = Math.max(0, Math.min(len, n)); }],
    ];
    for (const [key, value, min, max, step, apply] of fields) {
      const field = numberField(key, value, min, max, step, (n) => {
        gesture();
        apply(n);
        renderLane();
        syncPlayback(api.playhead(), api.isPlaying());
      }, commit);
      field.querySelector("input").addEventListener("focus", gesture);
      inspector.appendChild(field);
    }
    const del = document.createElement("button");
    del.type = "button";
    del.className = "btn-secondary";
    del.id = "btn-delete-audio";
    del.textContent = t("audio.delete");
    del.addEventListener("click", deleteSelected);
    inspector.appendChild(del);
  }

  function deleteSelected() {
    const clip = selected();
    if (!clip) return false;
    api.pushHistory();
    clips = clips.filter((c) => c.id !== clip.id);
    selectedId = null;
    syncPlayers();
    render();
    api.refresh();
    return true;
  }

  function renderMixer() {
    if (!mixer) return;
    mixer.replaceChildren();
    for (const key of ["a1", "a2"]) {
      const group = document.createElement("div");
      group.className = "mixer-track";
      const label = document.createElement("span");
      label.className = "mono mixer-label";
      label.textContent = key.toUpperCase();
      const slider = document.createElement("input");
      slider.type = "range";
      slider.min = "0";
      slider.max = "1";
      slider.step = "0.05";
      slider.value = String(tracks[key].volume);
      slider.id = "track-" + key + "-volume";
      slider.setAttribute("aria-label", t("audio.trackVolume", { track: key.toUpperCase() }));
      api.trackGesture(slider);
      slider.addEventListener("input", () => {
        tracks[key].volume = clamp01(slider.value);
        api.applyVideoVolume();
        syncPlayback(api.playhead(), api.isPlaying());
      });
      slider.addEventListener("change", () => api.commitGesture());
      const mute = document.createElement("button");
      mute.type = "button";
      mute.className = "btn-secondary mixer-mute" + (tracks[key].muted ? " is-on" : "");
      mute.id = "track-" + key + "-mute";
      mute.textContent = t("audio.mute");
      mute.setAttribute("aria-pressed", String(tracks[key].muted));
      mute.addEventListener("click", () => {
        api.pushHistory();
        tracks[key].muted = !tracks[key].muted;
        api.applyVideoVolume();
        renderMixer();
        syncPlayback(api.playhead(), api.isPlaying());
      });
      const voiceBtn = document.createElement("button");
      voiceBtn.type = "button";
      voiceBtn.className = "btn-secondary mixer-voice" + (tracks[key].voiceIsolation ? " is-on" : "");
      voiceBtn.id = "track-" + key + "-voice";
      voiceBtn.textContent = t("audio.voice");
      voiceBtn.title = t("audio.voiceHint");
      voiceBtn.setAttribute("aria-pressed", String(Boolean(tracks[key].voiceIsolation)));
      voiceBtn.addEventListener("click", () => {
        api.pushHistory();
        tracks[key].voiceIsolation = !tracks[key].voiceIsolation;
        api.applyVideoVolume();
        renderMixer();
        syncPlayback(api.playhead(), api.isPlaying());
      });
      const voiceRange = document.createElement("input");
      voiceRange.type = "range";
      voiceRange.className = "mixer-voice-range";
      voiceRange.min = "0";
      voiceRange.max = "1";
      voiceRange.step = "0.05";
      voiceRange.value = String(clampStrength(tracks[key].voiceStrength, 0.7));
      voiceRange.id = "track-" + key + "-voice-strength";
      voiceRange.disabled = !tracks[key].voiceIsolation;
      voiceRange.title = t("audio.voiceHint");
      voiceRange.setAttribute("aria-label", t("audio.voiceStrength", { track: key.toUpperCase() }));
      api.trackGesture(voiceRange);
      voiceRange.addEventListener("input", () => {
        tracks[key].voiceStrength = clampStrength(voiceRange.value, 0.7);
        api.applyVideoVolume();
        syncPlayback(api.playhead(), api.isPlaying());
      });
      voiceRange.addEventListener("change", () => api.commitGesture());
      group.append(label, slider, mute, voiceBtn, voiceRange);
      mixer.appendChild(group);
    }
    const note = document.createElement("span");
    note.className = "mixer-dsp-note";
    note.textContent = t("audio.voiceHint");
    mixer.appendChild(note);
  }

  function render() {
    renderLane();
    renderInspector();
    renderMixer();
  }

  function bindImport() {
    addButton?.addEventListener("click", () => fileInput?.click());
    fileInput?.addEventListener("change", () => {
      if (fileInput.files.length) importFiles([...fileInput.files]);
      fileInput.value = "";
    });
    const zone = document.getElementById("dropzone");
    zone?.addEventListener("drop", (e) => {
      const files = [...(e.dataTransfer?.files || [])].filter(isAudioFile);
      if (files.length) importFiles(files);
    });
    for (const target of [lane, document.getElementById("track-body")]) {
      target?.addEventListener("dragover", (e) => {
        if ([...(e.dataTransfer?.items || [])].some((i) => i.kind === "file")) e.preventDefault();
      });
      target?.addEventListener("drop", (e) => {
        const files = [...(e.dataTransfer?.files || [])];
        const audio = files.filter(isAudioFile);
        if (!audio.length) return;
        e.preventDefault();
        importFiles(audio);
      });
    }
  }
  bindImport();

  return {
    snapshot,
    restore,
    render,
    pauseAll,
    syncPlayback,
    deleteSelected,
    hasSelection: () => Boolean(selected()),
    clearSelection: () => { selectedId = null; },
    a1Gain: () => trackGain(tracks.a1),
    a2Gain: () => trackGain(tracks.a2),
    trackVoice: (key) => ({ enabled: Boolean(tracks[key]?.voiceIsolation), strength: clampStrength(tracks[key]?.voiceStrength, 0.7) }),
    exportClips: () => clips.map((c) => ({ ...c, buffer: mediaOf(c)?.buffer || null })),
    hasClips: () => clips.length > 0,
  };
}
