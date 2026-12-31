// Multi-track overlay video lanes (V2-V4): add/remove tracks, import/drag clips,
// PiP transform inspector, live preview sync and export compositing.
import { clampTransform } from "./logic.js";
import { copyChromaKey, chromaKeyActive, applyChromaKeyToCanvas } from "./chroma.js";
import { buildChromaControls } from "./chroma-ui.js";
import {
  MAX_VIDEO_TRACKS, defaultOverlayTransform, overlayClipLength,
  clampOverlayTrim, overlayTimelineDuration, activeOverlaysAt,
} from "./videotracks.js";

export function createVideoTracks(api) {
  const t = (key, vars) => api.t(key, vars);
  let trackCount = 1; // 1 = V1 only, up to 4 (V1..V4)
  let clips = [];     // { id, track, mediaId, name, file, objectUrl, duration, width, height, start, trimStart, trimEnd, transform, input, videoTrack }
  let nextId = 1;
  let selectedId = null;
  let pendingImportTrack = 2;
  let scrollToTrack = null;
  const players = new Map(); // clip id -> HTMLVideoElement (muted)

  const headsWrap = document.getElementById("video-track-heads");
  const lanesWrap = document.getElementById("video-overlay-lanes");
  const inspector = document.getElementById("overlay-video-inspector");
  const btnAdd = document.getElementById("btn-add-video-track");
  const btnRemove = document.getElementById("btn-remove-video-track");
  const fileInput = document.getElementById("overlay-video-input");

  const selected = () => clips.find((c) => c.id === selectedId) || null;

  function snapshot() {
    return {
      trackCount,
      nextId,
      selectedId,
      clips: clips.map((c) => ({ ...c, transform: { ...c.transform }, chromaKey: copyChromaKey(c.chromaKey) })),
    };
  }

  function restore(snap) {
    if (!snap) return;
    trackCount = Math.max(1, Math.min(MAX_VIDEO_TRACKS, snap.trackCount || 1));
    nextId = snap.nextId || 1;
    clips = (snap.clips || []).map((c) => ({ ...c, transform: clampTransform(c.transform), chromaKey: copyChromaKey(c.chromaKey) }));
    selectedId = clips.some((c) => c.id === snap.selectedId) ? snap.selectedId : null;
    syncPlayers();
  }

  function syncPlayers() {
    for (const [id, el] of players) {
      if (!clips.some((c) => c.id === id)) {
        el.pause();
        players.delete(id);
      }
    }
    for (const clip of clips) {
      let el = players.get(clip.id);
      if (!el) {
        el = document.createElement("video");
        el.muted = true;
        el.playsInline = true;
        el.preload = "auto";
        el.src = clip.objectUrl;
        players.set(clip.id, el);
      } else if (el.src !== clip.objectUrl) {
        el.src = clip.objectUrl;
      }
    }
  }

  function pauseAll() {
    players.forEach((el) => { if (!el.paused) el.pause(); });
  }

  function nextStartOn(track) {
    return clips
      .filter((c) => c.track === track)
      .reduce((end, c) => Math.max(end, c.start + overlayClipLength(c)), 0);
  }

  async function importFiles(files, targetTrack = 2) {
    const track = Math.max(2, Math.min(MAX_VIDEO_TRACKS, targetTrack));
    let added = false;
    for (const file of files) {
      const info = await api.probeVideoFile(file);
      if (!info) continue;
      if (!added) api.pushHistory();
      added = true;
      if (trackCount < track) { trackCount = track; scrollToTrack = track; }
      const clip = {
        id: nextId++,
        track,
        mediaId: info.mediaId,
        name: file.name,
        file,
        objectUrl: info.objectUrl,
        duration: info.duration,
        width: info.width,
        height: info.height,
        start: nextStartOn(track),
        trimStart: 0,
        trimEnd: info.duration,
        transform: defaultOverlayTransform(),
        input: info.input,
        videoTrack: info.videoTrack,
      };
      clips.push(clip);
      selectedId = clip.id;
      api.onSelectOverlay();
    }
    if (added) {
      syncPlayers();
      render();
      api.refresh();
    }
  }

  function addTrack() {
    if (trackCount >= MAX_VIDEO_TRACKS) return;
    api.pushHistory();
    trackCount++;
    scrollToTrack = trackCount;
    render();
    api.refresh();
  }

  function removeTrack() {
    if (trackCount <= 1) return;
    api.pushHistory();
    const removed = trackCount;
    trackCount--;
    clips = clips.filter((c) => c.track <= trackCount);
    if (selectedId && !clips.some((c) => c.id === selectedId)) selectedId = null;
    syncPlayers();
    render();
    api.refresh();
  }

  function takeSelected() {
    const clip = selected();
    if (!clip) return null;
    clips = clips.filter((c) => c.id !== clip.id);
    selectedId = null;
    syncPlayers();
    return clip;
  }

  function addClipFromMedia(media, track, start, trimStart, trimEnd, chromaKey = null) {
    const tr = Math.max(2, Math.min(MAX_VIDEO_TRACKS, track));
    if (trackCount < tr) { trackCount = tr; scrollToTrack = tr; }
    const clip = {
      id: nextId++,
      track: tr,
      mediaId: media.mediaId,
      name: media.name,
      file: media.file,
      objectUrl: media.objectUrl,
      duration: media.duration,
      width: media.width,
      height: media.height,
      start: Math.max(0, start),
      trimStart,
      trimEnd,
      transform: defaultOverlayTransform(),
      chromaKey: copyChromaKey(chromaKey),
      input: media.input,
      videoTrack: media.videoTrack,
    };
    clips.push(clip);
    selectedId = clip.id;
    syncPlayers();
    return clip;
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

  async function seekVideo(el, time) {
    if (api.seekMedia) {
      if (el.readyState < 1) {
        await new Promise((resolve) => {
          const done = () => { el.removeEventListener("loadedmetadata", done); el.removeEventListener("error", done); resolve(); };
          el.addEventListener("loadedmetadata", done, { once: true });
          el.addEventListener("error", done, { once: true });
        });
      }
      await api.seekMedia(el, time);
    }
  }

  async function seekTo(time) {
    const active = activeOverlaysAt(clips, time, trackCount);
    await Promise.all(active.map(({ clip, localTime }) => {
      const el = players.get(clip.id);
      return el ? seekVideo(el, localTime) : Promise.resolve();
    }));
  }

  function syncPlayback(time, playing) {
    const activeMap = new Map(activeOverlaysAt(clips, time, trackCount).map((a) => [a.clip.id, a.localTime]));
    for (const clip of clips) {
      const el = players.get(clip.id);
      if (!el) continue;
      const localTime = activeMap.get(clip.id);
      if (!playing || localTime === undefined) {
        if (!el.paused) el.pause();
        continue;
      }
      if (el.paused) {
        try { el.currentTime = localTime; } catch { /* not ready */ }
        el.play().catch(() => {});
      } else if (Math.abs(el.currentTime - localTime) > 0.15) {
        el.currentTime = localTime;
      }
    }
  }

  function drawOnContext(targetCtx, w, h, time) {
    for (const { clip } of activeOverlaysAt(clips, time, trackCount)) {
      const el = players.get(clip.id);
      if (!el || el.readyState < 2) continue;
      drawOverlay(targetCtx, clip, el, el.videoWidth || clip.width || w, el.videoHeight || clip.height || h, w, h);
    }
  }

  const keyLayers = new Map();
  function drawOverlay(targetCtx, clip, source, sw, sh, w, h) {
    if (!chromaKeyActive(clip)) {
      api.drawTransformed(targetCtx, source, sw, sh, w, h, 1, clip.transform);
      return;
    }
    let layer = keyLayers.get(clip.id);
    if (!layer) { layer = document.createElement("canvas"); keyLayers.set(clip.id, layer); }
    if (layer.width !== w || layer.height !== h) { layer.width = w; layer.height = h; }
    const lctx = layer.getContext("2d");
    lctx.clearRect(0, 0, w, h);
    api.drawTransformed(lctx, source, sw, sh, w, h, 1, clip.transform);
    applyChromaKeyToCanvas(layer, clip.chromaKey, "transparent");
    targetCtx.drawImage(layer, 0, 0);
  }

  async function prepareExportSinks(outWidth) {
    const sinks = new Map();
    for (const clip of clips) {
      if (clip.track < 2 || clip.track > trackCount || !clip.videoTrack) continue;
      if (await clip.videoTrack.canDecode()) {
        sinks.set(clip.id, api.createCanvasSink(clip.videoTrack, outWidth));
      }
    }
    return sinks;
  }

  async function drawExportOverlays(exportCtx, outWidth, outHeight, time, sinks) {
    for (const { clip, localTime } of activeOverlaysAt(clips, time, trackCount)) {
      const sink = sinks.get(clip.id);
      if (!sink) continue;
      const res = await sink.getCanvas(localTime);
      if (!res?.canvas) continue;
      drawOverlay(exportCtx, clip, res.canvas, res.canvas.width, res.canvas.height, outWidth, outHeight);
    }
  }

  function bindDrag(el, lane, clip) {
    let startX = 0, startVal = 0, moved = false;
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      startX = e.clientX;
      startVal = clip.start;
      moved = false;
      el.setPointerCapture(e.pointerId);
    });
    el.addEventListener("pointermove", (e) => {
      if (!el.hasPointerCapture(e.pointerId)) return;
      const dx = e.clientX - startX;
      if (!moved && Math.abs(dx) < 3) return;
      if (!moved) { moved = true; api.pushHistory(); }
      const dur = api.totalDuration() || 1;
      const width = lane.getBoundingClientRect().width || 1;
      clip.start = Math.max(0, startVal + (dx / width) * dur);
      el.style.left = (clip.start / dur) * 100 + "%";
    });
    const finish = (e) => {
      if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId);
      selectedId = clip.id;
      api.onSelectOverlay();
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
    const dur = api.totalDuration();
    // Render V4, V3, V2 top-to-bottom above V1
    for (let tr = trackCount; tr >= 2; tr--) {
      const head = document.createElement("div");
      head.className = "track-head track-head-vx";
      head.dataset.videoTrackHead = String(tr);
      const lbl = document.createElement("span");
      lbl.textContent = "V" + tr;
      const addBtn = document.createElement("button");
      addBtn.type = "button";
      addBtn.className = "track-head-add";
      addBtn.dataset.addVideoTrack = String(tr);
      addBtn.textContent = "+";
      addBtn.title = t("tracks.addClipTo", { track: "V" + tr });
      addBtn.setAttribute("aria-label", t("tracks.addClipTo", { track: "V" + tr }));
      addBtn.addEventListener("click", () => {
        pendingImportTrack = tr;
        fileInput?.click();
      });
      head.append(lbl, addBtn);
      headsWrap.appendChild(head);

      const lane = document.createElement("div");
      lane.className = "video-overlay-lane";
      lane.dataset.videoTrack = String(tr);
      lane.setAttribute("aria-label", "V" + tr);
      lane.addEventListener("dragover", (e) => {
        if ([...(e.dataTransfer?.items || [])].some((i) => i.kind === "file")) e.preventDefault();
      });
      lane.addEventListener("drop", (e) => {
        const files = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith("video/") || /\.(mp4|webm|mov|mkv|avi)$/i.test(f.name || ""));
        if (!files.length) return;
        e.preventDefault();
        e.stopPropagation();
        importFiles(files, tr);
      });

      for (const clip of clips.filter((c) => c.track === tr)) {
        const el = document.createElement("div");
        el.className = "vx-clip" + (clip.id === selectedId ? " is-selected" : "");
        el.dataset.overlayVideoId = String(clip.id);
        if (dur > 0) {
          el.style.left = (clip.start / dur) * 100 + "%";
          el.style.width = Math.max(0.8, (overlayClipLength(clip) / dur) * 100) + "%";
        }
        const name = document.createElement("span");
        name.className = "vx-name";
        name.textContent = clip.name;
        el.title = clip.name;
        el.appendChild(name);
        bindDrag(el, lane, clip);
        lane.appendChild(el);
      }
      lanesWrap.appendChild(lane);
    }
    if (scrollToTrack !== null) {
      const target = lanesWrap.querySelector('[data-video-track="' + scrollToTrack + '"]');
      scrollToTrack = null;
      if (target) requestAnimationFrame(() => target.scrollIntoView({ block: "nearest" }));
    }
    if (btnAdd) btnAdd.disabled = trackCount >= MAX_VIDEO_TRACKS;
    if (btnRemove) btnRemove.disabled = trackCount <= 1;
  }

  function numberField(labelText, value, min, max, step, onInput, onChange, id) {
    const label = document.createElement("label");
    label.className = "editor-control";
    const cap = document.createElement("span");
    cap.className = "ctrl-label";
    cap.textContent = labelText;
    const input = document.createElement("input");
    input.type = "number";
    if (id) input.id = id;
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = Number(value).toFixed(2);
    input.setAttribute("aria-label", labelText);
    input.addEventListener("focus", () => api.beginGesture());
    input.addEventListener("input", () => {
      const n = parseFloat(input.value);
      if (Number.isFinite(n)) onInput(n);
    });
    input.addEventListener("change", () => {
      onChange();
      render();
      api.refresh();
    });
    label.append(cap, input);
    return label;
  }

  function renderInspector() {
    if (!inspector) return;
    const clip = selected();
    inspector.replaceChildren();
    inspector.classList.toggle("hidden", !clip);
    if (!clip) return;
    const title = document.createElement("p");
    title.className = "eyebrow mono";
    title.textContent = t("tracks.videoClipTitle", { track: "V" + clip.track });
    const name = document.createElement("p");
    name.className = "a2-inspector-name";
    name.textContent = clip.name;
    inspector.append(title, name);

    // Track selector (V2..V{trackCount})
    const trackLabel = document.createElement("label");
    trackLabel.className = "editor-control";
    const tCap = document.createElement("span");
    tCap.className = "ctrl-label";
    tCap.textContent = t("tracks.track");
    const sel = document.createElement("select");
    sel.id = "overlay-video-track-select";
    sel.setAttribute("aria-label", t("tracks.track"));
    for (let tr = 2; tr <= trackCount; tr++) {
      const opt = document.createElement("option");
      opt.value = String(tr);
      opt.textContent = "V" + tr;
      if (tr === clip.track) opt.selected = true;
      sel.appendChild(opt);
    }
    sel.addEventListener("change", () => {
      api.pushHistory();
      clip.track = Math.max(2, Math.min(trackCount, parseInt(sel.value, 10) || 2));
      render();
      api.refresh();
    });
    trackLabel.append(tCap, sel);
    inspector.appendChild(trackLabel);

    const dur = clip.duration || clip.trimEnd;
    const commit = () => api.commitGesture();
    const update = () => { renderLanes(); api.refreshPreview(); };
    const fields = [
      [t("audio.start"), clip.start, 0, 36000, 0.1, (n) => { clip.start = Math.max(0, n); }, "ov-vid-start"],
      [t("audio.trimStart"), clip.trimStart, 0, dur, 0.1, (n) => { const c = clampOverlayTrim(dur, n, clip.trimEnd); clip.trimStart = c.trimStart; clip.trimEnd = c.trimEnd; }, "ov-vid-trim-start"],
      [t("audio.trimEnd"), clip.trimEnd, 0, dur, 0.1, (n) => { const c = clampOverlayTrim(dur, clip.trimStart, n); clip.trimStart = c.trimStart; clip.trimEnd = c.trimEnd; }, "ov-vid-trim-end"],
      [t("timeline.scale"), clip.transform.scale, 0.2, 2.5, 0.05, (n) => { clip.transform = clampTransform({ ...clip.transform, scale: n }); }, "ov-vid-scale"],
      [t("timeline.posX"), clip.transform.x, -0.5, 0.5, 0.02, (n) => { clip.transform = clampTransform({ ...clip.transform, x: n }); }, "ov-vid-x"],
      [t("timeline.posY"), clip.transform.y, -0.5, 0.5, 0.02, (n) => { clip.transform = clampTransform({ ...clip.transform, y: n }); }, "ov-vid-y"],
      [t("timeline.cropL"), clip.transform.cropL, 0, 0.45, 0.02, (n) => { clip.transform = clampTransform({ ...clip.transform, cropL: n }); }, "ov-vid-crop-l"],
      [t("timeline.cropR"), clip.transform.cropR, 0, 0.45, 0.02, (n) => { clip.transform = clampTransform({ ...clip.transform, cropR: n }); }, "ov-vid-crop-r"],
      [t("timeline.cropT"), clip.transform.cropT, 0, 0.45, 0.02, (n) => { clip.transform = clampTransform({ ...clip.transform, cropT: n }); }, "ov-vid-crop-t"],
      [t("timeline.cropB"), clip.transform.cropB, 0, 0.45, 0.02, (n) => { clip.transform = clampTransform({ ...clip.transform, cropB: n }); }, "ov-vid-crop-b"],
    ];
    for (const [labelText, val, min, max, step, apply, id] of fields) {
      inspector.appendChild(numberField(labelText, val, min, max, step, (n) => { apply(n); update(); }, commit, id));
    }

    const toV1 = document.createElement("button");
    toV1.type = "button";
    toV1.className = "btn-secondary";
    toV1.id = "btn-overlay-to-v1";
    toV1.textContent = t("tracks.moveToV1");
    toV1.addEventListener("click", () => api.moveOverlayToV1());
    inspector.appendChild(buildChromaControls(clip, "ov-" + clip.id, () => render()));

    inspector.appendChild(toV1);

    const del = document.createElement("button");
    del.type = "button";
    del.className = "btn-secondary";
    del.id = "btn-delete-overlay-video";
    del.textContent = t("tracks.deleteVideoClip");
    del.addEventListener("click", deleteSelected);
    inspector.appendChild(del);
  }

  function render() {
    renderLanes();
    renderInspector();
  }

  btnAdd?.addEventListener("click", addTrack);
  btnRemove?.addEventListener("click", removeTrack);
  fileInput?.addEventListener("change", () => {
    if (fileInput.files?.length) importFiles([...fileInput.files], pendingImportTrack);
    fileInput.value = "";
  });

  return {
    snapshot,
    restore,
    render,
    pauseAll,
    seekTo,
    syncPlayback,
    drawOnContext,
    prepareExportSinks,
    drawExportOverlays,
    deleteSelected,
    importFiles,
    takeSelected,
    addClipFromMedia,
    topTrack: () => Math.max(2, trackCount),
    hasSelection: () => Boolean(selected()),
    clearSelection: () => { selectedId = null; },
    hasClips: () => clips.some((c) => c.track >= 2 && c.track <= trackCount),
    maxDuration: () => overlayTimelineDuration(clips, trackCount),
    firstDimensions: () => {
      const c = clips.find((x) => x.track >= 2 && x.track <= trackCount);
      return c ? { width: c.width || 1280, height: c.height || 720 } : null;
    },
    trackCount: () => trackCount,
    deleteClipById: (id) => {
      const idx = clips.findIndex((c) => c.id === id);
      if (idx < 0) return false;
      clips.splice(idx, 1);
      if (selectedId === id) selectedId = null;
      syncPlayers();
      api.refresh?.();
      return true;
    },
    trimClipById: (id, trimStart, trimEnd) => {
      const clip = clips.find((c) => c.id === id);
      if (!clip) return null;
      const next = clampOverlayTrim(clip.duration, trimStart ?? clip.trimStart, trimEnd ?? clip.trimEnd);
      clip.trimStart = next.trimStart;
      clip.trimEnd = next.trimEnd;
      api.refresh?.();
      return next;
    },
    moveClipById: (id, start, targetTrack) => {
      const clip = clips.find((c) => c.id === id);
      if (!clip) return false;
      if (start != null) clip.start = Math.max(0, Number(start) || 0);
      if (targetTrack != null && targetTrack >= 2 && targetTrack <= MAX_VIDEO_TRACKS) {
        if (targetTrack > trackCount) trackCount = targetTrack;
        clip.track = targetTrack;
      }
      api.refresh?.();
      return true;
    },
    findClip: (track, clipId, clipNumber) => {
      if (clipId != null) return clips.find((c) => c.id === clipId && c.track === track) || null;
      const onTrack = clips.filter((c) => c.track === track).sort((a, b) => a.start - b.start);
      return onTrack[(clipNumber || 1) - 1] || null;
    },
    getSummary: () => ({
      trackCount,
      clips: clips.map((c) => ({
        id: c.id,
        track: c.track,
        name: c.name || ("overlay-" + c.id),
        start: Number(c.start.toFixed(3)),
        duration: Number(overlayClipLength(c).toFixed(3)),
        trimStart: Number(c.trimStart.toFixed(3)),
        trimEnd: Number(c.trimEnd.toFixed(3)),
      })),
    }),
  };
}
