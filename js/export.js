/** Timeline export to MP4/WebM (Mediabunny) or AVI (MJPEG + PCM). */
import {
  Output, BufferTarget, Mp4OutputFormat, WebMOutputFormat,
  CanvasSource, AudioBufferSource, VideoSampleSink, AudioSampleSink, CanvasSink,
  Quality, getFirstEncodableVideoCodec, getFirstEncodableAudioCodec,
} from "./vendor/mediabunny.min.mjs";
import {
  isAbortError, clipSpeed, audioFadeGain, videoFadeAlpha, clampTransitionType,
} from "./logic.js";
import { mixAudioClips } from "./audiotrack.js";
import { processVoiceIsolation } from "./voice.js";
import { buildAvi, estimateFps, resampleFrames } from "./avi.js";
import {
  state, t, btnExport, btnExportAvi, topbarExportButtons, btnCancelExport, exportStatusEl,
  exportProgressWrap, exportProgressBar, throwIfAborted, hydrateClip, getV1Duration,
  getTotalDuration, hasAnyVideo,
} from "./state.js";
import {
  getCanvasFilter, finishFrame, clipHasEffects, renderClipLayer, drawSourceTransformed,
  drawWipe, drawWipeLayer, drawLumaTransition, transitionMask, drawOverlaysOnContext,
} from "./preview.js";

export function setExportProgress(frac) {
  exportProgressWrap.classList.remove("hidden");
  exportProgressBar.style.width = `${Math.round(frac * 100)}%`;
}

export function setExportStatus(key, className) {
  state.exportStatusKey = key;
  exportStatusEl.className = className ? `mono export-status ${className}` : "mono export-status";
  exportStatusEl.textContent = key ? t(key) : "";
}

export function updateExportButtons() {
  const disabled = !hasAnyVideo() || Boolean(state.exportAbort);
  btnExport.disabled = disabled;
  if (btnExportAvi) btnExportAvi.disabled = disabled;
  topbarExportButtons.forEach((btn) => { btn.disabled = disabled; });
}

export function setExportUiRunning(running) {
  updateExportButtons();
  btnCancelExport.classList.toggle("hidden", !running);
}

export function canvasToJpeg(canvas, quality = 0.85) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(async (blob) => {
      if (!blob) return reject(new Error("jpeg"));
      resolve(new Uint8Array(await blob.arrayBuffer()));
    }, "image/jpeg", quality);
  });
}

/** Convert collected audio buffers to interleaved 16-bit PCM at a fixed rate/channel count. */
export async function audioBuffersToPcm(buffers, sampleRate, channels, duration) {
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

export async function silentAudioBuffer(seconds, sampleRate, numberOfChannels) {
  const ctx2 = new OfflineAudioContext(numberOfChannels, Math.ceil(seconds * sampleRate), sampleRate);
  return ctx2.createBuffer(numberOfChannels, Math.ceil(seconds * sampleRate), sampleRate);
}

export async function cancelActiveOutput() {
  const output = state.outputRef;
  state.outputRef = null;
  if (!output) return;
  try { await output.cancel(); } catch (err) { console.error(err); }
}

export function bindExport() {
  btnCancelExport.addEventListener("click", () => {
    state.exportAbort?.abort();
  });

  btnExport.addEventListener("click", () => startExport("mp4"));
  btnExportAvi?.addEventListener("click", () => startExport("avi"));
  topbarExportButtons.forEach((btn) => btn.addEventListener("click", () => startExport(btn.dataset.export)));
}

export async function startExport(requestedFormat) {
  if (!hasAnyVideo() || state.exportAbort) return;
  const wantAvi = requestedFormat === "avi";
  state.exportAbort = new AbortController();
  const { signal } = state.exportAbort;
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

    const firstDim = state.clips[0] || state.videoTracks?.firstDimensions() || { width: 1280, height: 720 };
    const evenDim = (n) => Math.max(2, Math.floor((Number(n) || 0) / 2) * 2);
    const outWidth = evenDim(firstDim.width);
    const outHeight = evenDim(firstDim.height);
    const exportCanvas = document.createElement("canvas");
    exportCanvas.width = outWidth;
    exportCanvas.height = outHeight;
    const exportCtx = exportCanvas.getContext("2d");

    const output = wantAvi ? null : new Output({ format: outputFormat, target: new BufferTarget() });
    state.outputRef = output;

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
      for (const clip of state.clips) {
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
    const overlaySinks = state.videoTracks ? await state.videoTracks.prepareExportSinks(outWidth) : new Map();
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

    for (let ci = 0; ci < state.clips.length; ci++) {
      throwIfAborted(signal);
      const clip = state.clips[ci];
      hydrateClip(clip);
      const speed = clipSpeed(clip);
      const transIn = ci > 0 ? (state.clips[ci - 1].transitionOut || 0) : 0;
      const transOut = ci < state.clips.length - 1 ? (clip.transitionOut || 0) : 0;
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
            if (state.videoTracks) await state.videoTracks.drawExportOverlays(exportCtx, outWidth, outHeight, globalTime, overlaySinks);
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

      if (transOut > 0 && ci < state.clips.length - 1) {
        const nextClip = state.clips[ci + 1];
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
            const fromLayer = renderClipLayer(
              "exp-tr-a", thisCanvas, thisCanvas?.width || outWidth, thisCanvas?.height || outHeight,
              outWidth, outHeight, clip, blendTime,
            );
            const toLayer = nextCanvas
              ? renderClipLayer(
                "exp-tr-b", nextCanvas, nextCanvas.width, nextCanvas.height,
                outWidth, outHeight, nextClip, blendTime,
              )
              : null;
            drawLumaTransition(exportCtx, fromLayer, toLayer, transitionMask(type), frac);
          } else if (type === "wipe") {
            drawCanvasLetterboxed(thisCanvas, outWidth, outHeight, 1, clip, blendTime);
            if (nextCanvas) {
              if (clipHasEffects(nextClip)) {
                drawWipeLayer(
                  exportCtx,
                  renderClipLayer(
                    "exp-tr-b", nextCanvas, nextCanvas.width, nextCanvas.height,
                    outWidth, outHeight, nextClip, blendTime,
                  ),
                  outWidth, outHeight, frac,
                );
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
          if (state.videoTracks) await state.videoTracks.drawExportOverlays(exportCtx, outWidth, outHeight, globalTime, overlaySinks);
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
        const clipAudioTrack = await clip.input.getPrimaryAudioTrack();
        const audioDecodable = clipAudioTrack && (await clipAudioTrack.canDecode());
        const audioStart = clip.trimStart + transIn * speed;
        const audioLen = Math.max(0, (clip.trimEnd - audioStart) / speed);
        if (audioDecodable && audioLen > 0) {
          const sink = new AudioSampleSink(clipAudioTrack);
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

    if (state.videoTracks && totalDuration > v1Duration + 0.02) {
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
        await state.videoTracks.drawExportOverlays(exportCtx, outWidth, outHeight, outTimestamp, overlaySinks);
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
      const avi = buildAvi({
        width: outWidth, height: outHeight, fps, frames, audio: pcm,
        sampleRate: targetSampleRate, channels: targetChannels,
      });
      blob = new Blob([avi], { type: "video/x-msvideo" });
      extension = "avi";
    } else {
      await output.finalize();
      state.outputRef = null;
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
    state.exportAbort = null;
    setExportUiRunning(false);
  }
}

/** Mix A1 pieces (already placed one after another) with the A2 clips into one buffer cut at the video end. */
export async function mixExportAudio(pieces, totalDuration, sampleRate, channels) {
  const total = Math.max(1, Math.round(totalDuration * sampleRate));
  const a1Buf = Array.from({ length: channels }, () => new Float32Array(total));
  const a1 = state.audioTrack.a1Gain();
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
  const a1Voice = state.audioTrack.trackVoice("a1");
  if (a1Voice.enabled && a1Voice.strength > 0) processVoiceIsolation(a1Buf, sampleRate, a1Voice.strength);

  const extraTracks = state.audioTrack.exportTracks ? state.audioTrack.exportTracks() : [];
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
