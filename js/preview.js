/** Preview playback, canvas compositing, transitions, and timeline filters. */
import {
  incomingFadeDuration, playbackStartAfterFade, clipSpeed, clampTransform,
  audioFadeGain, videoFadeAlpha, clampTransitionType, clampHue, clampGradeShift, clampOverlaySize,
} from "./logic.js";
import { applyEffectStack, applyLutToCanvas, lumaBlend } from "./customfx.js";
import { chromaKeyActive, applyChromaKeyToCanvas } from "./chroma.js";
import { syncMediaVoiceFilter } from "./voice.js";
import {
  state, t, canvas, ctx, sourceVideo, sourceVideoB, btnPlay, iconPlay, iconPause, seekEl,
  timeCurrentEl, filterBrightnessEl, filterContrastEl, filterSaturateEl, filterHueEl,
  filterTemperatureEl, filterTintEl, filterVignetteEl, showFileError, waitForMediaEvent,
  waitForMetadata, seekMedia, hydrateClip, formatTime, getV1Duration, getTotalDuration, hasAnyVideo,
} from "./state.js";
import {
  globalTimeToClip, sourceTimeToGlobal, currentPlayheadTime, updateTotalDuration,
} from "./timeline.js";

export function refreshPreviewIfPaused() {
  if (!hasAnyVideo() || state.isPlaying) return;
  if (state.clips.length && state.activeClipIndex < 0) return;
  drawCurrentFrame();
}

// True when the playhead is driven by the timeline clock instead of V1's <video>:
// past the end of V1, or on a timeline that only has overlay clips.
export function previewGlobalTime() {
  const seek = currentPlayheadTime();
  if (!state.clips.length || state.tailPlayback || state.activeClipIndex < 0) return seek;
  if (seek > getV1Duration() + 0.001) return seek;
  return sourceTimeToGlobal(state.activeClipIndex, sourceVideo.currentTime);
}

export function stopTailPlayback() {
  state.tailPlayback = false;
}

export function startTailPlayback(from) {
  state.tailPlayback = true;
  state.tailAnchor = { time: from, at: performance.now() };
  sourceVideo.pause();
  sourceVideoB.pause();
  state.rafId = requestAnimationFrame(tailLoop);
}

export function tailLoop() {
  if (!state.isPlaying || !state.tailPlayback) return;
  const time = state.tailAnchor.time + (performance.now() - state.tailAnchor.at) / 1000;
  const total = getTotalDuration();
  if (time >= total - 0.01) {
    finishPlayback();
    return;
  }
  if (!state.isSeeking) {
    seekEl.value = String(time);
    timeCurrentEl.textContent = formatTime(time);
  }
  drawCurrentFrame();
  state.audioTrack?.syncPlayback(time, true);
  state.videoTracks?.syncPlayback(time, true);
  state.rafId = requestAnimationFrame(tailLoop);
}

export async function finishPlayback() {
  state.isPlaying = false;
  stopTailPlayback();
  sourceVideo.pause();
  state.audioTrack?.pauseAll();
  state.videoTracks?.pauseAll();
  iconPlay.classList.remove("hidden");
  iconPause.classList.add("hidden");
  btnPlay.setAttribute("aria-label", t("preview.play"));
  seekEl.value = 0;
  timeCurrentEl.textContent = "0:00";
  try {
    await seekToGlobalTime(0);
    drawCurrentFrame();
    state.audioTrack?.syncPlayback(0, false);
  } catch (err) {
    console.error(err);
    showFileError("import.mediaError");
  }
}

export async function resumePlayback() {
  state.isPlaying = true;
  iconPlay.classList.add("hidden");
  iconPause.classList.remove("hidden");
  btnPlay.setAttribute("aria-label", t("preview.pause"));
  const from = currentPlayheadTime();
  if (!state.clips.length || from >= getV1Duration() - 0.001) {
    startTailPlayback(from);
    return;
  }
  stopTailPlayback();
  applyActiveClipVolume();
  await sourceVideo.play();
  playLoop();
}

export function getCanvasFilter() {
  return `brightness(${filterBrightnessEl.value}%) contrast(${filterContrastEl.value}%) `
    + `saturate(${filterSaturateEl.value}%) hue-rotate(${clampHue(filterHueEl.value)}deg)`;
}

export function applyGradeAndVignette(targetCtx, w, h) {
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

export function drawWipeLayer(targetCtx, layer, w, h, progress) {
  targetCtx.save();
  targetCtx.beginPath();
  targetCtx.rect(0, 0, w * Math.max(0, Math.min(1, progress)), h);
  targetCtx.clip();
  targetCtx.drawImage(layer, 0, 0);
  targetCtx.restore();
}

export function drawWipe(targetCtx, source, sw, sh, w, h, progress, clip) {
  targetCtx.save();
  targetCtx.beginPath();
  targetCtx.rect(0, 0, w * Math.max(0, Math.min(1, progress)), h);
  targetCtx.clip();
  drawSourceTransformed(targetCtx, source, sw, sh, w, h, 1, clip?.transform);
  targetCtx.restore();
}

// ============================================================
// OVERLAY DRAWING
// ============================================================
export function drawOverlaysAt(globalTime) {
  drawOverlaysOnContext(ctx, canvas.width, canvas.height, globalTime);
}

// ============================================================
// PREVIEW PLAYBACK
// ============================================================
export function applyActiveClipVolume() {
  const clip = state.clips[state.activeClipIndex];
  if (!clip) return;
  const fade = audioFadeGain(clip, sourceVideo.currentTime || clip.trimStart);
  sourceVideo.volume = (clip.muted ? 0 : clip.volume * fade) * (state.audioTrack ? state.audioTrack.a1Gain() : 1);
  sourceVideo.playbackRate = clipSpeed(clip);
  const v = state.audioTrack?.trackVoice("a1");
  if (v) syncMediaVoiceFilter(sourceVideo, v.enabled, v.strength);
}

export function resetPlayhead() {
  state.isPlaying = false;
  stopTailPlayback();
  state.audioTrack?.pauseAll();
  state.videoTracks?.pauseAll();
  state.activeClipIndex = -1;
  iconPlay.classList.remove("hidden");
  iconPause.classList.add("hidden");
  btnPlay.setAttribute("aria-label", t("preview.play"));
  cancelAnimationFrame(state.rafId);
  seekEl.value = 0;
  timeCurrentEl.textContent = "0:00";
  updateTotalDuration();
  seekToGlobalTime(0).then(() => drawCurrentFrame()).catch((err) => {
    console.error(err);
    if (sourceVideo.readyState >= 2) drawCurrentFrame();
    else showFileError("import.mediaError");
  });
}

export async function loadClipInto(media, clip) {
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

export async function seekToGlobalTime(time) {
  const { index, localTime } = globalTimeToClip(time);
  if (index !== -1) {
    if (index !== state.activeClipIndex) {
      state.activeClipIndex = index;
      await loadClipInto(sourceVideo, state.clips[index]);
      applyActiveClipVolume();
      state.transitionPrepared = false;
      state.preloadedForClip = -1;
      sourceVideoB.pause();
    }
    await seekMedia(sourceVideo, localTime);
  }
  await state.videoTracks?.seekTo(time);
  state.audioTrack?.syncPlayback(time, state.isPlaying);
}

export function drawSourceTransformed(targetCtx, source, sw, sh, w, h, alpha, transform) {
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
export function layerCanvas(name, w, h) {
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
export function renderClipLayer(name, source, sw, sh, w, h, clip, time) {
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
  if (chromaKeyActive(clip)) applyChromaKeyToCanvas(layer, clip.chromaKey, "black");
  return layer;
}

export function clipHasEffects(clip) {
  return Boolean(clip?.effects?.length) || chromaKeyActive(clip);
}

export function drawVideoLetterboxed(video, w, h, alpha, clip) {
  if (video.readyState < 2 || alpha <= 0) return;
  const vw = video.videoWidth || w, vh = video.videoHeight || h;
  if (!clipHasEffects(clip)) {
    drawSourceTransformed(ctx, video, vw, vh, w, h, alpha, clip?.transform);
    return;
  }
  const time = sourceTimeToGlobal(state.clips.indexOf(clip), video.currentTime);
  const layer = renderClipLayer("preview-" + (clip?.id ?? "x"), video, vw, vh, w, h, clip, time);
  ctx.globalAlpha = alpha;
  ctx.drawImage(layer, 0, 0);
  ctx.globalAlpha = 1;
}

export function activeLut() {
  return state.customLuts.find((item) => item.id === state.activeLutId) || null;
}

export function finishFrame(targetCtx, w, h) {
  applyGradeAndVignette(targetCtx, w, h);
  state.colorGradeUi?.applyToCanvas(targetCtx.canvas);
  const lut = activeLut();
  if (lut) applyLutToCanvas(targetCtx.canvas, lut.lut, state.lutIntensity);
}

/** Composite a custom luma transition between two rendered layers onto targetCtx. */
export function drawLumaTransition(targetCtx, fromLayer, toLayer, mask, progress) {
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

export function transitionMask(type) {
  if (!type.startsWith("luma:")) return null;
  const id = type.slice(5);
  return state.customTransitions.find((item) => item.id === id) || null;
}

export function preloadNextClipForTransition() {
  const clip = state.clips[state.activeClipIndex];
  if (!clip || !clip.transitionOut || state.activeClipIndex >= state.clips.length - 1) return;
  if (state.preloadedForClip === state.activeClipIndex) return;
  state.preloadedForClip = state.activeClipIndex;
  const next = state.clips[state.activeClipIndex + 1];
  hydrateClip(next);
  sourceVideoB.src = next.objectUrl;
  sourceVideoB.dataset.mediaId = String(next.mediaId);
  sourceVideoB.playbackRate = clipSpeed(next);
  sourceVideoB.load();
}

export async function activateTransition() {
  state.transitionPrepared = true;
  const nextClip = state.clips[state.activeClipIndex + 1];
  if (!nextClip) return;
  try {
    if (sourceVideoB.readyState < 1) await waitForMetadata(sourceVideoB);
    await seekMedia(sourceVideoB, nextClip.trimStart);
    if (state.isPlaying) sourceVideoB.play().catch(() => {});
    else drawCurrentFrame(); // paused: redraw once the incoming clip is ready
  } catch (err) {
    console.error(err);
  }
}

export function drawCurrentFrame() {
  const w = canvas.width, h = canvas.height;
  ctx.save();
  ctx.filter = getCanvasFilter();
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, w, h);

  const clip = state.clips[state.activeClipIndex];
  const transDur = clip ? (clip.transitionOut || 0) : 0;
  const hasNext = state.activeClipIndex >= 0 && state.activeClipIndex < state.clips.length - 1;
  const timeLeft = clip ? (clip.trimEnd - sourceVideo.currentTime) / clipSpeed(clip) : Infinity;
  const inTransition = hasNext && transDur > 0 && timeLeft <= transDur && timeLeft > -0.2;
  if (hasNext && transDur > 0 && timeLeft <= transDur + 0.6) preloadNextClipForTransition();

  if (inTransition) {
    if (!state.transitionPrepared) activateTransition();
    const p = Math.max(0, Math.min(1, 1 - timeLeft / transDur));
    const nextClip = state.clips[state.activeClipIndex + 1];
    const type = clampTransitionType(clip.transitionType);
    const outAlpha = videoFadeAlpha(clip, sourceVideo.currentTime);
    const inAlpha = videoFadeAlpha(nextClip, sourceVideoB.currentTime || nextClip.trimStart);
    const mask = transitionMask(type);
    if (type.startsWith("luma:")) {
      const timeA = sourceTimeToGlobal(state.activeClipIndex, sourceVideo.currentTime);
      const fromLayer = renderClipLayer(
        "tr-a",
        sourceVideo.readyState >= 2 ? sourceVideo : null,
        sourceVideo.videoWidth || w,
        sourceVideo.videoHeight || h,
        w, h, clip, timeA,
      );
      const toLayer = sourceVideoB.readyState >= 2
        ? renderClipLayer("tr-b", sourceVideoB, sourceVideoB.videoWidth || w, sourceVideoB.videoHeight || h, w, h, nextClip, timeA)
        : null;
      drawLumaTransition(ctx, fromLayer, toLayer, mask, p);
    } else if (type === "wipe") {
      drawVideoLetterboxed(sourceVideo, w, h, outAlpha, clip);
      if (sourceVideoB.readyState >= 2) {
        if (clipHasEffects(nextClip)) {
          const timeB = sourceTimeToGlobal(state.activeClipIndex + 1, sourceVideoB.currentTime || nextClip.trimStart);
          drawWipeLayer(
            ctx,
            renderClipLayer(
              "wipe-b", sourceVideoB, sourceVideoB.videoWidth || w, sourceVideoB.videoHeight || h,
              w, h, nextClip, timeB,
            ),
            w, h, p,
          );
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
    if (state.transitionPrepared) { sourceVideoB.pause(); state.transitionPrepared = false; }
    const v1Dur = getV1Duration();
    const curGlobal = previewGlobalTime();
    if (clip && sourceVideo.readyState >= 2 && curGlobal < v1Dur - 0.001) {
      drawVideoLetterboxed(sourceVideo, w, h, videoFadeAlpha(clip, sourceVideo.currentTime), clip);
    }
  }

  const globalTime = previewGlobalTime();
  state.videoTracks?.drawOnContext(ctx, w, h, globalTime);
  ctx.restore();
  finishFrame(ctx, w, h);
  applyActiveClipVolume();
  drawOverlaysAt(globalTime);
}

export function playLoop() {
  if (!state.isPlaying) return;
  if (state.tailPlayback) return;
  const clip = state.clips[state.activeClipIndex];
  if (clip && sourceVideo.currentTime >= clip.trimEnd - 0.03) {
    advanceToNextClip();
    return;
  }
  const globalTime = sourceTimeToGlobal(state.activeClipIndex, sourceVideo.currentTime);
  if (!state.isSeeking) {
    seekEl.value = globalTime;
    timeCurrentEl.textContent = formatTime(globalTime);
  }
  drawCurrentFrame();
  state.audioTrack.syncPlayback(globalTime, true);
  state.videoTracks?.syncPlayback(globalTime, true);
  state.rafId = requestAnimationFrame(playLoop);
}

export async function advanceToNextClip() {
  sourceVideo.pause();
  if (state.activeClipIndex >= state.clips.length - 1) {
    if (state.isPlaying && getTotalDuration() > getV1Duration() + 0.02) {
      seekEl.value = String(getV1Duration());
      startTailPlayback(getV1Duration());
      return;
    }
    await finishPlayback();
    return;
  }
  state.activeClipIndex++;
  const clip = state.clips[state.activeClipIndex];
  const startAt = playbackStartAfterFade(clip, incomingFadeDuration(state.clips, state.activeClipIndex));
  try {
    await loadClipInto(sourceVideo, clip);
    applyActiveClipVolume();
    state.transitionPrepared = false;
    state.preloadedForClip = -1;
    sourceVideoB.pause();
    await seekMedia(sourceVideo, startAt);
    if (state.isPlaying) {
      applyActiveClipVolume();
      await sourceVideo.play();
      if (state.isPlaying) {
        state.rafId = requestAnimationFrame(playLoop);
      } else {
        sourceVideo.pause();
        state.audioTrack.pauseAll();
        state.videoTracks?.pauseAll();
      }
    } else {
      state.audioTrack.pauseAll();
      state.videoTracks?.pauseAll();
    }
  } catch (err) {
    console.error(err);
    state.isPlaying = false;
    state.audioTrack.pauseAll();
    state.videoTracks?.pauseAll();
    iconPlay.classList.remove("hidden");
    iconPause.classList.add("hidden");
    btnPlay.setAttribute("aria-label", t("preview.play"));
    showFileError("import.mediaError");
  }
}

export function bindPreview() {
  btnPlay.addEventListener("click", async () => {
    if (!hasAnyVideo()) return;
    if (state.isPlaying) {
      state.isPlaying = false;
      stopTailPlayback();
      sourceVideo.pause();
      sourceVideoB.pause();
      state.audioTrack.pauseAll();
      state.videoTracks?.pauseAll();
      iconPlay.classList.remove("hidden");
      iconPause.classList.add("hidden");
      btnPlay.setAttribute("aria-label", t("preview.play"));
      cancelAnimationFrame(state.rafId);
      return;
    }
    try {
      if (currentPlayheadTime() >= getTotalDuration() - 0.02) {
        seekEl.value = 0;
        await seekToGlobalTime(0);
      } else if (state.clips.length && state.activeClipIndex === -1) {
        await seekToGlobalTime(currentPlayheadTime());
      }
      await resumePlayback();
    } catch (err) {
      console.error(err);
      state.isPlaying = false;
      stopTailPlayback();
      state.audioTrack.pauseAll();
      state.videoTracks?.pauseAll();
      iconPlay.classList.remove("hidden");
      iconPause.classList.add("hidden");
      btnPlay.setAttribute("aria-label", t("preview.play"));
      showFileError("import.mediaError");
    }
  });

  seekEl.addEventListener("input", () => {
    state.isSeeking = true;
    timeCurrentEl.textContent = formatTime(parseFloat(seekEl.value));
  });
  seekEl.addEventListener("change", async () => {
    const wasPlaying = state.isPlaying;
    if (wasPlaying) {
      sourceVideo.pause();
      state.isPlaying = false;
      stopTailPlayback();
      cancelAnimationFrame(state.rafId);
    }
    try {
      await seekToGlobalTime(parseFloat(seekEl.value));
      drawCurrentFrame();
    } catch (err) {
      console.error(err);
      showFileError("import.mediaError");
    }
    state.isSeeking = false;
    state.audioTrack.syncPlayback(parseFloat(seekEl.value) || 0, false);
    if (wasPlaying) {
      try {
        await resumePlayback();
      } catch (err) {
        console.error(err);
        state.isPlaying = false;
        state.videoTracks?.pauseAll();
        state.audioTrack?.pauseAll();
      }
    } else {
      state.videoTracks?.syncPlayback(parseFloat(seekEl.value) || 0, false);
      iconPlay.classList.remove("hidden");
      iconPause.classList.add("hidden");
      btnPlay.setAttribute("aria-label", t("preview.play"));
    }
  });
}

export async function seekPlayheadTo(time) {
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

export function drawOverlaysOnContext(targetCtx, w, h, globalTime) {
  const active = state.overlays.filter((o) => globalTime >= o.start && globalTime < o.end && o.text.trim());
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
