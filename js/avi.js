// Minimal AVI (RIFF) muxer: MJPEG video + 16-bit PCM audio. Data only, no dependencies.

function fourcc(view, offset, text) {
  for (let i = 0; i < 4; i++) view.setUint8(offset + i, text.charCodeAt(i));
}

function concat(parts) {
  const size = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function chunk(id, payload) {
  const pad = payload.length & 1;
  const out = new Uint8Array(8 + payload.length + pad);
  const view = new DataView(out.buffer);
  fourcc(view, 0, id);
  view.setUint32(4, payload.length, true);
  out.set(payload, 8);
  return out;
}

function list(type, parts) {
  const body = concat(parts);
  const out = new Uint8Array(12 + body.length);
  const view = new DataView(out.buffer);
  fourcc(view, 0, "LIST");
  view.setUint32(4, 4 + body.length, true);
  fourcc(view, 8, type);
  out.set(body, 12);
  return out;
}

function bytes(size, fill) {
  const out = new Uint8Array(size);
  fill(new DataView(out.buffer));
  return out;
}

/**
 * Build an AVI file.
 * frames: JPEG bytes (Uint8Array) per frame, constant frame rate.
 * audio: interleaved Int16 PCM, or null for a silent stereo track.
 */
export function buildAvi({ width, height, fps, frames, audio, sampleRate = 44100, channels = 2 }) {
  const blockAlign = channels * 2;
  const pcm = audio || new Int16Array(0);
  const totalSamples = Math.floor(pcm.length / channels);
  const samplesPerFrame = sampleRate / fps;

  const moviParts = [];
  const index = [];
  let moviOffset = 4; // offsets are relative to the 'movi' fourcc
  let maxChunk = 0;
  let audioDone = 0;
  const pushChunk = (id, payload) => {
    const c = chunk(id, payload);
    moviParts.push(c);
    index.push({ id, offset: moviOffset, size: payload.length });
    moviOffset += c.length;
    maxChunk = Math.max(maxChunk, payload.length);
  };

  frames.forEach((jpeg, i) => {
    pushChunk("00dc", jpeg);
    const end = i === frames.length - 1 ? totalSamples : Math.min(totalSamples, Math.round((i + 1) * samplesPerFrame));
    const count = Math.max(0, end - audioDone);
    const slice = new Uint8Array(count * blockAlign);
    const view = new DataView(slice.buffer);
    for (let s = 0; s < count * channels; s++) view.setInt16(s * 2, pcm[(audioDone * channels) + s] || 0, true);
    pushChunk("01wb", slice);
    audioDone = end;
  });

  const avih = bytes(56, (v) => {
    v.setUint32(0, Math.round(1e6 / fps), true);
    v.setUint32(4, Math.round((maxChunk * fps) + sampleRate * blockAlign), true);
    v.setUint32(12, 0x10, true); // AVIF_HASINDEX
    v.setUint32(16, frames.length, true);
    v.setUint32(24, 2, true);
    v.setUint32(28, maxChunk, true);
    v.setUint32(32, width, true);
    v.setUint32(36, height, true);
  });

  const videoStrh = bytes(56, (v) => {
    fourcc(v, 0, "vids");
    fourcc(v, 4, "MJPG");
    v.setUint32(20, 1000, true);
    v.setUint32(24, Math.round(fps * 1000), true);
    v.setUint32(32, frames.length, true);
    v.setUint32(36, maxChunk, true);
    v.setUint32(40, 0xffffffff, true);
    v.setInt16(52, width, true);
    v.setInt16(54, height, true);
  });
  const videoStrf = bytes(40, (v) => {
    v.setUint32(0, 40, true);
    v.setInt32(4, width, true);
    v.setInt32(8, height, true);
    v.setUint16(12, 1, true);
    v.setUint16(14, 24, true);
    fourcc(v, 16, "MJPG");
    v.setUint32(20, width * height * 3, true);
  });

  const audioStrh = bytes(56, (v) => {
    fourcc(v, 0, "auds");
    v.setUint32(20, blockAlign, true);
    v.setUint32(24, sampleRate * blockAlign, true);
    v.setUint32(32, totalSamples, true);
    v.setUint32(36, Math.ceil(samplesPerFrame) * blockAlign, true);
    v.setUint32(44, blockAlign, true);
  });
  const audioStrf = bytes(16, (v) => {
    v.setUint16(0, 1, true); // PCM
    v.setUint16(2, channels, true);
    v.setUint32(4, sampleRate, true);
    v.setUint32(8, sampleRate * blockAlign, true);
    v.setUint16(12, blockAlign, true);
    v.setUint16(14, 16, true);
  });

  const idx = new Uint8Array(index.length * 16);
  const idxView = new DataView(idx.buffer);
  index.forEach((entry, i) => {
    const at = i * 16;
    fourcc(idxView, at, entry.id);
    idxView.setUint32(at + 4, entry.id === "00dc" ? 0x10 : 0, true);
    idxView.setUint32(at + 8, entry.offset, true);
    idxView.setUint32(at + 12, entry.size, true);
  });

  const hdrl = list("hdrl", [
    chunk("avih", avih),
    list("strl", [chunk("strh", videoStrh), chunk("strf", videoStrf)]),
    list("strl", [chunk("strh", audioStrh), chunk("strf", audioStrf)]),
  ]);
  const movi = list("movi", moviParts);
  const body = concat([hdrl, movi, chunk("idx1", idx)]);
  const out = new Uint8Array(12 + body.length);
  const view = new DataView(out.buffer);
  fourcc(view, 0, "RIFF");
  view.setUint32(4, 4 + body.length, true);
  fourcc(view, 8, "AVI ");
  out.set(body, 12);
  return out;
}

/** Pick a constant frame rate for AVI from the captured frame timestamps. */
export function estimateFps(timestamps, fallback = 30) {
  const deltas = [];
  for (let i = 1; i < timestamps.length; i++) {
    const d = timestamps[i] - timestamps[i - 1];
    if (d > 1e-4) deltas.push(d);
  }
  if (!deltas.length) return fallback;
  deltas.sort((a, b) => a - b);
  const median = deltas[Math.floor(deltas.length / 2)];
  return Math.max(1, Math.min(60, Math.round(1 / median)));
}

/** Resample captured frames (sorted by time) to a constant frame rate covering [0, duration). */
export function resampleFrames(frames, fps, duration) {
  if (!frames.length) return [];
  const count = Math.max(1, Math.round(duration * fps));
  const out = [];
  let j = 0;
  for (let i = 0; i < count; i++) {
    const t = i / fps;
    while (j + 1 < frames.length && frames[j + 1].time <= t + 1e-6) j++;
    out.push(frames[j].data);
  }
  return out;
}
