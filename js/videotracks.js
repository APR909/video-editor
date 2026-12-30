// Pure helpers for overlay video tracks (V2-V4). No DOM, unit-tested in Node.
import { clampTransform } from "./logic.js";

export const MAX_VIDEO_TRACKS = 4;

export function defaultOverlayTransform() {
  return clampTransform({ scale: 0.5, x: 0.2, y: 0.2, cropL: 0, cropR: 0, cropT: 0, cropB: 0 });
}

export function overlayClipLength(clip) {
  return Math.max(0, (Number(clip?.trimEnd) || 0) - (Number(clip?.trimStart) || 0));
}

export function clampOverlayTrim(duration, trimStart, trimEnd) {
  const dur = Math.max(0.05, Number(duration) || 0);
  const start = Math.max(0, Math.min(dur - 0.05, Number(trimStart) || 0));
  let end = Number(trimEnd);
  if (!Number.isFinite(end)) end = dur;
  end = Math.max(start + 0.05, Math.min(dur, end));
  return { trimStart: start, trimEnd: end };
}

export function overlayTimelineDuration(clips, trackCount = MAX_VIDEO_TRACKS) {
  let max = 0;
  for (const c of clips || []) {
    if (c.track < 2 || c.track > trackCount) continue;
    const end = (Number(c.start) || 0) + overlayClipLength(c);
    if (end > max) max = end;
  }
  return max;
}

/** Active overlay clips at a global timeline time, ordered bottom-to-top (V2 -> V3 -> V4). */
export function activeOverlaysAt(clips, time, trackCount = MAX_VIDEO_TRACKS) {
  const active = [];
  for (const c of clips || []) {
    if (c.track < 2 || c.track > trackCount) continue;
    const len = overlayClipLength(c);
    const local = time - c.start;
    if (len > 0 && local >= -1e-4 && local < len) {
      active.push({ clip: c, localTime: c.trimStart + Math.max(0, Math.min(len, local)) });
    }
  }
  active.sort((a, b) => a.clip.track - b.clip.track || a.clip.id - b.clip.id);
  return active;
}
