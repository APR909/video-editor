// Color wheels (lift / gamma / gain) and RGB curves compiled into 3x256 lookup tables. Pure JS, no DOM.

export const CURVE_CHANNELS = ["master", "r", "g", "b"];
export const WHEEL_NAMES = ["lift", "gamma", "gain"];

export function defaultCurve() {
  return [{ x: 0, y: 0 }, { x: 1, y: 1 }];
}

export function defaultWheel() {
  return { x: 0, y: 0, luma: 0 };
}

export function defaultColorGrade() {
  return {
    wheels: { lift: defaultWheel(), gamma: defaultWheel(), gain: defaultWheel() },
    curves: { master: defaultCurve(), r: defaultCurve(), g: defaultCurve(), b: defaultCurve() },
  };
}

export function cloneColorGrade(state) {
  const s = state || defaultColorGrade();
  const wheels = {};
  for (const k of WHEEL_NAMES) {
    const w = s.wheels?.[k] || defaultWheel();
    wheels[k] = { x: Number(w.x) || 0, y: Number(w.y) || 0, luma: Number(w.luma) || 0 };
  }
  const curves = {};
  for (const ch of CURVE_CHANNELS) {
    const pts = Array.isArray(s.curves?.[ch]) && s.curves[ch].length >= 2 ? s.curves[ch] : defaultCurve();
    curves[ch] = pts.map((p) => ({ x: clamp01(p.x), y: clamp01(p.y) })).sort((a, b) => a.x - b.x);
    curves[ch][0].x = 0;
    curves[ch][curves[ch].length - 1].x = 1;
  }
  return { wheels, curves };
}

export function clamp01(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0;
}

export function clampWheelPoint(x, y) {
  const nx = Number(x) || 0;
  const ny = Number(y) || 0;
  const r = Math.hypot(nx, ny);
  if (r <= 1) return { x: nx, y: ny };
  return { x: nx / r, y: ny / r };
}

export function isWheelNeutral(w) {
  if (!w) return true;
  return Math.abs(w.x) < 1e-4 && Math.abs(w.y) < 1e-4 && Math.abs(w.luma) < 1e-4;
}

export function isCurveNeutral(pts) {
  if (!Array.isArray(pts) || pts.length < 2) return true;
  if (pts.length !== 2) return false;
  return Math.abs(pts[0].x) < 1e-4 && Math.abs(pts[0].y) < 1e-4 &&
    Math.abs(pts[1].x - 1) < 1e-4 && Math.abs(pts[1].y - 1) < 1e-4;
}

export function isColorGradeNeutral(state) {
  if (!state) return true;
  for (const k of WHEEL_NAMES) if (!isWheelNeutral(state.wheels?.[k])) return false;
  for (const ch of CURVE_CHANNELS) if (!isCurveNeutral(state.curves?.[ch])) return false;
  return true;
}

/** Map a color wheel point (x, y in unit disc, luma in -1..1) to per-channel RGB offsets. */
export function wheelToRgb(w) {
  const p = clampWheelPoint(w?.x || 0, w?.y || 0);
  const r = Math.hypot(p.x, p.y);
  const a = Math.atan2(p.y, p.x);
  const scale = 0.45;
  const luma = Math.max(-1, Math.min(1, Number(w?.luma) || 0)) * 0.5;
  return [
    r * Math.cos(a) * scale + luma,
    r * Math.cos(a - (2 * Math.PI) / 3) * scale + luma,
    r * Math.cos(a + (2 * Math.PI) / 3) * scale + luma,
  ];
}

/** Monotone cubic Hermite interpolation (Fritsch-Carlson) for a curve on [0, 1]. */
export function evalCurve(points, x) {
  const pts = points && points.length >= 2 ? points : defaultCurve();
  const t = clamp01(x);
  const n = pts.length;
  if (t <= pts[0].x) return clamp01(pts[0].y);
  if (t >= pts[n - 1].x) return clamp01(pts[n - 1].y);

  let i = 0;
  while (i < n - 2 && t > pts[i + 1].x) i++;
  const dx = pts[i + 1].x - pts[i].x;
  if (dx < 1e-6) return clamp01(pts[i].y);

  if (n === 2) {
    const u = (t - pts[0].x) / dx;
    return clamp01(pts[0].y + u * (pts[1].y - pts[0].y));
  }

  const d = new Float64Array(n - 1);
  for (let k = 0; k < n - 1; k++) {
    const h = pts[k + 1].x - pts[k].x;
    d[k] = h > 1e-6 ? (pts[k + 1].y - pts[k].y) / h : 0;
  }
  const m = new Float64Array(n);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let k = 1; k < n - 1; k++) {
    m[k] = d[k - 1] * d[k] <= 0 ? 0 : (d[k - 1] + d[k]) * 0.5;
  }
  for (let k = 0; k < n - 1; k++) {
    if (Math.abs(d[k]) < 1e-6) {
      m[k] = 0;
      m[k + 1] = 0;
    } else {
      const a = m[k] / d[k];
      const b = m[k + 1] / d[k];
      const s = a * a + b * b;
      if (s > 9) {
        const tau = 3 / Math.sqrt(s);
        m[k] = tau * a * d[k];
        m[k + 1] = tau * b * d[k];
      }
    }
  }
  const u = (t - pts[i].x) / dx;
  const u2 = u * u;
  const u3 = u2 * u;
  const y = (2 * u3 - 3 * u2 + 1) * pts[i].y
    + (u3 - 2 * u2 + u) * dx * m[i]
    + (-2 * u3 + 3 * u2) * pts[i + 1].y
    + (u3 - u2) * dx * m[i + 1];
  return clamp01(y);
}

/** Build { r, g, b } Uint8Array(256) tables, or null when the grade is neutral. */
export function buildColorGradeLuts(state) {
  if (isColorGradeNeutral(state)) return null;
  const lift = wheelToRgb(state.wheels.lift);
  const gamma = wheelToRgb(state.wheels.gamma);
  const gain = wheelToRgb(state.wheels.gain);
  const master = state.curves.master;
  const chCurves = [state.curves.r, state.curves.g, state.curves.b];
  const out = [new Uint8Array(256), new Uint8Array(256), new Uint8Array(256)];
  for (let c = 0; c < 3; c++) {
    const exp = Math.pow(2, -gamma[c] * 1.6);
    const table = out[c];
    for (let i = 0; i < 256; i++) {
      let v = i / 255;
      v = v + lift[c] * (1 - v);
      v = v * (1 + gain[c]);
      v = clamp01(v);
      v = Math.pow(v, exp);
      v = evalCurve(master, v);
      v = evalCurve(chCurves[c], v);
      table[i] = Math.round(clamp01(v) * 255);
    }
  }
  return { r: out[0], g: out[1], b: out[2] };
}

/** Apply compiled 1D RGB LUTs in place to an ImageData pixel buffer. */
export function applyColorGradeLuts(pixels, luts) {
  if (!luts) return pixels;
  const { r, g, b } = luts;
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = r[pixels[i]];
    pixels[i + 1] = g[pixels[i + 1]];
    pixels[i + 2] = b[pixels[i + 2]];
  }
  return pixels;
}
