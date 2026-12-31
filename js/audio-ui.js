// Multi-track audio (A1-A4): A1 is V1's audio; A2-A4 are independent free audio tracks.
// Bound to the editor through a small API so main.js keeps ownership of history and export.
import {
  isAudioFile, clamp01, audioClipLength, audioTrackClipGain, trackGain, clampAudioTrim, MAX_AUDIO_BYTES,
} from "./audiotrack.js";
import { clampStrength, syncMediaVoiceFilter } from "./voice.js";

const MAX_AUDIO_TRACKS = 4;
const ALL_KEYS = ["a1", "a2", "a3", "a4"];

function defaultTrackState() {
  return { volume: 1, muted: false, voiceIsolation: false, voiceStrength: 0.7 };
}

export function createAudioTrack(api) {
  const t = (key, vars) => api.t(key, vars);
  let trackCount = 2; // 1 = A1 only, 2 = A1+A2 (default), up to 4 (A1..A4)
  let media = [];     // { id, name, duration, url, peaks, buffer: { sampleRate, length, channels } }
  let clips = [];     // { id, track: "a2"|"a3"|"a4", mediaId, start, trimStart, trimEnd, volume, fadeIn, fadeOut }
  let tracks = {
    a1: defaultTrackState(),
    a2: defaultTrackState(),
    a3: defaultTrackState(),
    a4: defaultTrackState(),
  };
  let nextMediaId = 1;
  let nextClipId = 1;
  let selectedId = null;
  let pendingImportTrack = "a2";
  let scrollToTrack = null;
  const players = new Map(); // clip id -> HTMLAudioElement

  const headsWrap = document.getElementById("audio-track-heads");
  const lanesWrap = document.getElementById("audio-extra-lanes");
  const fileInput = document.getElementById("audio-input");
  const addButton = document.getElementById("btn-add-audio");
  const addTrackBtn = document.getElementById("btn-add-audio-track");
  const removeTrackBtn = document.getElementById("btn-remove-audio-track");
  const errorEl = document.getElementById("audio-error");
  const mixer = document.getElementById("track-mixer");
  const inspector = document.getElementById("audio-inspector");

  const activeKeys = () => ALL_KEYS.slice(0, trackCount);
  const extraKeys = () => ALL_KEYS.slice(1, trackCount);
  const mediaOf = (clip) => media.find((m) => m.id === clip.mediaId);
  const selected = () => clips.find((c) => c.id === selectedId) || null;

  function showError(key) {
    if (!errorEl) return;
    errorEl.textContent = key ? t(key) : "";
    errorEl.classList.toggle("hidden", !key);
  }

  function snapshot() {
    const tSnap = {};
    for (const k of ALL_KEYS) tSnap[k] = { ...tracks[k] };
    return {
      trackCount,
      media: media.map((m) => ({ ...m })),
      clips: clips.map((c) => ({ ...c })),
      tracks: tSnap,
      nextMediaId, nextClipId, selectedId,
    };
  }

  function restore(snap) {
    if (!snap) return;
    trackCount = Math.max(1, Math.min(MAX_AUDIO_TRACKS, snap.trackCount || 2));
    media = snap.media.map((m) => ({ ...m }));
    clips = snap.clips.map((c) => ({ track: "a2", ...c }));
    const nextTracks = {};
    for (const k of ALL_KEYS) nextTracks[k] = { ...defaultTrackState(), ...(snap.tracks?.[k] || {}) };
    tracks = nextTracks;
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

  function nextStart(trackKey) {
    return clips
      .filter((c) => c.track === trackKey)
      .reduce((end, c) => Math.max(end, c.start + audioClipLength(c)), 0);
  }

  async function importFiles(files, targetTrack = "a2") {
    showError("");
    const targetIdx = ALL_KEYS.indexOf(targetTrack);
    const key = targetIdx >= 1 ? targetTrack : "a2";
    const neededCount = Math.max(2, ALL_KEYS.indexOf(key) + 1);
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
      if (trackCount < neededCount) trackCount = neededCount;
      const item = { id: nextMediaId++, name: file.name, duration: buffer.duration, url: URL.createObjectURL(file), peaks: peaksOf(buffer), buffer };
      media.push(item);
      const clip = { id: nextClipId++, track: key, mediaId: item.id, start: nextStart(key), trimStart: 0, trimEnd: buffer.duration, volume: 1, fadeIn: 0, fadeOut: 0 };
      clips.push(clip);
      selectedId = clip.id;
      api.onSelectAudio();
    }
    syncPlayers();
    render();
    api.refresh();
  }

  function addTrack() {
    if (trackCount >= MAX_AUDIO_TRACKS) return;
    api.pushHistory();
    trackCount++;
    scrollToTrack = ALL_KEYS[trackCount - 1];
    render();
    api.refresh();
  }

  function removeTrack() {
    if (trackCount <= 1) return;
    api.pushHistory();
    const removedKey = ALL_KEYS[trackCount - 1];
    trackCount--;
    clips = clips.filter((c) => c.track !== removedKey);
    if (selectedId && !clips.some((c) => c.id === selectedId)) selectedId = null;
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

  function syncPlayback(time, playing) {
    const videoEnd = api.videoDuration();
    const allowed = new Set(extraKeys());
    for (const clip of clips) {
      const el = players.get(clip.id);
      if (!el) continue;
      if (!allowed.has(clip.track)) {
        if (!el.paused) el.pause();
        continue;
      }
      const tr = tracks[clip.track] || tracks.a2;
      const len = audioClipLength(clip);
      const local = time - clip.start;
      const active = playing && local >= -0.02 && local < len && (videoEnd <= 0 || time < videoEnd);
      const gain = audioTrackClipGain(clip, Math.max(clip.start, time)) * trackGain(tr);
      el.volume = Math.max(0, Math.min(1, gain));
      syncMediaVoiceFilter(el, tr.voiceIsolation, tr.voiceStrength);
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

  function bindDrag(el, lane, clip) {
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

  function renderLanes() {
    if (!headsWrap || !lanesWrap) return;
    headsWrap.replaceChildren();
    lanesWrap.replaceChildren();
    const dur = displayDuration();
    for (const key of extraKeys()) {
      const labelText = key.toUpperCase();
      const head = document.createElement("div");
      head.className = "track-head track-head-a2";
      head.dataset.audioTrackHead = key;
      const lbl = document.createElement("span");
      lbl.textContent = labelText;
      const addBtn = document.createElement("button");
      addBtn.type = "button";
      addBtn.className = "track-head-add";
      addBtn.dataset.addAudioTrack = key;
      addBtn.textContent = "+";
      addBtn.title = t("tracks.addClipTo", { track: labelText });
      addBtn.setAttribute("aria-label", t("tracks.addClipTo", { track: labelText }));
      addBtn.addEventListener("click", () => {
        pendingImportTrack = key;
        fileInput?.click();
      });
      head.append(lbl, addBtn);
      headsWrap.appendChild(head);

      const lane = document.createElement("div");
      lane.className = "audio-track-lane";
      if (key === "a2") lane.id = "audio-track-lane";
      lane.dataset.audioTrack = key;
      lane.setAttribute("aria-label", labelText);
      lane.addEventListener("dragover", (e) => {
        if ([...(e.dataTransfer?.items || [])].some((i) => i.kind === "file")) e.preventDefault();
      });
      lane.addEventListener("drop", (e) => {
        const audio = [...(e.dataTransfer?.files || [])].filter(isAudioFile);
        if (!audio.length) return;
        e.preventDefault();
        e.stopPropagation();
        importFiles(audio, key);
      });

      for (const clip of clips.filter((c) => c.track === key)) {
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
        bindDrag(el, lane, clip);
        lane.appendChild(el);
        requestAnimationFrame(() => drawWave(canvas, clip));
      }
      lanesWrap.appendChild(lane);
    }
    if (scrollToTrack) {
      const target = lanesWrap.querySelector('[data-audio-track="' + scrollToTrack + '"]');
      scrollToTrack = null;
      if (target) requestAnimationFrame(() => target.scrollIntoView({ block: "nearest" }));
    }
    if (addButton) {
      const key = trackCount > 2 ? "audio.addMulti" : "audio.add";
      if (addButton.dataset.i18n !== key) {
        addButton.dataset.i18n = key;
        addButton.textContent = t(key);
      }
    }
    if (addTrackBtn) addTrackBtn.disabled = trackCount >= MAX_AUDIO_TRACKS;
    if (removeTrackBtn) removeTrackBtn.disabled = trackCount <= 1;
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

    // Track selector (A2..A{trackCount})
    if (extraKeys().length > 1) {
      const trLabel = document.createElement("label");
      trLabel.className = "editor-control";
      const trCap = document.createElement("span");
      trCap.className = "ctrl-label";
      trCap.textContent = t("tracks.track");
      const sel = document.createElement("select");
      sel.id = "audio-clip-track";
      sel.setAttribute("aria-label", t("tracks.track"));
      for (const k of extraKeys()) {
        const opt = document.createElement("option");
        opt.value = k;
        opt.textContent = k.toUpperCase();
        if (k === clip.track) opt.selected = true;
        sel.appendChild(opt);
      }
      sel.addEventListener("change", () => {
        api.pushHistory();
        clip.track = sel.value;
        render();
        api.refresh();
        syncPlayback(api.playhead(), api.isPlaying());
      });
      trLabel.append(trCap, sel);
      inspector.appendChild(trLabel);
    }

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
        renderLanes();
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
    for (const key of activeKeys()) {
      const tr = tracks[key];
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
      slider.value = String(tr.volume);
      slider.id = "track-" + key + "-volume";
      slider.setAttribute("aria-label", t("audio.trackVolume", { track: key.toUpperCase() }));
      api.trackGesture(slider);
      slider.addEventListener("input", () => {
        tr.volume = clamp01(slider.value);
        api.applyVideoVolume();
        syncPlayback(api.playhead(), api.isPlaying());
      });
      slider.addEventListener("change", () => api.commitGesture());
      const mute = document.createElement("button");
      mute.type = "button";
      mute.className = "btn-secondary mixer-mute" + (tr.muted ? " is-on" : "");
      mute.id = "track-" + key + "-mute";
      mute.textContent = t("audio.mute");
      mute.setAttribute("aria-pressed", String(tr.muted));
      mute.addEventListener("click", () => {
        api.pushHistory();
        tr.muted = !tr.muted;
        api.applyVideoVolume();
        renderMixer();
        syncPlayback(api.playhead(), api.isPlaying());
      });
      const voiceBtn = document.createElement("button");
      voiceBtn.type = "button";
      voiceBtn.className = "btn-secondary mixer-voice" + (tr.voiceIsolation ? " is-on" : "");
      voiceBtn.id = "track-" + key + "-voice";
      voiceBtn.textContent = t("audio.voice");
      voiceBtn.title = t("audio.voiceHint");
      voiceBtn.setAttribute("aria-pressed", String(Boolean(tr.voiceIsolation)));
      voiceBtn.addEventListener("click", () => {
        api.pushHistory();
        tr.voiceIsolation = !tr.voiceIsolation;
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
      voiceRange.value = String(clampStrength(tr.voiceStrength, 0.7));
      voiceRange.id = "track-" + key + "-voice-strength";
      voiceRange.disabled = !tr.voiceIsolation;
      voiceRange.hidden = !tr.voiceIsolation;
      voiceRange.title = t("audio.voiceHint");
      voiceRange.setAttribute("aria-label", t("audio.voiceStrength", { track: key.toUpperCase() }));
      api.trackGesture(voiceRange);
      voiceRange.addEventListener("input", () => {
        tr.voiceStrength = clampStrength(voiceRange.value, 0.7);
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
    renderLanes();
    renderInspector();
    renderMixer();
  }

  function bindImport() {
    addButton?.addEventListener("click", () => {
      pendingImportTrack = "a2";
      fileInput?.click();
    });
    addTrackBtn?.addEventListener("click", addTrack);
    removeTrackBtn?.addEventListener("click", removeTrack);
    fileInput?.addEventListener("change", () => {
      if (fileInput.files.length) importFiles([...fileInput.files], pendingImportTrack);
      fileInput.value = "";
    });
    const zone = document.getElementById("dropzone");
    zone?.addEventListener("drop", (e) => {
      const files = [...(e.dataTransfer?.files || [])].filter(isAudioFile);
      if (files.length) importFiles(files, "a2");
    });
    document.getElementById("track-body")?.addEventListener("drop", (e) => {
      const files = [...(e.dataTransfer?.files || [])].filter(isAudioFile);
      if (!files.length) return;
      e.preventDefault();
      importFiles(files, "a2");
    });
    document.getElementById("track-body")?.addEventListener("dragover", (e) => {
      if ([...(e.dataTransfer?.items || [])].some((i) => i.kind === "file")) e.preventDefault();
    });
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
    exportTracks: () => extraKeys().map((key) => ({
      key,
      gain: trackGain(tracks[key]),
      voice: { enabled: Boolean(tracks[key]?.voiceIsolation), strength: clampStrength(tracks[key]?.voiceStrength, 0.7) },
      clips: clips.filter((c) => c.track === key).map((c) => ({ ...c, buffer: mediaOf(c)?.buffer || null })),
    })),
    hasClips: () => clips.length > 0,
    trackCount: () => trackCount,
    setTrackSettings: (key, patch = {}) => {
      const idx = ALL_KEYS.indexOf(key);
      if (idx < 0) return false;
      if (idx + 1 > trackCount) trackCount = idx + 1;
      const tr = tracks[key];
      if (patch.volume != null) tr.volume = Math.max(0, Math.min(2, Number(patch.volume)));
      if (patch.muted != null) tr.muted = Boolean(patch.muted);
      if (patch.voiceIsolation != null) tr.voiceIsolation = Boolean(patch.voiceIsolation);
      if (patch.voiceStrength != null) tr.voiceStrength = clampStrength(patch.voiceStrength, tr.voiceStrength);
      render();
      api.onMixChange?.();
      return true;
    },
    deleteClipById: (id) => {
      const idx = clips.findIndex((c) => c.id === id);
      if (idx < 0) return false;
      clips.splice(idx, 1);
      if (selectedId === id) selectedId = null;
      syncPlayers();
      render();
      return true;
    },
    trimClipById: (id, trimStart, trimEnd) => {
      const clip = clips.find((c) => c.id === id);
      const m = clip ? mediaOf(clip) : null;
      if (!clip || !m) return null;
      const next = clampAudioTrim(m.duration, trimStart ?? clip.trimStart, trimEnd ?? clip.trimEnd);
      clip.trimStart = next.trimStart;
      clip.trimEnd = next.trimEnd;
      render();
      return next;
    },
    moveClipById: (id, start, targetTrack) => {
      const clip = clips.find((c) => c.id === id);
      if (!clip) return false;
      if (start != null) clip.start = Math.max(0, Number(start) || 0);
      if (targetTrack && ALL_KEYS.indexOf(targetTrack) >= 1) {
        const idx = ALL_KEYS.indexOf(targetTrack);
        if (idx + 1 > trackCount) trackCount = idx + 1;
        clip.track = targetTrack;
      }
      render();
      return true;
    },
    getSummary: () => {
      const tSummary = {};
      for (const k of activeKeys()) {
        tSummary[k] = {
          volume: Number(tracks[k].volume.toFixed(2)),
          muted: Boolean(tracks[k].muted),
          voiceIsolation: Boolean(tracks[k].voiceIsolation),
        };
      }
      return {
        trackCount,
        tracks: tSummary,
        clips: clips.map((c) => ({
          id: c.id,
          track: c.track,
          name: mediaOf(c)?.name || ("audio-" + c.id),
          start: Number(c.start.toFixed(3)),
          duration: Number(audioClipLength(c).toFixed(3)),
          trimStart: Number(c.trimStart.toFixed(3)),
          trimEnd: Number(c.trimEnd.toFixed(3)),
        })),
      };
    },
  };
}
