/** Pure helpers shared by the editor UI and the Node unit tests. */

export const MEDIA_TIMEOUT_MS = 15000;
export const MIN_CLIP_LENGTH = 0.1;
export const MAX_TRANSITION_SECONDS = 2;

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function clampTrim(duration, trimStart, trimEnd) {
  const dur = Number.isFinite(Number(duration)) ? Math.max(0, Number(duration)) : 0;
  let start = Number(trimStart);
  let end = Number(trimEnd);
  if (!Number.isFinite(start)) start = 0;
  if (!Number.isFinite(end)) end = dur;

  const minLen = Math.min(MIN_CLIP_LENGTH, dur || MIN_CLIP_LENGTH);
  start = Math.max(0, Math.min(start, Math.max(0, dur - minLen)));
  end = Math.max(minLen, Math.min(end, dur || minLen));
  if (end < start + minLen) end = Math.min(dur || minLen, start + minLen);
  if (start > end - minLen) start = Math.max(0, end - minLen);
  return { trimStart: start, trimEnd: end };
}

export const MIN_SPEED = 0.25;
export const MAX_SPEED = 4;

export function clipSpeed(clip) {
  const speed = Number(clip?.speed);
  if (!Number.isFinite(speed) || speed <= 0) return 1;
  return Math.min(MAX_SPEED, Math.max(MIN_SPEED, speed));
}

export function clipSourceLength(clip) {
  if (!clip) return 0;
  return Math.max(0, (Number(clip.trimEnd) || 0) - (Number(clip.trimStart) || 0));
}

export function clipLength(clip) {
  return clipSourceLength(clip) / clipSpeed(clip);
}

export function clampSpeed(value) {
  return clipSpeed({ speed: value });
}

export function defaultTransform() {
  return { scale: 1, x: 0, y: 0, cropL: 0, cropR: 0, cropT: 0, cropB: 0 };
}

export function clampTransform(transform) {
  const src = transform && typeof transform === "object" ? transform : {};
  const num = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
  const crop = (value) => Math.max(0, Math.min(0.45, num(value, 0)));
  let cropL = crop(src.cropL);
  let cropR = crop(src.cropR);
  let cropT = crop(src.cropT);
  let cropB = crop(src.cropB);
  if (cropL + cropR > 0.9) {
    const scale = 0.9 / (cropL + cropR);
    cropL *= scale;
    cropR *= scale;
  }
  if (cropT + cropB > 0.9) {
    const scale = 0.9 / (cropT + cropB);
    cropT *= scale;
    cropB *= scale;
  }
  return {
    scale: Math.max(0.25, Math.min(3, num(src.scale, 1))),
    x: Math.max(-0.5, Math.min(0.5, num(src.x, 0))),
    y: Math.max(-0.5, Math.min(0.5, num(src.y, 0))),
    cropL, cropR, cropT, cropB,
  };
}

export function audioFadeGain(clip, sourceTime) {
  if (!clip) return 0;
  const speed = clipSpeed(clip);
  const start = Number(clip.trimStart) || 0;
  const end = Number(clip.trimEnd) || 0;
  const timelineLen = clipLength(clip);
  const local = Math.max(0, ((Number(sourceTime) || 0) - start) / speed);
  const fadeIn = Math.max(0, Math.min(timelineLen, Number(clip.fadeIn) || 0));
  const fadeOut = Math.max(0, Math.min(timelineLen, Number(clip.fadeOut) || 0));
  let gain = 1;
  if (fadeIn > 0 && local < fadeIn) gain *= local / fadeIn;
  const remaining = Math.max(0, (end - (Number(sourceTime) || 0)) / speed);
  if (fadeOut > 0 && remaining < fadeOut) gain *= remaining / fadeOut;
  return Math.max(0, Math.min(1, gain));
}

export function splitClipAtSourceTime(clip, sourceTime, nextId) {
  if (!clip) return null;
  const t = Number(sourceTime);
  const start = Number(clip.trimStart) || 0;
  const end = Number(clip.trimEnd) || 0;
  if (!Number.isFinite(t) || t < start + MIN_CLIP_LENGTH || t > end - MIN_CLIP_LENGTH) return null;
  const left = { ...clip, trimEnd: t, transitionOut: 0, chromaKey: clip.chromaKey ? { ...clip.chromaKey } : null };
  const right = {
    ...clip,
    id: nextId,
    trimStart: t,
    transitionOut: clip.transitionOut || 0,
    transform: { ...(clip.transform || defaultTransform()) },
    chromaKey: clip.chromaKey ? { ...clip.chromaKey } : null,
  };
  return { left, right };
}

export function maxTransitionDuration(clip, nextClip) {
  if (!clip || !nextClip) return 0;
  return Math.max(
    0,
    Math.min(MAX_TRANSITION_SECONDS, clipLength(clip) / 2, clipLength(nextClip) / 2)
  );
}

export function clampTransitionOut(clip, nextClip) {
  const max = maxTransitionDuration(clip, nextClip);
  const value = Number(clip?.transitionOut);
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.min(value, max);
}

export function clampAllTransitions(clips) {
  if (!Array.isArray(clips)) return clips;
  for (let i = 0; i < clips.length; i++) {
    clips[i].transitionOut = clampTransitionOut(clips[i], clips[i + 1] || null);
  }
  return clips;
}

export function incomingFadeDuration(clips, index) {
  if (!Array.isArray(clips) || index <= 0 || index >= clips.length) return 0;
  return clampTransitionOut(clips[index - 1], clips[index]);
}

export function playbackStartAfterFade(clip, incomingFade) {
  if (!clip) return 0;
  const fade = Math.max(0, Number(incomingFade) || 0);
  const start = (Number(clip.trimStart) || 0) + fade * clipSpeed(clip);
  const end = Number(clip.trimEnd);
  if (!Number.isFinite(end)) return start;
  return Math.min(end, Math.max(Number(clip.trimStart) || 0, start));
}

export function resolveLang({ search = "", stored = null, navigatorLanguage = "" } = {}) {
  const params = new URLSearchParams(String(search).startsWith("?") ? String(search).slice(1) : String(search));
  const query = params.get("lang");
  if (query === "en" || query === "es") return query;
  if (stored === "en" || stored === "es") return stored;
  return String(navigatorLanguage || "").toLowerCase().startsWith("en") ? "en" : "es";
}

export function isAbortError(err) {
  return !!err && (err.name === "AbortError" || err.code === 20);
}

export const TRANSITION_TYPES = ["dissolve", "fadeblack", "wipe"];

export function clampTransitionType(value) {
  if (TRANSITION_TYPES.includes(value)) return value;
  // Custom luma-mask transitions are stored as "luma:<id>".
  if (typeof value === "string" && /^luma:[\w-]{1,64}$/.test(value)) return value;
  return "dissolve";
}

export function videoFadeAlpha(clip, sourceTime) {
  if (!clip) return 1;
  const speed = clipSpeed(clip);
  const start = Number(clip.trimStart) || 0;
  const end = Number(clip.trimEnd) || 0;
  const timelineLen = clipLength(clip);
  const local = Math.max(0, ((Number(sourceTime) || 0) - start) / speed);
  const fadeIn = Math.max(0, Math.min(timelineLen, Number(clip.videoFadeIn) || 0));
  const fadeOut = Math.max(0, Math.min(timelineLen, Number(clip.videoFadeOut) || 0));
  let alpha = 1;
  if (fadeIn > 0 && local < fadeIn) alpha *= local / fadeIn;
  const remaining = Math.max(0, (end - (Number(sourceTime) || 0)) / speed);
  if (fadeOut > 0 && remaining < fadeOut) alpha *= remaining / fadeOut;
  return Math.max(0, Math.min(1, alpha));
}

export function clampHue(value) {
  const hue = Number(value);
  if (!Number.isFinite(hue)) return 0;
  return Math.max(-180, Math.min(180, hue));
}

export function clampGradeShift(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(-50, Math.min(50, n));
}

export function clampOverlaySize(value) {
  const size = Number(value);
  if (!Number.isFinite(size)) return 1;
  return Math.max(0.5, Math.min(2.5, size));
}

export function peaksFromSamples(samples, buckets = 160) {
  const data = samples || [];
  const count = Math.max(1, buckets | 0);
  const peaks = new Array(count).fill(0);
  if (!data.length) return peaks;
  const block = data.length / count;
  for (let i = 0; i < count; i++) {
    const start = Math.floor(i * block);
    const end = Math.max(start + 1, Math.floor((i + 1) * block));
    let max = 0;
    for (let j = start; j < end && j < data.length; j++) {
      const value = Math.abs(Number(data[j]) || 0);
      if (value > max) max = value;
    }
    peaks[i] = Math.min(1, max);
  }
  return peaks;
}
