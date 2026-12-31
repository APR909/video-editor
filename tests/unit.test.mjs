import { defaultOverlayTransform, overlayClipLength, clampOverlayTrim, overlayTimelineDuration, activeOverlaysAt } from "../js/videotracks.js";
import { processVoiceIsolation, voiceFilterParams } from "../js/voice.js";
import assert from "node:assert/strict";
import { STRINGS, translate } from "../js/i18n.js";
import { isAudioFile, audioTrackClipGain, trackGain, clampAudioTrim, mixAudioClips } from "../js/audiotrack.js";
import { defaultColorGrade, isColorGradeNeutral, evalCurve, buildColorGradeLuts, applyColorGradeLuts } from "../js/colorgrade.js";
import { buildAvi, estimateFps, resampleFrames } from "../js/avi.js";
import {
  clampTrim,
  clampAllTransitions,
  clampTransitionOut,
  maxTransitionDuration,
  incomingFadeDuration,
  playbackStartAfterFade,
  escapeHtml,
  resolveLang,
  clipLength,
  clipSpeed,
  splitClipAtSourceTime,
  audioFadeGain,
  clampTransform,
  videoFadeAlpha,
  clampTransitionType,
  clampHue,
  peaksFromSamples,
  clampOverlaySize,
} from "../js/logic.js";
import { parseCube, applyLut, parseEffectPreset, lumaFromPixels, lumaBlend, FormatError } from "../js/customfx.js";

const results = [];
function check(name, fn) {
  try {
    fn();
    results.push({ name, passed: true });
  } catch (error) {
    results.push({ name, passed: false, error: String(error.message || error) });
  }
}

check("clampTrim keeps a valid window inside the clip duration", () => {
  assert.deepEqual(clampTrim(10, 1, 8), { trimStart: 1, trimEnd: 8 });
  const tooWide = clampTrim(5, -2, 99);
  assert.equal(tooWide.trimStart, 0);
  assert.equal(tooWide.trimEnd, 5);
  const inverted = clampTrim(4, 3.95, 3.2);
  assert.ok(inverted.trimEnd - inverted.trimStart >= 0.1 - 1e-9);
  assert.ok(inverted.trimStart >= 0);
  assert.ok(inverted.trimEnd <= 4);
});

check("fade duration cannot exceed half of either neighbouring clip or 2 seconds", () => {
  const a = { trimStart: 0, trimEnd: 6, transitionOut: 5 };
  const b = { trimStart: 0, trimEnd: 1.2, transitionOut: 0 };
  assert.equal(maxTransitionDuration(a, b), 0.6);
  assert.equal(clampTransitionOut(a, b), 0.6);
  assert.equal(maxTransitionDuration(a, null), 0);
});

check("re-clamping after trim or reorder clears a fade on the last clip", () => {
  const clips = [
    { trimStart: 0, trimEnd: 4, transitionOut: 1.5 },
    { trimStart: 0, trimEnd: 4, transitionOut: 1.2 },
  ];
  clampAllTransitions(clips);
  assert.equal(clips[0].transitionOut, 1.5);
  assert.equal(clips[1].transitionOut, 0);

  clips[0].trimEnd = 1.4;
  clampAllTransitions(clips);
  assert.equal(clips[0].transitionOut, 0.7);

  clips.reverse();
  clampAllTransitions(clips);
  assert.equal(clips[1].transitionOut, 0);
});

check("playback after a crossfade starts past the incoming overlap", () => {
  const clips = [
    { trimStart: 0, trimEnd: 5, transitionOut: 1.2 },
    { trimStart: 0.5, trimEnd: 4.5, transitionOut: 0 },
  ];
  const fade = incomingFadeDuration(clips, 1);
  assert.equal(fade, 1.2);
  assert.equal(playbackStartAfterFade(clips[1], fade), 1.7);
  assert.equal(playbackStartAfterFade(clips[1], 99), clips[1].trimEnd);
  assert.equal(playbackStartAfterFade(clips[0], 0), 0);
});

check("escapeHtml neutralises markup in file names and overlay text", () => {
  assert.equal(
    escapeHtml(`<img src=x onerror=alert(1)>"'&`),
    "&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;"
  );
  assert.equal(escapeHtml(""), "");
});

check("language priority is query, then storage, then navigator", () => {
  assert.equal(resolveLang({ search: "?lang=en", stored: "es", navigatorLanguage: "es-ES" }), "en");
  assert.equal(resolveLang({ search: "?lang=es", stored: "en", navigatorLanguage: "en-GB" }), "es");
  assert.equal(resolveLang({ search: "", stored: "en", navigatorLanguage: "es-ES" }), "en");
  assert.equal(resolveLang({ search: "", stored: null, navigatorLanguage: "en-GB" }), "en");
  assert.equal(resolveLang({ search: "", stored: null, navigatorLanguage: "en" }), "en");
  assert.equal(resolveLang({ search: "", stored: null, navigatorLanguage: "es-ES" }), "es");
  assert.equal(resolveLang({ search: "", stored: null, navigatorLanguage: "fr-FR" }), "es");
  assert.equal(resolveLang({ search: "?lang=de", stored: "nope", navigatorLanguage: "pt-BR" }), "es");
});

check("speed shortens timeline length and split keeps both halves usable", () => {
  const clip = { id: 1, trimStart: 0, trimEnd: 4, speed: 2, transitionOut: 0.4, transform: { scale: 1 } };
  assert.equal(clipSpeed(clip), 2);
  assert.equal(clipLength(clip), 2);
  const split = splitClipAtSourceTime(clip, 1.5, 2);
  assert.ok(split);
  assert.equal(split.left.trimEnd, 1.5);
  assert.equal(split.left.transitionOut, 0);
  assert.equal(split.right.trimStart, 1.5);
  assert.equal(split.right.id, 2);
  assert.equal(split.right.transitionOut, 0.4);
  assert.equal(splitClipAtSourceTime(clip, 0.02, 3), null);
});

check("audio fades ramp at the clip edges and transforms stay in range", () => {
  const clip = { trimStart: 0, trimEnd: 4, speed: 1, fadeIn: 1, fadeOut: 1 };
  assert.equal(audioFadeGain(clip, 0), 0);
  assert.ok(Math.abs(audioFadeGain(clip, 0.5) - 0.5) < 1e-9);
  assert.equal(audioFadeGain(clip, 2), 1);
  assert.ok(Math.abs(audioFadeGain(clip, 3.5) - 0.5) < 1e-9);
  const transform = clampTransform({ scale: 9, x: 2, cropL: 0.8, cropR: 0.8 });
  assert.equal(transform.scale, 3);
  assert.equal(transform.x, 0.5);
  assert.ok(transform.cropL + transform.cropR <= 0.9 + 1e-9);
});

check("video fades and transition types stay within valid ranges", () => {
  const clip = { trimStart: 0, trimEnd: 4, speed: 1, videoFadeIn: 1, videoFadeOut: 1 };
  assert.equal(videoFadeAlpha(clip, 0), 0);
  assert.ok(Math.abs(videoFadeAlpha(clip, 0.5) - 0.5) < 1e-9);
  assert.equal(videoFadeAlpha(clip, 2), 1);
  assert.equal(clampTransitionType("wipe"), "wipe");
  assert.equal(clampTransitionType("spin"), "dissolve");
  assert.equal(clampHue(240), 180);
});

check("waveform peaks keep the loudest sample in each bucket", () => {
  const peaks = peaksFromSamples([0, 0.2, -0.8, 0.1, 0.4, -0.3], 3);
  assert.equal(peaks.length, 3);
  assert.ok(Math.abs(peaks[0] - 0.2) < 1e-9);
  assert.ok(Math.abs(peaks[1] - 0.8) < 1e-9);
  assert.ok(Math.abs(peaks[2] - 0.4) < 1e-9);
  assert.deepEqual(peaksFromSamples([], 4), [0, 0, 0, 0]);
});

check("overlay size stays between half and two and a half times", () => {
  assert.equal(clampOverlaySize(1), 1);
  assert.equal(clampOverlaySize(0.1), 0.5);
  assert.equal(clampOverlaySize(9), 2.5);
  assert.equal(clampOverlaySize("nope"), 1);
});

check("Spanish and English dictionaries share the same keys", () => {
  const esKeys = Object.keys(STRINGS.es).sort();
  const enKeys = Object.keys(STRINGS.en).sort();
  assert.deepEqual(enKeys, esKeys);
  for (const key of esKeys) {
    assert.ok(STRINGS.es[key], `missing Spanish string for ${key}`);
    assert.ok(STRINGS.en[key], `missing English string for ${key}`);
  }
  assert.equal(translate("es", "export.cancelled"), "Exportación cancelada");
  assert.equal(translate("en", "export.cancelled"), "Export cancelled");
  assert.equal(translate("en", "import.readError", { name: "clip.mp4" }), 'Could not read "clip.mp4". Try another file.');
});

function identityCube(n = 2) {
  const lines = [`LUT_3D_SIZE ${n}`];
  for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) {
    lines.push(`${r / (n - 1)} ${g / (n - 1)} ${b / (n - 1)}`);
  }
  return lines.join("\n");
}

check("cube parser reads 3D and 1D LUTs and rejects malformed files", () => {
  const lut = parseCube("# comment\nTITLE \"Hola\"\n" + identityCube(2));
  assert.equal(lut.kind, "3d");
  assert.equal(lut.size, 2);
  assert.equal(lut.title, "Hola");
  assert.equal(lut.data.length, 24);
  const oneD = parseCube("LUT_1D_SIZE 3\n0 0 0\n0.5 0.5 0.5\n1 1 1\n");
  assert.equal(oneD.kind, "1d");
  const code = (text) => { try { parseCube(text); return "ok"; } catch (e) { return e instanceof FormatError ? e.code : "other"; } };
  assert.equal(code(""), "cube.empty");
  assert.equal(code("0 0 0"), "cube.noSize");
  assert.equal(code("LUT_3D_SIZE 2\n0 0 0"), "cube.badCount");
  assert.equal(code("LUT_3D_SIZE 2\n" + "0 0 0\n".repeat(7) + "a b c"), "cube.unknownKeyword");
  assert.equal(code("LUT_3D_SIZE 500\n"), "cube.badSize");
  assert.equal(code("LUT_3D_SIZE 2\nLUT_1D_SIZE 2\n"), "cube.badSize");
});

check("identity LUT keeps pixels, invert LUT flips them, intensity mixes", () => {
  const px = () => new Uint8ClampedArray([10, 120, 250, 255, 0, 0, 0, 255]);
  const id = px();
  applyLut(id, parseCube(identityCube(2)), 1);
  assert.deepEqual([...id], [10, 120, 250, 255, 0, 0, 0, 255]);
  const invertLines = ["LUT_3D_SIZE 2"];
  for (let b = 0; b < 2; b++) for (let g = 0; g < 2; g++) for (let r = 0; r < 2; r++) invertLines.push(`${1 - r} ${1 - g} ${1 - b}`);
  const inv = px();
  applyLut(inv, parseCube(invertLines.join("\n")), 1);
  assert.deepEqual([...inv], [245, 135, 5, 255, 255, 255, 255, 255]);
  const half = px();
  applyLut(half, parseCube(invertLines.join("\n")), 0.5);
  assert.equal(half[0], Math.round(10 + (245 - 10) * 0.5));
  assert.equal(half[3], 255);
});

check("effect preset JSON is validated and never treated as code", () => {
  assert.deepEqual(parseEffectPreset('{"format":"video-editor-effect","name":"Grano","type":"grain","intensity":0.8}'), { name: "Grano", type: "grain", intensity: 0.8 });
  const code = (text) => { try { parseEffectPreset(text); return "ok"; } catch (e) { return e.code; } };
  assert.equal(code("not json"), "effect.badJson");
  assert.equal(code('{"name":"x","type":"blur"}'), "effect.badFormat");
  assert.equal(code('{"format":"video-editor-effect","name":"x","type":"eval"}'), "effect.badType");
  assert.equal(code('{"format":"video-editor-effect","type":"blur"}'), "effect.noName");
  assert.equal(code('{"format":"video-editor-effect","name":"x","type":"blur","intensity":"abc"}'), "effect.badIntensity");
  assert.equal(parseEffectPreset('{"format":"video-editor-effect","name":"x","type":"blur","intensity":4}').intensity, 1);
});

check("luma transition reveals the next clip from dark mask areas first", () => {
  const mask = { width: 2, height: 1, luma: lumaFromPixels(new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255])) };
  assert.ok(mask.luma[0] < 0.01 && mask.luma[1] > 0.99);
  const frame = (v) => ({ width: 2, height: 1, data: new Uint8ClampedArray([v, v, v, 255, v, v, v, 255]) });
  const start = lumaBlend(frame(200), frame(20), mask, 0);
  assert.equal(start.data[0], 200);
  const mid = lumaBlend(frame(200), frame(20), mask, 0.5);
  assert.ok(mid.data[0] < 60, "dark half should already show next clip");
  assert.ok(mid.data[4] > 160, "bright half should still show current clip");
  const end = lumaBlend(frame(200), frame(20), mask, 1);
  assert.equal(end.data[0], 20);
  assert.equal(end.data[4], 20);
});

check("AVI muxer writes a RIFF/AVI container with MJPEG video and PCM audio", () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9, 0x00]); // odd size checks chunk padding
  const frames = [jpeg, jpeg, jpeg, jpeg];
  const audio = new Int16Array(2 * 44100 * 4 / 25);
  const avi = buildAvi({ width: 320, height: 240, fps: 25, frames, audio, sampleRate: 44100, channels: 2 });
  const text = (at, n) => String.fromCharCode(...avi.subarray(at, at + n));
  const view = new DataView(avi.buffer);
  assert.equal(text(0, 4), "RIFF");
  assert.equal(text(8, 4), "AVI ");
  assert.equal(view.getUint32(4, true), avi.length - 8);
  const all = String.fromCharCode(...avi);
  for (const tag of ["hdrl", "avih", "vids", "MJPG", "auds", "movi", "00dc", "01wb", "idx1"]) assert.ok(all.includes(tag), tag);
  assert.equal(all.split("00dc").length - 1, 4 + 4); // movi chunks + idx1 entries
  assert.equal(view.getUint32(32 + 16, true), 4); // avih dwTotalFrames
});

check("AVI frame helpers estimate fps and resample to constant frame rate", () => {
  assert.equal(estimateFps([0, 0.04, 0.08, 0.12]), 25);
  assert.equal(estimateFps([0]), 30);
  const frames = [{ time: 0, data: "a" }, { time: 0.5, data: "b" }, { time: 1, data: "c" }];
  assert.deepEqual(resampleFrames(frames, 4, 1.5), ["a", "a", "b", "b", "c", "c"]);
});

check("audio track helpers detect audio files, fades and trims", () => {
  assert.equal(isAudioFile({ name: "song.MP3", type: "" }), true);
  assert.equal(isAudioFile({ name: "voice.m4a", type: "audio/mp4" }), true);
  assert.equal(isAudioFile({ name: "clip.mp4", type: "video/mp4" }), false);
  const clip = { start: 1, trimStart: 0, trimEnd: 4, volume: 1, fadeIn: 1, fadeOut: 1 };
  assert.equal(audioTrackClipGain(clip, 0.5), 0);
  assert.equal(audioTrackClipGain(clip, 1), 0);
  assert.ok(Math.abs(audioTrackClipGain(clip, 1.5) - 0.5) < 1e-9);
  assert.equal(audioTrackClipGain(clip, 3), 1);
  assert.ok(Math.abs(audioTrackClipGain(clip, 4.5) - 0.5) < 1e-9);
  assert.equal(audioTrackClipGain(clip, 5), 0);
  assert.equal(trackGain({ volume: 0.5, muted: false }), 0.5);
  assert.equal(trackGain({ volume: 0.5, muted: true }), 0);
  assert.deepEqual(clampAudioTrim(3, -1, 9), { trimStart: 0, trimEnd: 3 });
});

check("A2 clips mix into the output at their timeline position and are cut at the end", () => {
  const sr = 100;
  const tone = new Float32Array(sr * 2).fill(0.5);
  const buffer = { sampleRate: sr, length: tone.length, channels: [tone] };
  const output = [new Float32Array(sr * 3)];
  mixAudioClips(output, sr, [{ start: 1, trimStart: 0, trimEnd: 2, volume: 1, fadeIn: 0, fadeOut: 0, buffer }], 1);
  assert.equal(output[0][50], 0);
  assert.equal(output[0][150], 0.5);
  assert.equal(output[0][290], 0.5);
  const cut = [new Float32Array(sr * 2)];
  mixAudioClips(cut, sr, [{ start: 1.5, trimStart: 0, trimEnd: 2, volume: 1, fadeIn: 0, fadeOut: 0, buffer }], 1);
  assert.equal(cut[0].length, sr * 2);
  assert.equal(cut[0][199], 0.5);
  const muted = [new Float32Array(sr * 3)];
  mixAudioClips(muted, sr, [{ start: 0, trimStart: 0, trimEnd: 2, volume: 1, fadeIn: 0, fadeOut: 0, buffer }], 0);
  assert.ok(muted[0].every((v) => v === 0));
});

check("color wheels and curves skip work when neutral and shift channels when edited", () => {
  const neutral = defaultColorGrade();
  assert.equal(isColorGradeNeutral(neutral), true);
  assert.equal(buildColorGradeLuts(neutral), null);

  const warm = defaultColorGrade();
  warm.wheels.gain = { x: 0.8, y: 0, luma: 0 };
  const luts = buildColorGradeLuts(warm);
  assert.ok(luts);
  const px = new Uint8ClampedArray([128, 128, 128, 255]);
  applyColorGradeLuts(px, luts);
  assert.ok(px[0] > px[1] && px[0] > px[2], "red channel should rise on +x gain wheel");

  const curved = defaultColorGrade();
  curved.curves.master = [{ x: 0, y: 0 }, { x: 0.5, y: 0.8 }, { x: 1, y: 1 }];
  assert.ok(evalCurve(curved.curves.master, 0.5) > 0.78);
  const cLuts = buildColorGradeLuts(curved);
  assert.ok(cLuts.r[128] > 180 && cLuts.g[128] > 180 && cLuts.b[128] > 180);
});


check("voice isolation DSP cuts low rumble and high hiss while preserving speech band", () => {
  const sr = 44100;
  const n = sr;
  const rms = (arr) => {
    let s = 0;
    for (let i = Math.floor(arr.length * 0.2); i < arr.length; i++) s += arr[i] * arr[i];
    return Math.sqrt(s / (arr.length * 0.8));
  };
  const sine = (hz, amp = 0.5) => {
    const a = new Float32Array(n);
    for (let i = 0; i < n; i++) a[i] = amp * Math.sin((2 * Math.PI * hz * i) / sr);
    return a;
  };
  const hum = sine(50, 0.5);
  const voice = sine(1000, 0.5);
  const hiss = sine(12000, 0.5);
  const quietNoise = sine(1000, 0.01);
  const humBefore = rms(hum), voiceBefore = rms(voice), hissBefore = rms(hiss), quietBefore = rms(quietNoise);
  processVoiceIsolation([hum], sr, 0.9);
  processVoiceIsolation([voice], sr, 0.9);
  processVoiceIsolation([hiss], sr, 0.9);
  processVoiceIsolation([quietNoise], sr, 0.9);
  assert.ok(rms(hum) < humBefore * 0.35, "50 Hz rumble should drop sharply");
  assert.ok(rms(hiss) < hissBefore * 0.35, "12 kHz hiss should drop sharply");
  assert.ok(rms(voice) > voiceBefore * 0.85, "1 kHz speech band should remain strong");
  assert.ok(rms(quietNoise) < quietBefore * 0.45, "quiet noise floor should be gated");
  assert.equal(voiceFilterParams(false, 1).active, false);
});


check("overlay video track helpers order V2-V4 bottom-to-top and extend timeline duration", () => {
  const tf = defaultOverlayTransform();
  assert.equal(tf.scale, 0.5);
  const ovs = [
    { id: 1, track: 4, start: 1, trimStart: 0, trimEnd: 3 },
    { id: 2, track: 2, start: 0.5, trimStart: 0, trimEnd: 2.5 },
    { id: 3, track: 3, start: 1.5, trimStart: 0.5, trimEnd: 4.5 },
  ];
  assert.equal(overlayClipLength(ovs[2]), 4);
  assert.equal(overlayTimelineDuration(ovs, 4), 5.5);
  assert.equal(overlayTimelineDuration(ovs, 2), 3);
  const at2 = activeOverlaysAt(ovs, 2, 4);
  assert.deepEqual(at2.map((x) => x.clip.track), [2, 3, 4]);
  assert.equal(at2[1].localTime, 1);
  assert.deepEqual(clampOverlayTrim(5, 4.98, 2), { trimStart: 4.95, trimEnd: 5 });
});


import { detectSilentRegions, applySilenceCutsToClip } from "../js/silence.js";
import {
  TOOL_DEFINITIONS, validateToolCall, dispatchToolCalls, callChatCompletions, normalizeBaseUrl,
} from "../js/assistant.js";

async function checkAsync(name, fn) {
  try {
    await fn();
    results.push({ name, passed: true });
  } catch (error) {
    results.push({ name, passed: false, error: String(error.message || error) });
  }
}

check("detectSilentRegions finds long silences, ignores short pauses and applies padding", () => {
  const sr = 1000; // 1 kHz synthetic signal: 4.5s total
  // [0..1.0] tone, [1.0..1.2] short pause (0.2s < 0.4s), [1.2..2.0] tone, [2.0..3.5] silence (1.5s), [3.5..4.5] tone
  const samples = new Float32Array(Math.round(4.5 * sr));
  const fillTone = (s0, s1) => {
    for (let i = Math.round(s0 * sr); i < Math.round(s1 * sr); i++) {
      samples[i] = 0.5 * Math.sin((2 * Math.PI * 100 * i) / sr);
    }
  };
  fillTone(0, 1.0);
  fillTone(1.2, 2.0);
  fillTone(3.5, 4.5);

  const res = detectSilentRegions(samples, sr, { thresholdDb: -35, minDuration: 0.4, padding: 0.06 });
  assert.equal(res.silences.length, 1);
  assert.ok(res.silences[0].start >= 2.04 && res.silences[0].start <= 2.12, "start with padding");
  assert.ok(res.silences[0].end >= 3.38 && res.silences[0].end <= 3.48, "end with padding");
  assert.equal(res.keptSegments.length, 2);
  assert.ok(res.totalRemoved > 1.2 && res.totalRemoved < 1.5);

  // applySilenceCutsToClip splits the clip into 2 sub-clips and clears internal transition
  let nextId = 10;
  const clip = { id: 1, mediaId: 1, duration: 4.5, trimStart: 0, trimEnd: 4.5, speed: 1, volume: 1, muted: false, transitionOut: 0.5, effects: [{ id: 1, type: "grain", intensity: 0.4 }] };
  const subs = applySilenceCutsToClip(clip, res.keptSegments, () => nextId++);
  assert.equal(subs.length, 2);
  assert.equal(subs[0].id, 1);
  assert.equal(subs[1].id, 10);
  assert.equal(subs[0].transitionOut, 0);
  assert.equal(subs[1].transitionOut, 0.5);
  assert.equal(subs[1].effects.length, 1);
});

check("validateToolCall accepts valid tool calls and rejects bad args without throwing", () => {
  assert.ok(TOOL_DEFINITIONS.length >= 10);
  assert.equal(normalizeBaseUrl("http://localhost:11434/v1///"), "http://localhost:11434/v1");
  assert.equal(normalizeBaseUrl("ftp://bad"), "");

  const okTitle = validateToolCall("add_title", JSON.stringify({ text: "Hola", start: 0, end: 2.5, position: "top", color: "#ff0000" }));
  assert.equal(okTitle.ok, true);
  assert.equal(okTitle.args.text, "Hola");

  const okColor = validateToolCall("adjust_color", { contrastDelta: 20, brightness: 110 });
  assert.equal(okColor.ok, true);

  const okTrack = validateToolCall("set_track_audio", { track: "a2", volume: 0.5, muted: false });
  assert.equal(okTrack.ok, true);

  assert.equal(validateToolCall("add_title", "{not-json").ok, false);
  assert.equal(validateToolCall("unknown_tool", {}).ok, false);
  assert.equal(validateToolCall("split_clip", { time: -1 }).ok, false);
  assert.equal(validateToolCall("set_track_audio", { track: "a9", volume: 0.5 }).ok, false);
  assert.equal(validateToolCall("set_track_audio", { track: "a2", volume: 5 }).ok, false);
  assert.equal(validateToolCall("add_title", { text: "Hi", color: "red" }).ok, false);
  assert.equal(validateToolCall("remove_silences", { thresholdDb: 10 }).ok, false);
});

await checkAsync("dispatchToolCalls executes valid handlers, rejects invalid args and tracks mutations", async () => {
  const calls = [
    { id: "c1", function: { name: "add_title", arguments: JSON.stringify({ text: "Hola" }) } },
    { id: "c2", function: { name: "split_clip", arguments: JSON.stringify({ time: -5 }) } },
    { id: "c3", function: { name: "seek", arguments: JSON.stringify({ time: 1.5 }) } },
  ];
  const seen = [];
  const { results: out, anyMutated } = await dispatchToolCalls(calls, {
    add_title: async (args) => { seen.push(args.text); return { ok: true, mutated: true, summary: "added" }; },
    seek: async (args) => ({ ok: true, mutated: false, summary: "seek " + args.time }),
  });
  assert.equal(anyMutated, true);
  assert.deepEqual(seen, ["Hola"]);
  assert.equal(out[0].ok, true);
  assert.equal(out[1].ok, false);
  assert.equal(out[2].ok, true);
  assert.equal(out[2].mutated, false);
});


await checkAsync("adjust_color rejects absolute and delta values for the same property", async () => {
  let applied = 0;
  const handlers = { adjust_color: async () => { applied++; return { ok: true, mutated: true, summary: "applied" }; } };
  for (const [key, absolute] of [["brightness", 100], ["contrast", 100], ["saturate", 0]]) {
    const delta = key + "Delta";
    const args = { [key]: absolute, [delta]: 0 };
    const v = validateToolCall("adjust_color", args);
    assert.equal(v.ok, false);
    assert.ok(v.error.includes(key) && v.error.includes(delta));
    const dispatched = await dispatchToolCalls([
      { id: "conflict", function: { name: "adjust_color", arguments: JSON.stringify(args) } },
    ], handlers);
    assert.equal(dispatched.anyMutated, false);
    assert.equal(dispatched.results[0].ok, false);
    assert.match(dispatched.results[0].error, /Retry/);
    assert.equal(validateToolCall("adjust_color", { [key]: absolute }).ok, true);
    assert.equal(validateToolCall("adjust_color", { [delta]: 10 }).ok, true);
  }
  assert.equal(applied, 0);
  assert.equal(validateToolCall("adjust_color", { contrast: 120, brightnessDelta: 10 }).ok, true);
});

await checkAsync("callChatCompletions handles tool calls, unsupported-tools errors and auth errors", async () => {
  let capturedHeaders = null;
  const okRes = await callChatCompletions({
    baseUrl: "https://example.test/v1",
    model: "gpt-4o-mini",
    apiKey: "sk-test",
    messages: [{ role: "user", content: "hi" }],
    fetchImpl: async (_url, init) => {
      capturedHeaders = init.headers;
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          choices: [{ message: { role: "assistant", content: "", tool_calls: [{ id: "1", function: { name: "seek", arguments: '{"time":1}' } }] } }],
        }),
      };
    },
  });
  assert.equal(okRes.ok, true);
  assert.equal(capturedHeaders.Authorization, "Bearer sk-test");
  assert.equal(okRes.message.tool_calls.length, 1);

  const noTools = await callChatCompletions({
    baseUrl: "http://localhost:11434/v1",
    model: "tiny",
    messages: [{ role: "user", content: "hi" }],
    fetchImpl: async () => ({
      ok: false,
      status: 400,
      text: async () => JSON.stringify({ error: { message: "registry.ollama.ai/tiny does not support tools" } }),
    }),
  });
  assert.equal(noTools.ok, false);
  assert.equal(noTools.code, "tools_unsupported");

  const authFail = await callChatCompletions({
    baseUrl: "https://example.test/v1",
    model: "gpt-4o-mini",
    messages: [{ role: "user", content: "hi" }],
    fetchImpl: async () => ({ ok: false, status: 401, text: async () => JSON.stringify({ error: { message: "Invalid key" } }) }),
  });
  assert.equal(authFail.ok, false);
  assert.equal(authFail.code, "auth_error");
});


import { applyChromaKey, normalizeChromaKey, CHROMA_DEFAULTS } from "../js/chroma.js";

function pixels(list) {
  const data = new Uint8ClampedArray(list.length * 4);
  list.forEach(([r, g, b, a = 255], i) => { data.set([r, g, b, a], i * 4); });
  return { data, width: list.length, height: 1 };
}
function px(img, i) { return Array.from(img.data.slice(i * 4, i * 4 + 4)); }

check("chroma key defaults key pure green and keep skin and other colors", () => {
  const img = pixels([[0, 255, 0], [224, 172, 140], [200, 40, 40], [30, 60, 200], [255, 255, 255], [10, 10, 10]]);
  applyChromaKey(img, { ...CHROMA_DEFAULTS, enabled: true }, "transparent");
  assert.equal(px(img, 0)[3], 0);
  for (let i = 1; i < 6; i++) assert.equal(px(img, i)[3], 255, "pixel " + i);
  const v1 = pixels([[0, 255, 0], [224, 172, 140]]);
  applyChromaKey(v1, { ...CHROMA_DEFAULTS, enabled: true }, "black");
  assert.deepEqual(px(v1, 0), [0, 0, 0, 255]);
  assert.deepEqual(px(v1, 1).slice(0, 3), [224, 172, 140]);
  assert.equal(px(v1, 1)[3], 255);
});

check("chroma key softness gives a smooth alpha gradient at the edge", () => {
  const key = { enabled: true, color: "#00ff00", similarity: 0.2, softness: 0.3, spill: 0 };
  const samples = [];
  for (let g = 255; g >= 40; g -= 15) samples.push([Math.round((255 - g) * 0.6), g, Math.round((255 - g) * 0.4)]);
  const img = pixels(samples);
  applyChromaKey(img, key, "transparent");
  const alphas = samples.map((_, i) => px(img, i)[3]);
  assert.equal(alphas[0], 0);
  assert.equal(alphas[alphas.length - 1], 255);
  const mid = alphas.filter((a) => a > 0 && a < 255);
  assert.ok(mid.length >= 2, "expected partial alphas, got " + alphas.join(","));
  for (let i = 1; i < alphas.length; i++) assert.ok(alphas[i] >= alphas[i - 1], "alpha should rise: " + alphas.join(","));
  const hard = pixels(samples);
  applyChromaKey(hard, { ...key, softness: 0 }, "transparent");
  const hardAlphas = samples.map((_, i) => px(hard, i)[3]);
  assert.ok(hardAlphas.every((a) => a === 0 || a === 255), "softness 0 is a hard edge: " + hardAlphas.join(","));
});

check("chroma key spill suppression reduces green spill on partly keyed pixels", () => {
  // Yellowish-green edge pixel, partially keyed.
  const edge = [120, 200, 60];
  const base = { enabled: true, color: "#00ff00", similarity: 0.05, softness: 0.6 };
  const off = pixels([edge]);
  applyChromaKey(off, { ...base, spill: 0 }, "transparent");
  const on = pixels([edge]);
  applyChromaKey(on, { ...base, spill: 1 }, "transparent");
  const a = px(off, 0), b = px(on, 0);
  assert.ok(a[3] > 0 && a[3] < 255, "edge should be partial, alpha " + a[3]);
  assert.equal(b[3], a[3]);
  assert.ok(b[1] < a[1] - 10, "green channel should drop: " + a[1] + " -> " + b[1]);
  assert.equal(b[0], a[0]);
  assert.equal(b[2], a[2]);
  const kept = pixels([[224, 172, 140]]);
  applyChromaKey(kept, { ...base, spill: 1 }, "transparent");
  assert.deepEqual(px(kept, 0).slice(0, 3), [224, 172, 140]);
});

check("chroma key settings are normalized and validated", () => {
  assert.deepEqual(normalizeChromaKey(null), CHROMA_DEFAULTS);
  const n = normalizeChromaKey({ enabled: 1, color: "#ABCDEF", similarity: 4, softness: -1, spill: "x" });
  assert.deepEqual(n, { enabled: true, color: "#abcdef", similarity: 1, softness: 0, spill: 0.5 });
  assert.equal(normalizeChromaKey({ color: "green" }).color, "#00ff00");
});

const failures = results.filter((item) => !item.passed);
for (const item of results) console.log((item.passed ? "PASS " : "FAIL ") + item.name);
if (failures.length) {
  console.error(failures.map((item) => item.name + ": " + item.error).join("\n"));
  process.exitCode = 1;
} else {
  console.log(results.length + " unit tests passed.");
}
