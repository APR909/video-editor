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

export function clipLength(clip) {
  if (!clip) return 0;
  return Math.max(0, (Number(clip.trimEnd) || 0) - (Number(clip.trimStart) || 0));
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
  const start = (Number(clip.trimStart) || 0) + fade;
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
