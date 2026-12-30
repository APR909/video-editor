// Helpers for the independent audio track (A2) and per-track mixing. Pure functions, no DOM.

export const AUDIO_EXTENSIONS = /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|weba)$/i;
export const MAX_AUDIO_BYTES = 200 * 1024 * 1024;

export function isAudioFile(file) {
  if (!file) return false;
  if (typeof file.type === "string" && file.type.startsWith("audio/")) return true;
  return AUDIO_EXTENSIONS.test(file.name || "");
}

export function clamp01(value, fallback = 1) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
}

export function audioClipLength(clip) {
  return Math.max(0, (Number(clip.trimEnd) || 0) - (Number(clip.trimStart) || 0));
}

/** Gain of an A2 clip at a timeline time, including volume and fades. 0 outside the clip. */
export function audioTrackClipGain(clip, time) {
  const len = audioClipLength(clip);
  const local = time - clip.start;
  if (len <= 0 || local < 0 || local >= len) return 0;
  let gain = clamp01(clip.volume, 1);
  const fadeIn = Math.max(0, Math.min(len, Number(clip.fadeIn) || 0));
  const fadeOut = Math.max(0, Math.min(len, Number(clip.fadeOut) || 0));
  if (fadeIn > 0 && local < fadeIn) gain *= local / fadeIn;
  const remaining = len - local;
  if (fadeOut > 0 && remaining < fadeOut) gain *= remaining / fadeOut;
  return gain;
}

export function trackGain(track) {
  if (!track || track.muted) return 0;
  return clamp01(track.volume, 1);
}

/** Keep trims inside the source and at least 0.05 s long. */
export function clampAudioTrim(duration, trimStart, trimEnd) {
  const dur = Math.max(0.05, Number(duration) || 0);
  let start = Math.max(0, Math.min(dur - 0.05, Number(trimStart) || 0));
  let end = Number(trimEnd);
  if (!Number.isFinite(end)) end = dur;
  end = Math.max(start + 0.05, Math.min(dur, end));
  return { trimStart: start, trimEnd: end };
}

/**
 * Mix A2 clips into planar output channels.
 * output: Float32Array[] at sampleRate. clips: [{ start, trimStart, trimEnd, volume, fadeIn, fadeOut, buffer }]
 * buffer: { sampleRate, length, channels: Float32Array[] }. Audio is cut at the end of output.
 */
export function mixAudioClips(output, sampleRate, clips, gain = 1) {
  if (gain <= 0) return output;
  const total = output[0]?.length || 0;
  for (const clip of clips) {
    const buf = clip.buffer;
    if (!buf || !buf.channels.length) continue;
    const len = audioClipLength(clip);
    const from = Math.max(0, clip.start);
    const to = Math.min(total / sampleRate, clip.start + len);
    const i0 = Math.floor(from * sampleRate);
    const i1 = Math.min(total, Math.ceil(to * sampleRate));
    const ratio = buf.sampleRate / sampleRate;
    for (let i = i0; i < i1; i++) {
      const time = i / sampleRate;
      const g = audioTrackClipGain(clip, time) * gain;
      if (g <= 0) continue;
      const pos = (clip.trimStart + (time - clip.start)) * buf.sampleRate;
      const j = Math.floor(pos);
      if (j < 0 || j >= buf.length) continue;
      const frac = pos - j;
      for (let ch = 0; ch < output.length; ch++) {
        const src = buf.channels[Math.min(ch, buf.channels.length - 1)];
        const a = src[j];
        const b = j + 1 < buf.length ? src[j + 1] : a;
        output[ch][i] += (a + (b - a) * frac) * g;
      }
    }
  }
  for (const data of output) {
    for (let i = 0; i < data.length; i++) data[i] = Math.max(-1, Math.min(1, data[i]));
  }
  return output;
}
