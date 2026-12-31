// Chroma key (green screen). Pure pixel math, unit-tested in Node.

export const CHROMA_DEFAULTS = { enabled: false, color: "#00ff00", similarity: 0.4, softness: 0.1, spill: 0.5 };

export function normalizeChromaKey(value) {
  const v = value && typeof value === "object" ? value : {};
  const num = (n, def) => (Number.isFinite(Number(n)) && n !== null && n !== "" ? Math.max(0, Math.min(1, Number(n))) : def);
  const color = typeof v.color === "string" && /^#[0-9a-f]{6}$/i.test(v.color.trim()) ? v.color.trim().toLowerCase() : CHROMA_DEFAULTS.color;
  return {
    enabled: Boolean(v.enabled),
    color,
    similarity: num(v.similarity, CHROMA_DEFAULTS.similarity),
    softness: num(v.softness, CHROMA_DEFAULTS.softness),
    spill: num(v.spill, CHROMA_DEFAULTS.spill),
  };
}

export function copyChromaKey(value) {
  return value ? normalizeChromaKey(value) : null;
}

export function chromaKeyActive(clip) {
  return Boolean(clip?.chromaKey?.enabled);
}

export function hexToRgb(hex) {
  const n = parseInt(String(hex).slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex(r, g, b) {
  return "#" + [r, g, b].map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, "0")).join("");
}

// Distance from the key colour, 0 (keys fully) .. 1 (kept).
// A saturated key (green or blue screen) uses the key channel's excess over the
// strongest other channel, relative to the pixel's brightest channel, so dark and
// bright shades of the screen both key while white, gray, black and skin do not.
// An unsaturated key colour falls back to plain RGB distance.
function keyDistanceFactory(kr, kg, kb) {
  const keyChannel = kr >= kg && kr >= kb ? 0 : kg >= kb ? 1 : 2;
  const key = [kr, kg, kb];
  const keyOther = Math.max(...key.filter((_, i) => i !== keyChannel));
  const keyExcess = (key[keyChannel] - keyOther) / Math.max(1, key[keyChannel]);
  if (keyExcess < 0.2) {
    const max = Math.hypot(255, 255, 255);
    return (r, g, b) => Math.hypot(r - kr, g - kg, b - kb) / max;
  }
  return (r, g, b) => {
    const c = [r, g, b];
    const other = keyChannel === 0 ? Math.max(g, b) : keyChannel === 1 ? Math.max(r, b) : Math.max(r, g);
    const excess = Math.max(0, c[keyChannel] - other);
    return 1 - excess / Math.max(1, r, g, b);
  };
}

/**
 * Key imageData in place.
 * mode "transparent": keyed pixels lose alpha (overlays, lower tracks show through).
 * mode "black": keyed pixels are blended toward black and stay opaque (V1 base layer).
 */
export function applyChromaKey(imageData, settings, mode = "transparent") {
  const key = normalizeChromaKey({ ...settings, enabled: true });
  const [kr, kg, kb] = hexToRgb(key.color);
  const keyChannel = kr >= kg && kr >= kb ? 0 : kg >= kb ? 1 : 2;
  const distance = keyDistanceFactory(kr, kg, kb);
  const data = imageData.data;
  const inner = key.similarity;
  const outer = key.similarity + key.softness;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const d = distance(r, g, b);
    let a = 1;
    if (d <= inner) a = 0;
    else if (d < outer) {
      const t = (d - inner) / (outer - inner);
      a = t * t * (3 - 2 * t);
    }
    if (key.spill > 0 && a < 1) {
      const other = keyChannel === 0 ? Math.max(g, b) : keyChannel === 1 ? Math.max(r, b) : Math.max(r, g);
      const excess = data[i + keyChannel] - other;
      if (excess > 0) data[i + keyChannel] = data[i + keyChannel] - excess * key.spill * (1 - a * 0.5);
    }
    if (a < 1) {
      if (mode === "black") {
        data[i] = data[i] * a;
        data[i + 1] = data[i + 1] * a;
        data[i + 2] = data[i + 2] * a;
      } else {
        data[i + 3] = data[i + 3] * a;
      }
    }
  }
  return imageData;
}

export function applyChromaKeyToCanvas(canvas, settings, mode = "transparent") {
  if (!chromaKeyActive({ chromaKey: settings })) return canvas;
  const c = canvas.getContext("2d", { willReadFrequently: true });
  const img = c.getImageData(0, 0, canvas.width, canvas.height);
  applyChromaKey(img, settings, mode);
  c.putImageData(img, 0, 0);
  return canvas;
}
