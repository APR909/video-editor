// Pure deterministic silence detection and clip-splitting helpers. No DOM, unit-tested in Node.
import { clampTrim, clipSpeed, clampTransform } from "./logic.js";

export const DEFAULT_SILENCE_THRESHOLD_DB = -35;
export const DEFAULT_SILENCE_MIN_DURATION = 0.4;
export const DEFAULT_SILENCE_PADDING = 0.06;
export const DEFAULT_SILENCE_WINDOW_MS = 20;
const MIN_KEPT_SEGMENT = 0.1;

export function dbToLinear(db) {
  const n = Number(db);
  if (!Number.isFinite(n)) return Math.pow(10, DEFAULT_SILENCE_THRESHOLD_DB / 20);
  const clamped = Math.max(-80, Math.min(-5, n));
  return Math.pow(10, clamped / 20);
}

/**
 * Detect silent spans and non-silent kept segments in decoded PCM audio.
 * @param {Float32Array | Float32Array[]} samples Mono samples or array of channel Float32Arrays.
 * @param {number} sampleRate Samples per second.
 * @param {object} [options]
 * @param {number} [options.thresholdDb=-35] RMS threshold in dBFS (-80..-5).
 * @param {number} [options.minDuration=0.4] Minimum silent span duration in seconds.
 * @param {number} [options.padding=0.06] Seconds of margin kept around non-silent audio.
 * @param {number} [options.windowMs=20] RMS window length in milliseconds.
 * @param {number} [options.rangeStart=0] Start of analysis window in seconds.
 * @param {number} [options.rangeEnd] End of analysis window in seconds.
 * @returns {{ silences: {start:number,end:number}[], keptSegments: {start:number,end:number}[], totalRemoved: number }}
 */
export function detectSilentRegions(samples, sampleRate, options = {}) {
  const channels = Array.isArray(samples) ? samples.filter((c) => c && c.length > 0) : (samples && samples.length > 0 ? [samples] : []);
  const sr = Math.max(1, Number(sampleRate) || 0);
  if (!channels.length || sr <= 0) {
    return { silences: [], keptSegments: [], totalRemoved: 0 };
  }

  const totalSamples = channels[0].length;
  const totalSec = totalSamples / sr;
  const rangeStart = Math.max(0, Math.min(totalSec, Number(options.rangeStart) || 0));
  const rawEnd = options.rangeEnd == null ? totalSec : Number(options.rangeEnd);
  const rangeEnd = Math.max(rangeStart, Math.min(totalSec, Number.isFinite(rawEnd) ? rawEnd : totalSec));
  if (rangeEnd - rangeStart < MIN_KEPT_SEGMENT) {
    return { silences: [], keptSegments: rangeEnd > rangeStart ? [{ start: rangeStart, end: rangeEnd }] : [], totalRemoved: 0 };
  }

  const threshold = dbToLinear(options.thresholdDb ?? DEFAULT_SILENCE_THRESHOLD_DB);
  const minDuration = Math.max(0.05, Math.min(30, Number(options.minDuration ?? DEFAULT_SILENCE_MIN_DURATION) || DEFAULT_SILENCE_MIN_DURATION));
  const padding = Math.max(0, Math.min(0.5, Number(options.padding ?? DEFAULT_SILENCE_PADDING) || 0));
  const windowMs = Math.max(5, Math.min(200, Number(options.windowMs ?? DEFAULT_SILENCE_WINDOW_MS) || DEFAULT_SILENCE_WINDOW_MS));
  const winSamples = Math.max(1, Math.round((sr * windowMs) / 1000));

  const startSample = Math.floor(rangeStart * sr);
  const endSample = Math.min(totalSamples, Math.ceil(rangeEnd * sr));

  // 1. Scan RMS per window and merge contiguous silent windows.
  const rawSilences = [];
  let silentStart = null;

  for (let pos = startSample; pos < endSample; pos += winSamples) {
    const winEnd = Math.min(endSample, pos + winSamples);
    const count = winEnd - pos;
    let maxChannelRms = 0;
    for (let ch = 0; ch < channels.length; ch++) {
      const data = channels[ch];
      let sumSq = 0;
      for (let i = pos; i < winEnd; i++) {
        const s = data[i];
        sumSq += s * s;
      }
      const rms = Math.sqrt(sumSq / count);
      if (rms > maxChannelRms) maxChannelRms = rms;
    }

    const isSilent = maxChannelRms < threshold;
    const t0 = Math.max(rangeStart, pos / sr);
    const t1 = Math.min(rangeEnd, winEnd / sr);
    if (isSilent) {
      if (silentStart === null) silentStart = t0;
    } else if (silentStart !== null) {
      rawSilences.push({ start: silentStart, end: t0 });
      silentStart = null;
    }
    if (winEnd === endSample && silentStart !== null) {
      rawSilences.push({ start: silentStart, end: t1 });
      silentStart = null;
    }
  }

  // 2. Filter by minimum duration and apply edge padding so speech edges stay crisp.
  const silences = [];
  for (const span of rawSilences) {
    if (span.end - span.start < minDuration) continue;
    const touchesStart = span.start <= rangeStart + 1e-4;
    const touchesEnd = span.end >= rangeEnd - 1e-4;
    const cutStart = touchesStart ? rangeStart : span.start + padding;
    const cutEnd = touchesEnd ? rangeEnd : span.end - padding;
    if (cutEnd - cutStart > 0.05) {
      silences.push({
        start: Number(cutStart.toFixed(4)),
        end: Number(cutEnd.toFixed(4)),
      });
    }
  }

  if (!silences.length) {
    return {
      silences: [],
      keptSegments: [{ start: Number(rangeStart.toFixed(4)), end: Number(rangeEnd.toFixed(4)) }],
      totalRemoved: 0,
    };
  }

  // 3. Build kept non-silent segments (complement of silences inside [rangeStart, rangeEnd]).
  const keptSegments = [];
  let cursor = rangeStart;
  for (const s of silences) {
    if (s.start - cursor >= MIN_KEPT_SEGMENT) {
      keptSegments.push({ start: Number(cursor.toFixed(4)), end: Number(s.start.toFixed(4)) });
    }
    cursor = Math.max(cursor, s.end);
  }
  if (rangeEnd - cursor >= MIN_KEPT_SEGMENT) {
    keptSegments.push({ start: Number(cursor.toFixed(4)), end: Number(rangeEnd.toFixed(4)) });
  }

  const keptTotal = keptSegments.reduce((acc, seg) => acc + (seg.end - seg.start), 0);
  const totalRemoved = Math.max(0, Number(((rangeEnd - rangeStart) - keptTotal).toFixed(4)));
  return { silences, keptSegments, totalRemoved };
}

/**
 * Split a V1 clip into sub-clips matching keptSegments (in source seconds).
 * Returns null if no split/trim change is needed or keptSegments is empty.
 */
export function applySilenceCutsToClip(clip, keptSegments, nextIdFn) {
  if (!clip || !Array.isArray(keptSegments) || !keptSegments.length) return null;
  const dur = Math.max(0.1, Number(clip.duration) || Number(clip.trimEnd) || 0.1);
  const valid = [];
  for (const seg of keptSegments) {
    const start = Math.max(clip.trimStart, Number(seg.start) || 0);
    const end = Math.min(clip.trimEnd, Number(seg.end) || 0);
    if (end - start >= MIN_KEPT_SEGMENT) {
      const clamped = clampTrim(dur, start, end);
      if (clamped.trimEnd - clamped.trimStart >= MIN_KEPT_SEGMENT) {
        valid.push(clamped);
      }
    }
  }
  if (!valid.length) return null;

  // If the single kept segment essentially equals the original clip, no change.
  if (
    valid.length === 1 &&
    Math.abs(valid[0].trimStart - clip.trimStart) < 0.02 &&
    Math.abs(valid[0].trimEnd - clip.trimEnd) < 0.02
  ) {
    return null;
  }

  return valid.map((seg, idx) => ({
    ...clip,
    id: idx === 0 ? clip.id : nextIdFn(),
    trimStart: seg.trimStart,
    trimEnd: seg.trimEnd,
    speed: clipSpeed(clip),
    transitionOut: idx === valid.length - 1 ? (clip.transitionOut || 0) : 0,
    fadeIn: idx === 0 ? (clip.fadeIn || 0) : 0,
    fadeOut: idx === valid.length - 1 ? (clip.fadeOut || 0) : 0,
    videoFadeIn: idx === 0 ? (clip.videoFadeIn || 0) : 0,
    videoFadeOut: idx === valid.length - 1 ? (clip.videoFadeOut || 0) : 0,
    transform: clampTransform(clip.transform),
    effects: Array.isArray(clip.effects) ? clip.effects.map((fx) => ({ ...fx })) : [],
    chromaKey: clip.chromaKey ? { ...clip.chromaKey } : null,
  }));
}
