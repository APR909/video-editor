// DSP voice emphasis & noise reduction (high-pass rumble cut, speech-band boost,
// low-pass hiss cut, and soft RMS downward expander). Pure JS, no external dependencies.
// Note: this is classic DSP filtering/gating, not AI/ML source separation.

export function clampStrength(value, fallback = 0.7) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
}

export function voiceFilterParams(enabled, strength = 0.7) {
  const s = enabled ? clampStrength(strength, 0.7) : 0;
  if (s <= 0) {
    return { active: false, highpassHz: 20, peakHz: 2000, peakGainDb: 0, peakQ: 0.9, lowpassHz: 20000, gateThreshold: 0, gateFloor: 1 };
  }
  return {
    active: true,
    highpassHz: 80 + 100 * s,       // 80..180 Hz rumble / mains hum cut
    peakHz: 2000,                   // speech intelligibility band
    peakGainDb: 4.5 * s,            // 0..+4.5 dB presence boost
    peakQ: 0.9,
    lowpassHz: 9500 - 5000 * s,     // 9500..4500 Hz hiss roll-off
    gateThreshold: 0.015 + 0.04 * s,// soft noise-floor threshold
    gateFloor: 1 - 0.85 * s,        // attenuation floor for quiet noise
  };
}

/** Compute RBJ Audio EQ Cookbook biquad coefficients normalized by a0. */
function biquadCoeffs(type, freq, sampleRate, q = 0.7071, gainDb = 0) {
  const f = Math.max(10, Math.min(sampleRate * 0.45, freq));
  const w0 = (2 * Math.PI * f) / sampleRate;
  const cos = Math.cos(w0);
  const sin = Math.sin(w0);
  const alpha = sin / (2 * Math.max(0.1, q));
  let b0, b1, b2, a0, a1, a2;
  if (type === "highpass") {
    b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = (1 + cos) / 2;
    a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
  } else if (type === "lowpass") {
    b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = (1 - cos) / 2;
    a0 = 1 + alpha; a1 = -2 * cos; a2 = 1 - alpha;
  } else {
    const A = Math.pow(10, gainDb / 40);
    b0 = 1 + alpha * A; b1 = -2 * cos; b2 = 1 - alpha * A;
    a0 = 1 + alpha / A; a1 = -2 * cos; a2 = 1 - alpha / A;
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}

function runBiquad(data, c) {
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < data.length; i++) {
    const x0 = data[i];
    const y0 = c.b0 * x0 + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    x2 = x1; x1 = x0;
    y2 = y1; y1 = y0;
    data[i] = y0;
  }
}

/**
 * Process planar Float32Array[] audio channels in place with DSP voice isolation.
 * Safe no-op when strength <= 0.
 */
export function processVoiceIsolation(channels, sampleRate, strength = 0.7) {
  const p = voiceFilterParams(true, strength);
  if (!p.active || !channels?.length || !channels[0]?.length) return channels;
  const hp = biquadCoeffs("highpass", p.highpassHz, sampleRate, 0.7071);
  const pk = biquadCoeffs("peaking", p.peakHz, sampleRate, p.peakQ, p.peakGainDb);
  const lp = biquadCoeffs("lowpass", p.lowpassHz, sampleRate, 0.7071);
  for (const ch of channels) {
    runBiquad(ch, hp);
    runBiquad(ch, pk);
    runBiquad(ch, lp);
  }
  // Smooth downward expander / soft noise gate driven by linked multi-channel envelope.
  const len = channels[0].length;
  const envAttack = Math.exp(-1 / (sampleRate * 0.006));
  const envRelease = Math.exp(-1 / (sampleRate * 0.08));
  const gainSmooth = Math.exp(-1 / (sampleRate * 0.015));
  let env = 0;
  let gain = 1;
  for (let i = 0; i < len; i++) {
    let peak = 0;
    for (let c = 0; c < channels.length; c++) {
      const a = Math.abs(channels[c][i]);
      if (a > peak) peak = a;
    }
    const coeff = peak > env ? envAttack : envRelease;
    env = coeff * env + (1 - coeff) * peak;
    const ratio = p.gateThreshold > 0 ? Math.min(1, env / p.gateThreshold) : 1;
    const target = p.gateFloor + (1 - p.gateFloor) * ratio * ratio;
    gain = gainSmooth * gain + (1 - gainSmooth) * target;
    for (let c = 0; c < channels.length; c++) {
      const v = channels[c][i] * gain;
      channels[c][i] = v < -1 ? -1 : v > 1 ? 1 : v;
    }
  }
  return channels;
}

// Lazy live-preview Web Audio chain cache: HTMLMediaElement -> { ctx, hp, pk, lp }
let sharedCtx = null;
const chains = new WeakMap();

function getAudioContext() {
  if (!sharedCtx) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    sharedCtx = new AudioCtx();
  }
  if (sharedCtx.state === "suspended") sharedCtx.resume().catch(() => {});
  return sharedCtx;
}

/**
 * Apply or bypass live Web Audio voice-isolation filters on a media element.
 * Only attaches MediaElementAudioSourceNode once isolation is turned on.
 */
export function syncMediaVoiceFilter(mediaEl, enabled, strength = 0.7) {
  if (!mediaEl) return;
  let chain = chains.get(mediaEl);
  if (!chain && !enabled) return;
  if (!chain) {
    const ctx = getAudioContext();
    if (!ctx) return;
    try {
      const src = ctx.createMediaElementSource(mediaEl);
      const hp = ctx.createBiquadFilter(); hp.type = "highpass"; hp.Q.value = 0.7071;
      const pk = ctx.createBiquadFilter(); pk.type = "peaking"; pk.Q.value = 0.9;
      const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.Q.value = 0.7071;
      const gate = ctx.createScriptProcessor(1024, 2, 2);
      gate.onaudioprocess = (e) => runGate(chain, e.inputBuffer, e.outputBuffer);
      src.connect(hp); hp.connect(pk); pk.connect(lp); lp.connect(gate); gate.connect(ctx.destination);
      chain = { ctx, hp, pk, lp, gate, env: 0, gain: 1, threshold: 0, floor: 1 };
      chains.set(mediaEl, chain);
    } catch {
      return;
    }
  }
  // Once a chain exists the element only sounds through the context, even when voice is off.
  if (chain.ctx.state === "suspended") chain.ctx.resume().catch(() => {});
  const p = voiceFilterParams(enabled, strength);
  chain.threshold = p.gateThreshold;
  chain.floor = p.gateFloor;
  const now = chain.ctx.currentTime;
  chain.hp.frequency.setTargetAtTime(p.highpassHz, now, 0.015);
  chain.pk.frequency.setTargetAtTime(p.peakHz, now, 0.015);
  chain.pk.gain.setTargetAtTime(p.peakGainDb, now, 0.015);
  chain.lp.frequency.setTargetAtTime(p.lowpassHz, now, 0.015);
}

// Same linked downward expander as processVoiceIsolation, run live in preview.
function runGate(chain, input, output) {
  const sr = chain.ctx.sampleRate;
  const envAttack = Math.exp(-1 / (sr * 0.006));
  const envRelease = Math.exp(-1 / (sr * 0.08));
  const gainSmooth = Math.exp(-1 / (sr * 0.015));
  const n = output.length;
  const ins = [];
  for (let c = 0; c < input.numberOfChannels; c++) ins.push(input.getChannelData(c));
  for (let i = 0; i < n; i++) {
    let peak = 0;
    for (const src of ins) { const a = Math.abs(src[i]); if (a > peak) peak = a; }
    const coeff = peak > chain.env ? envAttack : envRelease;
    chain.env = coeff * chain.env + (1 - coeff) * peak;
    const ratio = chain.threshold > 0 ? Math.min(1, chain.env / chain.threshold) : 1;
    const target = chain.floor + (1 - chain.floor) * ratio * ratio;
    chain.gain = gainSmooth * chain.gain + (1 - gainSmooth) * target;
    for (let c = 0; c < output.numberOfChannels; c++) {
      const src = ins[Math.min(c, ins.length - 1)];
      const val = (src ? src[i] : 0) * chain.gain;
      output.getChannelData(c)[i] = val < -1 ? -1 : val > 1 ? 1 : val;
    }
  }
}
