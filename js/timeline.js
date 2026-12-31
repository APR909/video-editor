/** V1 timeline rendering, inspector fields, clip edits, and playhead math. */
import {
  clampTrim, clampAllTransitions, maxTransitionDuration, clipLength, clipSpeed,
  clampSpeed, defaultTransform, clampTransform, splitClipAtSourceTime, clampTransitionType,
} from "./logic.js";
import {
  state, t, clipListEl, audioLaneEl, clipControlsEl, clipInspectorEl, totalDurationEl,
  inspectorEmptyEl, previewPanel, fxPanel, clipEffectsBlock, exportStatusEl, exportProgressWrap,
  seekEl, timeDurationEl, timeCurrentEl, sourceVideo, btnUndo, btnRedo, btnSplit, btnDeleteClip,
  btnDuplicate, svgIcon, formatTime, trackHistoryGesture, commitHistoryGesture, beginHistoryGesture,
  pushHistory, getTotalDuration, hasAnyVideo, hydrateClip, mediaOf,
  copyEffects, undo, redo, updateHistoryButtons, drawClipWaveform,
} from "./state.js";
import {
  refreshPreviewIfPaused, applyActiveClipVolume, resetPlayhead, seekToGlobalTime, drawCurrentFrame,
} from "./preview.js";
import { updateExportButtons } from "./export.js";
import { renderClipEffects, renderLibrary } from "./library.js";
import { copyChromaKey } from "./chroma.js";
import { buildChromaControls } from "./chroma-ui.js";

export function afterTimelineMutation({ reset = true } = {}) {
  state.clips.forEach(hydrateClip);
  clampAllTransitions(state.clips);
  if (state.selectedClipId && !state.clips.some((clip) => clip.id === state.selectedClipId)) {
    state.selectedClipId = state.clips[0]?.id ?? null;
  }
  if (!state.selectedClipId && state.clips.length) state.selectedClipId = state.clips[0].id;
  renderTimeline();
  renderInspector();
  updateHistoryButtons();
  updateExportButtons();
  state.audioTrack?.render();
  state.videoTracks?.render();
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

export function renderTimeline() {
  clipListEl.replaceChildren();
  audioLaneEl?.replaceChildren();
  clipControlsEl.replaceChildren();
  state.clips.forEach((clip, i) => {
    const row = document.createElement("div");
    row.className = "clip-row" + (state.v1SelectionActive && clip.id === state.selectedClipId ? " is-selected" : "");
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
      if (!Number.isInteger(from) || from === i || from < 0 || from >= state.clips.length) return;
      pushHistory();
      const [moved] = state.clips.splice(from, 1);
      state.clips.splice(i, 0, moved);
      state.selectedClipId = moved.id;
      state.v1SelectionActive = true;
      afterTimelineMutation();
    });
    row.addEventListener("click", (e) => {
      if (e.target.closest("button, input, select")) return;
      state.selectedClipId = clip.id;
      state.v1SelectionActive = true;
      state.audioTrack?.clearSelection();
      state.audioTrack?.render();
      state.videoTracks?.clearSelection();
      state.videoTracks?.render();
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

    if (i < state.clips.length - 1) {
      const trans = document.createElement("div");
      trans.className = "clip-transition";
      trans.appendChild(svgIcon(["M4 12h4l3-7 4 14 3-7h2"]));
      const transEl = document.createElement("input");
      transEl.type = "range";
      transEl.className = "clip-trans";
      transEl.min = "0";
      transEl.max = maxTransitionDuration(clip, state.clips[i + 1]).toFixed(2);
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
      state.customTransitions.forEach((item) => typeOptions.push(["luma:" + item.id, item.name]));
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
      if (clip.id === state.selectedClipId) clipControlsEl.appendChild(trans);
      typeEl.addEventListener("change", () => {
        pushHistory();
        clip.transitionType = clampTransitionType(typeEl.value);
        refreshPreviewIfPaused();
      });

      transEl.addEventListener("change", () => commitHistoryGesture());
      transEl.addEventListener("input", (e) => {
        clip.transitionOut = parseFloat(e.target.value) || 0;
        clampAllTransitions(state.clips);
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
    down.disabled = i === state.clips.length - 1;
    down.appendChild(svgIcon(["M12 5v14M5 12l7 7 7-7"], 15));
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "btn-remove danger";
    remove.title = t("timeline.remove");
    remove.setAttribute("aria-label", remove.title);
    remove.appendChild(svgIcon(["M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0-1 14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2L4 6"], 15));
    actions.append(up, down, remove);
    if (clip.id === state.selectedClipId) clipControlsEl.append(trim, audio, actions);

    row.dataset.length = String(clipLength(clip));
    row.append(thumb, info);

    const waveClip = document.createElement("div");
    waveClip.className = "audio-clip" + (state.v1SelectionActive && clip.id === state.selectedClipId ? " is-selected" : "");
    waveClip.dataset.length = String(clipLength(clip));
    waveClip.appendChild(wave);
    waveClip.addEventListener("click", () => {
      state.selectedClipId = clip.id;
      state.v1SelectionActive = true;
      state.audioTrack?.clearSelection();
      state.audioTrack?.render();
      state.videoTracks?.clearSelection();
      state.videoTracks?.render();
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
      [state.clips[i - 1], state.clips[i]] = [state.clips[i], state.clips[i - 1]];
      afterTimelineMutation();
    });
    down.addEventListener("click", () => {
      if (i === state.clips.length - 1) return;
      pushHistory();
      [state.clips[i + 1], state.clips[i]] = [state.clips[i], state.clips[i + 1]];
      afterTimelineMutation();
    });
    remove.addEventListener("click", () => {
      pushHistory();
      state.clips.splice(i, 1);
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

export function updateMultitrackClass() {
  const extra = (state.videoTracks?.trackCount() || 1) > 1 || (state.audioTrack?.trackCount?.() || 2) > 2;
  document.body.classList.toggle("multitrack", extra);
}

export function updateTotalDuration() {
  const total = getTotalDuration();
  totalDurationEl.textContent = formatTime(total);
  seekEl.max = total;
  updateMultitrackClass();
  timeDurationEl.textContent = formatTime(total);
}

export function renderInspector() {
  if (!clipInspectorEl) return;
  const clip = state.v1SelectionActive ? state.clips.find((item) => item.id === state.selectedClipId) : null;
  clipInspectorEl.replaceChildren();
  inspectorEmptyEl?.classList.toggle(
    "hidden",
    Boolean(clip) || Boolean(state.videoTracks?.hasSelection()) || Boolean(state.audioTrack?.hasSelection()),
  );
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
  const defaults = {
    speed: 1, fadeIn: 0, fadeOut: 0, videoFadeIn: 0, videoFadeOut: 0,
    scale: 1, x: 0, y: 0, cropL: 0, cropR: 0, cropT: 0, cropB: 0,
  };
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
        state.clips.forEach((item, index) => {
          if (rowEls[index]) rowEls[index].dataset.length = String(clipLength(item));
          if (waveEls[index]) waveEls[index].dataset.length = String(clipLength(item));
        });
        document.dispatchEvent(new Event("timeline-layout"));
      }
      applyActiveClipVolume();
      if (state.isPlaying && key === "speed") sourceVideo.playbackRate = clipSpeed(state.clips[state.activeClipIndex] || clip);
      refreshPreviewIfPaused();
    });
    wrap.append(caption, input);
    clipInspectorEl.appendChild(wrap);
  });
  if (state.videoTracks && state.videoTracks.trackCount() > 1) {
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
    for (let tr = 2; tr <= state.videoTracks.trackCount(); tr++) {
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
  clipInspectorEl.appendChild(buildChromaControls(clip, "v1-" + clip.id, () => { renderInspector(); renderTimeline(); }));
}

export function currentPlayheadTime() {
  const value = parseFloat(seekEl.value);
  return Number.isFinite(value) ? value : 0;
}

export function splitAtPlayhead() {
  if (!state.clips.length) return;
  if (!state.v1SelectionActive || state.videoTracks?.hasSelection() || state.audioTrack?.hasSelection()) return;
  const time = currentPlayheadTime();
  const { index, localTime } = globalTimeToClip(time);
  const clip = state.clips[index];
  const split = splitClipAtSourceTime(clip, localTime, state.nextClipId);
  if (!split) return;
  pushHistory();
  state.nextClipId++;
  const left = hydrateClip(split.left);
  const right = hydrateClip(split.right);
  left.effects = copyEffects(clip.effects);
  right.effects = copyEffects(clip.effects);
  state.clips.splice(index, 1, left, right);
  state.selectedClipId = right.id;
  afterTimelineMutation({ reset: false });
  seekToGlobalTime(time).then(() => drawCurrentFrame()).catch((err) => console.error(err));
}

export function rippleDeleteSelected() {
  if (state.videoTracks?.deleteSelected()) return;
  if (state.audioTrack.deleteSelected()) return;
  if (!state.v1SelectionActive) return;
  const clip = state.clips.find((item) => item.id === state.selectedClipId);
  if (!clip) return;
  pushHistory();
  const index = state.clips.indexOf(clip);
  state.clips.splice(index, 1);
  state.selectedClipId = state.clips[Math.min(index, state.clips.length - 1)]?.id ?? null;
  afterTimelineMutation();
}

export function moveV1ClipToOverlay(clipId, track) {
  const index = state.clips.findIndex((c) => c.id === clipId);
  if (index < 0 || !state.videoTracks) return;
  const clip = state.clips[index];
  hydrateClip(clip);
  const media = mediaOf(clip);
  if (!media) return;
  pushHistory();
  const start = clipGlobalStart(index);
  state.clips.splice(index, 1);
  state.videoTracks.addClipFromMedia({
    mediaId: media.id, name: media.file.name, file: media.file, objectUrl: media.objectUrl,
    duration: media.duration, width: media.width, height: media.height, input: media.input, videoTrack: media.videoTrack,
  }, track, start, clip.trimStart, clip.trimEnd, clip.chromaKey);
  state.selectedClipId = state.clips[Math.min(index, state.clips.length - 1)]?.id ?? null;
  state.v1SelectionActive = false;
  state.activeClipIndex = -1;
  afterTimelineMutation({ reset: false });
  seekToGlobalTime(currentPlayheadTime()).then(() => drawCurrentFrame()).catch((err) => console.error(err));
}

export function moveOverlayToV1() {
  if (!state.videoTracks?.hasSelection()) return;
  pushHistory();
  const ov = state.videoTracks.takeSelected();
  let media = state.mediaLibrary.find((item) => item.id === ov.mediaId);
  if (!media) {
    media = {
      id: ov.mediaId, file: ov.file, input: ov.input, videoTrack: ov.videoTrack,
      duration: ov.duration, width: ov.width, height: ov.height, thumbUrl: "", objectUrl: ov.objectUrl,
    };
    state.mediaLibrary.push(media);
  }
  const clip = hydrateClip({
    id: state.nextClipId++, mediaId: media.id, trimStart: ov.trimStart, trimEnd: ov.trimEnd, speed: 1,
    volume: 1, muted: false, transitionOut: 0, fadeIn: 0, fadeOut: 0, transform: defaultTransform(),
    chromaKey: copyChromaKey(ov.chromaKey),
  });
  state.clips.push(clip);
  state.selectedClipId = clip.id;
  state.v1SelectionActive = true;
  state.activeClipIndex = -1;
  renderLibrary();
  afterTimelineMutation({ reset: false });
  seekToGlobalTime(currentPlayheadTime()).then(() => drawCurrentFrame()).catch((err) => console.error(err));
}

export function duplicateSelected() {
  if (!state.v1SelectionActive || state.videoTracks?.hasSelection() || state.audioTrack?.hasSelection()) return;
  const index = state.clips.findIndex((item) => item.id === state.selectedClipId);
  if (index < 0) return;
  const clip = state.clips[index];
  pushHistory();
  const copy = hydrateClip({
    ...clip,
    id: state.nextClipId++,
    transform: clampTransform({ ...clip.transform }),
    effects: copyEffects(clip.effects),
    chromaKey: copyChromaKey(clip.chromaKey),
  });
  state.clips.splice(index + 1, 0, copy);
  state.selectedClipId = copy.id;
  afterTimelineMutation();
}

export function isTypingTarget(el) {
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

export async function nudgePlayhead(delta) {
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
// TIMELINE MATH — convert a global playhead time into
// (clip index, local time within that clip's source file)
// ============================================================
export function globalTimeToClip(t) {
  // Walk forward so a time inside a transition overlap maps to the outgoing clip,
  // which is the one that draws the transition.
  for (let i = 0; i < state.clips.length; i++) {
    const start = clipGlobalStart(i);
    if (t < start + clipLength(state.clips[i]) - 1e-6 || i === state.clips.length - 1) {
      const len = clipLength(state.clips[i]);
      const local = state.clips[i].trimStart + Math.max(0, Math.min(len, t - start)) * clipSpeed(state.clips[i]);
      return { index: i, localTime: local, clipGlobalStart: start };
    }
  }
  return { index: -1, localTime: 0, clipGlobalStart: 0 };
}

export function clipGlobalStart(index) {
  let acc = 0;
  for (let i = 0; i < index; i++) {
    acc += clipLength(state.clips[i]);
    acc -= (state.clips[i].transitionOut || 0);
  }
  return acc;
}

export function sourceTimeToGlobal(index, sourceTime) {
  const clip = state.clips[index];
  if (!clip) return 0;
  return clipGlobalStart(index) + Math.max(0, (sourceTime - clip.trimStart) / clipSpeed(clip));
}

export function bindTimelineButtons() {
  btnUndo?.addEventListener("click", undo);
  btnRedo?.addEventListener("click", redo);
  btnSplit?.addEventListener("click", splitAtPlayhead);
  btnDeleteClip?.addEventListener("click", rippleDeleteSelected);
  btnDuplicate?.addEventListener("click", duplicateSelected);

  window.addEventListener("beforeunload", (e) => {
    if (!state.clips.length) return;
    e.preventDefault();
    e.returnValue = "";
  });
}
