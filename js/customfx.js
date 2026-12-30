/** Parsers and pixel operations for custom LUTs (.cube), luma transitions (PNG) and effect presets (JSON). */

export const MAX_CUBE_BYTES = 8 * 1024 * 1024;
export const MAX_MASK_BYTES = 6 * 1024 * 1024;
export const MAX_EFFECT_BYTES = 16 * 1024;
export const EFFECT_TYPES = ["blur", "vignette", "grain", "pixelate", "chroma", "mirror", "sharpen"];
export const EFFECT_FORMAT = "video-editor-effect";

export class FormatError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function parseTriple(parts, lineNo) {
  if (parts.length !== 3) throw new FormatError("cube.badLine");
  const nums = parts.map(Number);
  if (nums.some((n) => !Number.isFinite(n))) throw new FormatError("cube.badLine");
  return nums;
}

/** Parse an Adobe/IRIDAS .cube LUT. Returns { kind: "3d"|"1d", size, data: Float32Array, title, domainMin, domainMax }. */
export function parseCube(text) {
  if (typeof text !== "string" || !text.trim()) throw new FormatError("cube.empty");
  let kind = null;
  let size = 0;
  let title = "";
  let domainMin = [0, 0, 0];
  let domainMax = [1, 1, 1];
  const values = [];
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith("#")) continue;
    const parts = line.split(/\s+/);
    const key = parts[0].toUpperCase();
    if (key === "TITLE") {
      title = line.slice(5).trim().replace(/^"|"$/g, "");
      continue;
    }
    if (key === "LUT_3D_SIZE" || key === "LUT_1D_SIZE") {
      if (kind) throw new FormatError("cube.badSize");
      kind = key === "LUT_3D_SIZE" ? "3d" : "1d";
      size = Number(parts[1]);
      const max = kind === "3d" ? 129 : 65536;
      const min = 2;
      if (!Number.isInteger(size) || size < min || size > max) throw new FormatError("cube.badSize");
      continue;
    }
    if (key === "DOMAIN_MIN" || key === "DOMAIN_MAX") {
      const triple = parseTriple(parts.slice(1), i);
      if (key === "DOMAIN_MIN") domainMin = triple;
      else domainMax = triple;
      continue;
    }
    if (/^[A-Z_]+$/i.test(parts[0]) && Number.isNaN(Number(parts[0]))) throw new FormatError("cube.unknownKeyword");
    values.push(...parseTriple(parts, i));
  }
  if (!kind) throw new FormatError("cube.noSize");
  const expected = (kind === "3d" ? size ** 3 : size) * 3;
  if (values.length !== expected) throw new FormatError("cube.badCount");
  for (let c = 0; c < 3; c++) {
    if (!(domainMax[c] > domainMin[c])) throw new FormatError("cube.badDomain");
  }
  return { kind, size, title, domainMin, domainMax, data: Float32Array.from(values) };
}

function domainCoord(v, lut, c) {
  const lo = lut.domainMin[c];
  const hi = lut.domainMax[c];
  return Math.max(0, Math.min(1, (v - lo) / (hi - lo)));
}

function sample3d(lut, r, g, b) {
  const n = lut.size;
  const fr = r * (n - 1), fg = g * (n - 1), fb = b * (n - 1);
  const r0 = Math.floor(fr), g0 = Math.floor(fg), b0 = Math.floor(fb);
  const r1 = Math.min(n - 1, r0 + 1), g1 = Math.min(n - 1, g0 + 1), b1 = Math.min(n - 1, b0 + 1);
  const dr = fr - r0, dg = fg - g0, db = fb - b0;
  const d = lut.data;
  const at = (ri, gi, bi, c) => d[((bi * n + gi) * n + ri) * 3 + c];
  const out = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const c00 = at(r0, g0, b0, c) * (1 - dr) + at(r1, g0, b0, c) * dr;
    const c10 = at(r0, g1, b0, c) * (1 - dr) + at(r1, g1, b0, c) * dr;
    const c01 = at(r0, g0, b1, c) * (1 - dr) + at(r1, g0, b1, c) * dr;
    const c11 = at(r0, g1, b1, c) * (1 - dr) + at(r1, g1, b1, c) * dr;
    const c0 = c00 * (1 - dg) + c10 * dg;
    const c1 = c01 * (1 - dg) + c11 * dg;
    out[c] = c0 * (1 - db) + c1 * db;
  }
  return out;
}

function sample1d(lut, v, c) {
  const n = lut.size;
  const f = v * (n - 1);
  const i0 = Math.floor(f);
  const i1 = Math.min(n - 1, i0 + 1);
  const t = f - i0;
  return lut.data[i0 * 3 + c] * (1 - t) + lut.data[i1 * 3 + c] * t;
}

/** Apply a LUT in place to RGBA pixels, mixed with the original by intensity (0..1). Alpha is kept. */
export function applyLut(pixels, lut, intensity = 1) {
  const mix = Math.max(0, Math.min(1, intensity));
  if (!lut || mix <= 0) return pixels;
  for (let i = 0; i < pixels.length; i += 4) {
    const r = domainCoord(pixels[i] / 255, lut, 0);
    const g = domainCoord(pixels[i + 1] / 255, lut, 1);
    const b = domainCoord(pixels[i + 2] / 255, lut, 2);
    let out;
    if (lut.kind === "1d") out = [sample1d(lut, r, 0), sample1d(lut, g, 1), sample1d(lut, b, 2)];
    else out = sample3d(lut, r, g, b);
    for (let c = 0; c < 3; c++) {
      const original = pixels[i + c];
      const mapped = Math.max(0, Math.min(1, out[c])) * 255;
      pixels[i + c] = Math.round(original + (mapped - original) * mix);
    }
  }
  return pixels;
}

/** Validate an imported effect preset. Returns { name, type, intensity }. */
export function parseEffectPreset(text) {
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new FormatError("effect.badJson");
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) throw new FormatError("effect.badJson");
  if (json.format !== EFFECT_FORMAT) throw new FormatError("effect.badFormat");
  if (!EFFECT_TYPES.includes(json.type)) throw new FormatError("effect.badType");
  const name = typeof json.name === "string" ? json.name.trim().slice(0, 60) : "";
  if (!name) throw new FormatError("effect.noName");
  let intensity = json.intensity == null ? 0.5 : Number(json.intensity);
  if (!Number.isFinite(intensity)) throw new FormatError("effect.badIntensity");
  intensity = Math.max(0, Math.min(1, intensity));
  return { name, type: json.type, intensity };
}

export function clampIntensity(value, fallback = 0.5) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
}

/** Luma (0..1) of mask pixels, Rec. 601. Returns Float32Array. */
export function lumaFromPixels(pixels) {
  const out = new Float32Array(pixels.length / 4);
  for (let i = 0, j = 0; i < pixels.length; i += 4, j++) {
    const alpha = pixels[i + 3] / 255;
    out[j] = ((0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2]) / 255) * alpha;
  }
  return out;
}

/**
 * Blend "next" into "base" with a luma mask, like MLT/Kdenlive/Shotcut luma transitions.
 * mask: { width, height, luma }. Pixels darker than the progress reveal the next clip first.
 * progress 0 = only base, 1 = only next.
 */
export function lumaBlend(base, next, mask, progress, softness = 0.08) {
  const w = base.width, h = base.height;
  const p = Math.max(0, Math.min(1, progress));
  const soft = Math.max(0.001, softness);
  const edge = p * (1 + 2 * soft) - soft;
  const b = base.data, n = next.data;
  for (let y = 0; y < h; y++) {
    const my = Math.min(mask.height - 1, Math.floor((y * mask.height) / h));
    for (let x = 0; x < w; x++) {
      const mx = Math.min(mask.width - 1, Math.floor((x * mask.width) / w));
      const l = mask.luma[my * mask.width + mx];
      let a = (edge - l) / soft + 0.5;
      a = Math.max(0, Math.min(1, a));
      if (a <= 0) continue;
      const i = (y * w + x) * 4;
      b[i] = b[i] + (n[i] - b[i]) * a;
      b[i + 1] = b[i + 1] + (n[i + 1] - b[i + 1]) * a;
      b[i + 2] = b[i + 2] + (n[i + 2] - b[i + 2]) * a;
    }
  }
  return base;
}

function makeCanvas(w, h) {
  const c = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(w, h) : Object.assign(document.createElement("canvas"), { width: w, height: h });
  return c;
}

function copyCanvas(src) {
  const c = makeCanvas(src.width, src.height);
  c.getContext("2d").drawImage(src, 0, 0);
  return c;
}

function replaceCanvas(target, source) {
  const ctx = target.getContext("2d");
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.filter = "none";
  ctx.globalAlpha = 1;
  ctx.clearRect(0, 0, target.width, target.height);
  ctx.drawImage(source, 0, 0);
  ctx.restore();
}

function noise(x, y, seed) {
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function convolveSharpen(pixels, w, h, amount) {
  const src = new Uint8ClampedArray(pixels);
  const k = amount;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        const at = (xx, yy) => src[(Math.min(h - 1, Math.max(0, yy)) * w + Math.min(w - 1, Math.max(0, xx))) * 4 + c];
        const sum = at(x - 1, y) + at(x + 1, y) + at(x, y - 1) + at(x, y + 1);
        pixels[i + c] = src[i + c] * (1 + 4 * k) - sum * k;
      }
    }
  }
}

/** Apply one built-in effect in place on a canvas. intensity 0..1, time in seconds (for animated grain). */
export function applyEffect(canvas, type, intensity, time = 0) {
  const amount = clampIntensity(intensity, 0);
  if (amount <= 0 || !EFFECT_TYPES.includes(type)) return;
  const w = canvas.width, h = canvas.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const scale = Math.max(w, h) / 960;

  if (type === "blur") {
    const copy = copyCanvas(canvas);
    ctx.save();
    ctx.filter = `blur(${(amount * 12 * scale).toFixed(2)}px)`;
    ctx.drawImage(copy, 0, 0);
    ctx.restore();
    return;
  }
  if (type === "pixelate") {
    const block = Math.max(2, Math.round(amount * 40 * scale));
    const small = makeCanvas(Math.max(1, Math.round(w / block)), Math.max(1, Math.round(h / block)));
    const sctx = small.getContext("2d");
    sctx.drawImage(canvas, 0, 0, small.width, small.height);
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(small, 0, 0, small.width, small.height, 0, 0, w, h);
    ctx.restore();
    return;
  }
  if (type === "mirror") {
    const copy = copyCanvas(canvas);
    ctx.save();
    ctx.beginPath();
    ctx.rect(w / 2, 0, w / 2, h);
    ctx.clip();
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
    ctx.globalAlpha = amount;
    ctx.drawImage(copy, 0, 0);
    ctx.restore();
    return;
  }
  if (type === "vignette") {
    const gradient = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.2, w / 2, h / 2, Math.max(w, h) * 0.7);
    gradient.addColorStop(0, "rgba(0,0,0,0)");
    gradient.addColorStop(1, `rgba(0,0,0,${(amount * 0.95).toFixed(3)})`);
    ctx.save();
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();
    return;
  }

  const image = ctx.getImageData(0, 0, w, h);
  const px = image.data;
  if (type === "grain") {
    const seed = Math.floor(time * 24) + 1;
    const strength = amount * 90;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const d = (noise(x, y, seed) - 0.5) * strength;
        px[i] += d; px[i + 1] += d; px[i + 2] += d;
      }
    }
  } else if (type === "chroma") {
    const shift = Math.max(1, Math.round(amount * 14 * scale));
    const src = new Uint8ClampedArray(px);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const xr = Math.min(w - 1, x + shift);
        const xb = Math.max(0, x - shift);
        px[i] = src[(y * w + xr) * 4];
        px[i + 2] = src[(y * w + xb) * 4 + 2];
      }
    }
  } else if (type === "sharpen") {
    convolveSharpen(px, w, h, amount * 1.5);
  }
  ctx.putImageData(image, 0, 0);
}

export function applyLutToCanvas(canvas, lut, intensity) {
  if (!lut || intensity <= 0) return;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  applyLut(image.data, lut, intensity);
  ctx.putImageData(image, 0, 0);
}

/** Draw a clip's layer (already rendered) and apply its effect stack. Returns the canvas to composite. */
export function applyEffectStack(canvas, effects, time) {
  if (!effects || !effects.length) return canvas;
  for (const fx of effects) applyEffect(canvas, fx.type, fx.intensity, time);
  return canvas;
}
