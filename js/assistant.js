// Pure AI assistant logic: OpenAI-compatible tool schemas, arg validation, dispatch, and HTTP client.
// No DOM dependencies; unit-tested in Node.

export const ASSISTANT_STORAGE_KEY = "video-editor.ai.settings";

export const PROVIDER_PRESETS = {
  ollama: { label: "Ollama (local)", baseUrl: "http://localhost:11434/v1", model: "llama3.1" },
  openai: { label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  groq: { label: "Groq", baseUrl: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile" },
  openrouter: { label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "openai/gpt-4o-mini" },
};

export const DEFAULT_ASSISTANT_SETTINGS = {
  baseUrl: "http://localhost:11434/v1",
  model: "llama3.1",
  apiKey: "",
};

export function normalizeBaseUrl(raw) {
  const s = String(raw || "").trim().replace(/\/+$/, "");
  if (!s) return "";
  if (!/^https?:\/\//i.test(s)) return "";
  return s;
}

export function isLocalEndpoint(baseUrl) {
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(String(baseUrl || "").trim());
}

export const TOOL_DEFINITIONS = [
  {
    type: "function",
    function: {
      name: "split_clip",
      description: "Split a V1 video clip at a global timeline time in seconds.",
      parameters: {
        type: "object",
        properties: {
          time: { type: "number", description: "Global timeline time in seconds where the split should happen." },
        },
        required: ["time"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "delete_clip",
      description: "Delete a clip from V1, an overlay track (V2-V4), or an audio track (A2-A4). Reference by clipId or 1-based clipNumber on V1.",
      parameters: {
        type: "object",
        properties: {
          track: { type: "string", enum: ["v1", "v2", "v3", "v4", "a2", "a3", "a4"], description: "Track name (defaults to v1)." },
          clipId: { type: "integer", description: "Clip id from the project state." },
          clipNumber: { type: "integer", description: "1-based clip index on V1 (e.g. 2 for 'clip 2')." },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "trim_clip",
      description: "Trim a clip's source start and/or end time in seconds.",
      parameters: {
        type: "object",
        properties: {
          track: { type: "string", enum: ["v1", "v2", "v3", "v4", "a2", "a3", "a4"], description: "Track name (defaults to v1)." },
          clipId: { type: "integer", description: "Clip id from project state." },
          clipNumber: { type: "integer", description: "1-based clip index on V1." },
          trimStart: { type: "number", description: "New source trim start in seconds." },
          trimEnd: { type: "number", description: "New source trim end in seconds." },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "move_clip",
      description: "Reorder a V1 clip to a 1-based position (toIndex), or move an overlay/audio clip to a new start time (seconds) and optional target track.",
      parameters: {
        type: "object",
        properties: {
          track: { type: "string", enum: ["v1", "v2", "v3", "v4", "a2", "a3", "a4"], description: "Current track of the clip (defaults to v1)." },
          clipId: { type: "integer", description: "Clip id from project state." },
          clipNumber: { type: "integer", description: "1-based clip index on V1." },
          toIndex: { type: "integer", description: "New 1-based position on V1 (for V1 clips)." },
          start: { type: "number", description: "New timeline start time in seconds (for V2-V4 or A2-A4 clips)." },
          targetTrack: { type: "string", enum: ["v2", "v3", "v4", "a2", "a3", "a4"], description: "Optional destination track for overlay/audio clips." },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "set_track_audio",
      description: "Set volume (0 to 2, where 1 is 100% and 0.5 is half), mute state, or voice isolation DSP on audio track a1, a2, a3, or a4.",
      parameters: {
        type: "object",
        properties: {
          track: { type: "string", enum: ["a1", "a2", "a3", "a4"], description: "Audio track key." },
          volume: { type: "number", description: "Linear volume from 0 to 2 (1 = 100%, 0.5 = 50%)." },
          muted: { type: "boolean", description: "Mute or unmute the track." },
          voiceIsolation: { type: "boolean", description: "Enable or disable DSP voice emphasis / noise reduction." },
          voiceStrength: { type: "number", description: "Voice DSP strength from 0 to 1." },
        },
        required: ["track"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "set_clip_audio",
      description: "Adjust a V1 clip's volume, mute, playback speed, or audio fades.",
      parameters: {
        type: "object",
        properties: {
          clipId: { type: "integer", description: "V1 clip id." },
          clipNumber: { type: "integer", description: "1-based V1 clip number." },
          volume: { type: "number", description: "Clip volume from 0 to 2." },
          muted: { type: "boolean", description: "Mute or unmute the clip." },
          speed: { type: "number", description: "Playback speed multiplier from 0.25 to 4." },
          fadeIn: { type: "number", description: "Audio fade-in seconds (0 to 5)." },
          fadeOut: { type: "number", description: "Audio fade-out seconds (0 to 5)." },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "add_title",
      description: "Add a text title overlay on the timeline.",
      parameters: {
        type: "object",
        properties: {
          text: { type: "string", description: "Title text to display." },
          start: { type: "number", description: "Start time in seconds (defaults to 0)." },
          end: { type: "number", description: "End time in seconds (defaults to start + 3, clamped to timeline)." },
          position: { type: "string", enum: ["top", "center", "bottom"], description: "Vertical position (defaults to bottom)." },
          color: { type: "string", description: "Hex color like #ffffff." },
          size: { type: "number", description: "Relative size from 0.5 to 2.5 (defaults to 1)." },
        },
        required: ["text"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "edit_title",
      description: "Edit or remove an existing text title overlay by overlayId or 1-based overlayNumber.",
      parameters: {
        type: "object",
        properties: {
          overlayId: { type: "integer", description: "Title overlay id." },
          overlayNumber: { type: "integer", description: "1-based title number." },
          text: { type: "string", description: "New title text." },
          start: { type: "number", description: "New start time in seconds." },
          end: { type: "number", description: "New end time in seconds." },
          position: { type: "string", enum: ["top", "center", "bottom"] },
          color: { type: "string", description: "Hex color like #ffffff." },
          size: { type: "number", description: "Relative size from 0.5 to 2.5." },
          remove: { type: "boolean", description: "Set true to delete the title." },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "adjust_color",
      description: "Adjust global color/filter settings. Supports preset ('none','warm','cool','bw'), absolute values (brightness 50-150, contrast 50-150, saturate 0-200, hue -180..180, temperature -100..100, tint -100..100, vignette 0..100), or relative deltas (brightnessDelta, contrastDelta, saturateDelta). Never send both an absolute value and its delta for the same property.",
      parameters: {
        type: "object",
        properties: {
          preset: { type: "string", enum: ["none", "warm", "cool", "bw"] },
          brightness: { type: "number" },
          contrast: { type: "number" },
          saturate: { type: "number" },
          hue: { type: "number" },
          temperature: { type: "number" },
          tint: { type: "number" },
          vignette: { type: "number" },
          brightnessDelta: { type: "number" },
          contrastDelta: { type: "number" },
          saturateDelta: { type: "number" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "chroma_key",
      description: "Enable or disable green screen (chroma key) on a video clip of V1 or an overlay track V2-V4. Keyed areas become transparent on V2-V4 and black on V1. Not the same as the 'chroma' chromatic aberration effect.",
      parameters: {
        type: "object",
        properties: {
          track: { type: "string", enum: ["v1", "v2", "v3", "v4"], description: "Track of the clip (defaults to v1)." },
          clipId: { type: "integer", description: "Clip id from project state." },
          clipNumber: { type: "integer", description: "1-based clip index on that track (defaults to 1)." },
          enabled: { type: "boolean", description: "Turn chroma key on (default) or off." },
          color: { type: "string", description: "Key color as hex, default #00ff00 (green)." },
          similarity: { type: "number", description: "Tolerance 0 to 1 (default 0.4)." },
          softness: { type: "number", description: "Edge softness 0 to 1 (default 0.1)." },
          spill: { type: "number", description: "Spill suppression 0 to 1 (default 0.5)." },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "seek",
      description: "Move the timeline playhead to a specific time in seconds.",
      parameters: {
        type: "object",
        properties: {
          time: { type: "number", description: "Target playhead time in seconds." },
        },
        required: ["time"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "remove_silences",
      description: "Analyze audio of V1 clips and automatically cut/ripple silent regions.",
      parameters: {
        type: "object",
        properties: {
          clipId: { type: "integer", description: "Optional V1 clip id to process (omit to process all V1 clips)." },
          clipNumber: { type: "integer", description: "Optional 1-based V1 clip number." },
          thresholdDb: { type: "number", description: "RMS silence threshold in dBFS, e.g. -35 (range -80 to -5)." },
          minDuration: { type: "number", description: "Minimum silence duration in seconds, e.g. 0.4 (range 0.05 to 30)." },
          padding: { type: "number", description: "Margin in seconds kept around speech, e.g. 0.06 (range 0 to 0.5)." },
        },
      },
    },
  },
];

const TRACK_ALL = new Set(["v1", "v2", "v3", "v4", "a2", "a3", "a4"]);
const TRACK_AUDIO = new Set(["a1", "a2", "a3", "a4"]);
const TRACK_EXTRA = new Set(["v2", "v3", "v4", "a2", "a3", "a4"]);
const POSITIONS = new Set(["top", "center", "bottom"]);
const PRESETS = new Set(["none", "warm", "cool", "bw"]);

function isFiniteNum(v) {
  return typeof v === "number" && Number.isFinite(v);
}

function isPosInt(v) {
  return typeof v === "number" && Number.isInteger(v) && v >= 1;
}

function parseRawArgs(rawArgs) {
  if (rawArgs == null || rawArgs === "") return { ok: true, value: {} };
  if (typeof rawArgs === "object" && !Array.isArray(rawArgs)) return { ok: true, value: rawArgs };
  if (typeof rawArgs === "string") {
    try {
      const parsed = JSON.parse(rawArgs);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return { ok: true, value: parsed };
      return { ok: false, error: "Tool arguments must be a JSON object." };
    } catch {
      return { ok: false, error: "Tool arguments are not valid JSON." };
    }
  }
  return { ok: false, error: "Tool arguments must be an object." };
}

/**
 * Validate tool name and arguments. Never throws.
 * @returns {{ ok: true, name: string, args: object } | { ok: false, error: string }}
 */
export function validateToolCall(name, rawArgs) {
  const toolName = String(name || "").trim();
  const parsed = parseRawArgs(rawArgs);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const a = parsed.value;

  switch (toolName) {
    case "split_clip": {
      if (!isFiniteNum(a.time) || a.time < 0) return { ok: false, error: "split_clip requires a non-negative number 'time'." };
      return { ok: true, name: toolName, args: { time: a.time } };
    }
    case "delete_clip": {
      const track = a.track == null ? "v1" : String(a.track).toLowerCase();
      if (!TRACK_ALL.has(track)) return { ok: false, error: "Invalid track for delete_clip." };
      if (a.clipId == null && a.clipNumber == null) return { ok: false, error: "delete_clip requires clipId or clipNumber." };
      if (a.clipId != null && !isPosInt(a.clipId)) return { ok: false, error: "clipId must be a positive integer." };
      if (a.clipNumber != null && !isPosInt(a.clipNumber)) return { ok: false, error: "clipNumber must be a positive integer." };
      return { ok: true, name: toolName, args: { track, clipId: a.clipId ?? null, clipNumber: a.clipNumber ?? null } };
    }
    case "trim_clip": {
      const track = a.track == null ? "v1" : String(a.track).toLowerCase();
      if (!TRACK_ALL.has(track)) return { ok: false, error: "Invalid track for trim_clip." };
      if (a.clipId == null && a.clipNumber == null) return { ok: false, error: "trim_clip requires clipId or clipNumber." };
      if (a.clipId != null && !isPosInt(a.clipId)) return { ok: false, error: "clipId must be a positive integer." };
      if (a.clipNumber != null && !isPosInt(a.clipNumber)) return { ok: false, error: "clipNumber must be a positive integer." };
      if (a.trimStart == null && a.trimEnd == null) return { ok: false, error: "trim_clip requires trimStart and/or trimEnd." };
      if (a.trimStart != null && (!isFiniteNum(a.trimStart) || a.trimStart < 0)) return { ok: false, error: "trimStart must be a non-negative number." };
      if (a.trimEnd != null && (!isFiniteNum(a.trimEnd) || a.trimEnd <= 0)) return { ok: false, error: "trimEnd must be a positive number." };
      if (a.trimStart != null && a.trimEnd != null && a.trimEnd <= a.trimStart) return { ok: false, error: "trimEnd must be greater than trimStart." };
      return {
        ok: true,
        name: toolName,
        args: { track, clipId: a.clipId ?? null, clipNumber: a.clipNumber ?? null, trimStart: a.trimStart ?? null, trimEnd: a.trimEnd ?? null },
      };
    }
    case "move_clip": {
      const track = a.track == null ? "v1" : String(a.track).toLowerCase();
      if (!TRACK_ALL.has(track)) return { ok: false, error: "Invalid track for move_clip." };
      if (a.clipId == null && a.clipNumber == null) return { ok: false, error: "move_clip requires clipId or clipNumber." };
      if (a.clipId != null && !isPosInt(a.clipId)) return { ok: false, error: "clipId must be a positive integer." };
      if (a.clipNumber != null && !isPosInt(a.clipNumber)) return { ok: false, error: "clipNumber must be a positive integer." };
      if (track === "v1") {
        if (!isPosInt(a.toIndex)) return { ok: false, error: "move_clip on v1 requires positive integer toIndex." };
        return { ok: true, name: toolName, args: { track, clipId: a.clipId ?? null, clipNumber: a.clipNumber ?? null, toIndex: a.toIndex } };
      }
      if (a.start == null && a.targetTrack == null) return { ok: false, error: "move_clip requires start and/or targetTrack." };
      if (a.start != null && (!isFiniteNum(a.start) || a.start < 0)) return { ok: false, error: "start must be a non-negative number." };
      const targetTrack = a.targetTrack == null ? null : String(a.targetTrack).toLowerCase();
      if (targetTrack && !TRACK_EXTRA.has(targetTrack)) return { ok: false, error: "Invalid targetTrack." };
      return { ok: true, name: toolName, args: { track, clipId: a.clipId ?? null, clipNumber: a.clipNumber ?? null, start: a.start ?? null, targetTrack } };
    }
    case "set_track_audio": {
      const track = String(a.track || "").toLowerCase();
      if (!TRACK_AUDIO.has(track)) return { ok: false, error: "set_track_audio requires track in a1..a4." };
      const out = { track };
      let hasAny = false;
      if (a.volume != null) {
        if (!isFiniteNum(a.volume) || a.volume < 0 || a.volume > 2) return { ok: false, error: "volume must be between 0 and 2." };
        out.volume = a.volume;
        hasAny = true;
      }
      if (a.muted != null) {
        if (typeof a.muted !== "boolean") return { ok: false, error: "muted must be a boolean." };
        out.muted = a.muted;
        hasAny = true;
      }
      if (a.voiceIsolation != null) {
        if (typeof a.voiceIsolation !== "boolean") return { ok: false, error: "voiceIsolation must be a boolean." };
        out.voiceIsolation = a.voiceIsolation;
        hasAny = true;
      }
      if (a.voiceStrength != null) {
        if (!isFiniteNum(a.voiceStrength) || a.voiceStrength < 0 || a.voiceStrength > 1) return { ok: false, error: "voiceStrength must be between 0 and 1." };
        out.voiceStrength = a.voiceStrength;
        hasAny = true;
      }
      if (!hasAny) return { ok: false, error: "set_track_audio needs at least one setting (volume, muted, voiceIsolation, voiceStrength)." };
      return { ok: true, name: toolName, args: out };
    }
    case "set_clip_audio": {
      if (a.clipId == null && a.clipNumber == null) return { ok: false, error: "set_clip_audio requires clipId or clipNumber." };
      if (a.clipId != null && !isPosInt(a.clipId)) return { ok: false, error: "clipId must be a positive integer." };
      if (a.clipNumber != null && !isPosInt(a.clipNumber)) return { ok: false, error: "clipNumber must be a positive integer." };
      const out = { clipId: a.clipId ?? null, clipNumber: a.clipNumber ?? null };
      let hasAny = false;
      if (a.volume != null) {
        if (!isFiniteNum(a.volume) || a.volume < 0 || a.volume > 2) return { ok: false, error: "volume must be between 0 and 2." };
        out.volume = a.volume; hasAny = true;
      }
      if (a.muted != null) {
        if (typeof a.muted !== "boolean") return { ok: false, error: "muted must be a boolean." };
        out.muted = a.muted; hasAny = true;
      }
      if (a.speed != null) {
        if (!isFiniteNum(a.speed) || a.speed < 0.25 || a.speed > 4) return { ok: false, error: "speed must be between 0.25 and 4." };
        out.speed = a.speed; hasAny = true;
      }
      if (a.fadeIn != null) {
        if (!isFiniteNum(a.fadeIn) || a.fadeIn < 0 || a.fadeIn > 5) return { ok: false, error: "fadeIn must be between 0 and 5." };
        out.fadeIn = a.fadeIn; hasAny = true;
      }
      if (a.fadeOut != null) {
        if (!isFiniteNum(a.fadeOut) || a.fadeOut < 0 || a.fadeOut > 5) return { ok: false, error: "fadeOut must be between 0 and 5." };
        out.fadeOut = a.fadeOut; hasAny = true;
      }
      if (!hasAny) return { ok: false, error: "set_clip_audio needs at least one property to change." };
      return { ok: true, name: toolName, args: out };
    }
    case "add_title": {
      const text = typeof a.text === "string" ? a.text.trim() : "";
      if (!text) return { ok: false, error: "add_title requires non-empty string 'text'." };
      const start = a.start == null ? 0 : a.start;
      if (!isFiniteNum(start) || start < 0) return { ok: false, error: "start must be a non-negative number." };
      let end = a.end == null ? null : a.end;
      if (end != null && (!isFiniteNum(end) || end <= start)) return { ok: false, error: "end must be greater than start." };
      const position = a.position == null ? "bottom" : String(a.position).toLowerCase();
      if (!POSITIONS.has(position)) return { ok: false, error: "position must be top, center, or bottom." };
      const color = a.color == null ? "#ffffff" : String(a.color).trim();
      if (!/^#[0-9a-f]{6}$/i.test(color)) return { ok: false, error: "color must be a 6-digit hex string like #ffffff." };
      const size = a.size == null ? 1 : a.size;
      if (!isFiniteNum(size) || size < 0.5 || size > 2.5) return { ok: false, error: "size must be between 0.5 and 2.5." };
      return { ok: true, name: toolName, args: { text, start, end, position, color, size } };
    }
    case "edit_title": {
      if (a.overlayId == null && a.overlayNumber == null) return { ok: false, error: "edit_title requires overlayId or overlayNumber." };
      if (a.overlayId != null && !isPosInt(a.overlayId)) return { ok: false, error: "overlayId must be a positive integer." };
      if (a.overlayNumber != null && !isPosInt(a.overlayNumber)) return { ok: false, error: "overlayNumber must be a positive integer." };
      const out = { overlayId: a.overlayId ?? null, overlayNumber: a.overlayNumber ?? null };
      if (a.remove === true) {
        out.remove = true;
        return { ok: true, name: toolName, args: out };
      }
      let hasAny = false;
      if (a.text != null) {
        if (typeof a.text !== "string" || !a.text.trim()) return { ok: false, error: "text must be a non-empty string." };
        out.text = a.text.trim(); hasAny = true;
      }
      if (a.start != null) {
        if (!isFiniteNum(a.start) || a.start < 0) return { ok: false, error: "start must be a non-negative number." };
        out.start = a.start; hasAny = true;
      }
      if (a.end != null) {
        if (!isFiniteNum(a.end) || a.end <= 0) return { ok: false, error: "end must be a positive number." };
        out.end = a.end; hasAny = true;
      }
      if (a.position != null) {
        const pos = String(a.position).toLowerCase();
        if (!POSITIONS.has(pos)) return { ok: false, error: "position must be top, center, or bottom." };
        out.position = pos; hasAny = true;
      }
      if (a.color != null) {
        const c = String(a.color).trim();
        if (!/^#[0-9a-f]{6}$/i.test(c)) return { ok: false, error: "color must be a 6-digit hex string." };
        out.color = c; hasAny = true;
      }
      if (a.size != null) {
        if (!isFiniteNum(a.size) || a.size < 0.5 || a.size > 2.5) return { ok: false, error: "size must be between 0.5 and 2.5." };
        out.size = a.size; hasAny = true;
      }
      if (!hasAny) return { ok: false, error: "edit_title needs at least one property to change or remove: true." };
      return { ok: true, name: toolName, args: out };
    }
    case "adjust_color": {
      const out = {};
      let hasAny = false;
      if (a.preset != null) {
        const p = String(a.preset).toLowerCase();
        if (!PRESETS.has(p)) return { ok: false, error: "preset must be none, warm, cool, or bw." };
        out.preset = p; hasAny = true;
      }
      for (const key of ["brightness", "contrast", "saturate"]) {
        const delta = key + "Delta";
        if (a[key] != null && a[delta] != null) {
          return { ok: false, error: "adjust_color cannot use both " + key + " and " + delta + ". Retry with either " + key + " or " + delta + ", not both." };
        }
      }
      const ranges = {
        brightness: [50, 150],
        contrast: [50, 150],
        saturate: [0, 200],
        hue: [-180, 180],
        temperature: [-100, 100],
        tint: [-100, 100],
        vignette: [0, 100],
        brightnessDelta: [-100, 100],
        contrastDelta: [-100, 100],
        saturateDelta: [-200, 200],
      };
      for (const [k, [min, max]] of Object.entries(ranges)) {
        if (a[k] != null) {
          if (!isFiniteNum(a[k]) || a[k] < min || a[k] > max) {
            return { ok: false, error: `${k} must be a number between ${min} and ${max}.` };
          }
          out[k] = a[k];
          hasAny = true;
        }
      }
      if (!hasAny) return { ok: false, error: "adjust_color requires at least one color parameter." };
      return { ok: true, name: toolName, args: out };
    }
    case "chroma_key": {
      const track = a.track == null ? "v1" : String(a.track).toLowerCase();
      if (!["v1", "v2", "v3", "v4"].includes(track)) return { ok: false, error: "chroma_key track must be v1, v2, v3 or v4." };
      if (a.clipId != null && !isPosInt(a.clipId)) return { ok: false, error: "clipId must be a positive integer." };
      if (a.clipNumber != null && !isPosInt(a.clipNumber)) return { ok: false, error: "clipNumber must be a positive integer." };
      const out = { track, clipId: a.clipId ?? null, clipNumber: a.clipNumber ?? null, enabled: true };
      if (a.enabled != null) {
        if (typeof a.enabled !== "boolean") return { ok: false, error: "enabled must be a boolean." };
        out.enabled = a.enabled;
      }
      if (a.color != null) {
        const c = String(a.color).trim().toLowerCase();
        if (!/^#[0-9a-f]{6}$/.test(c)) return { ok: false, error: "color must be a 6-digit hex string like #00ff00." };
        out.color = c;
      }
      for (const k of ["similarity", "softness", "spill"]) {
        if (a[k] != null) {
          if (!isFiniteNum(a[k]) || a[k] < 0 || a[k] > 1) return { ok: false, error: k + " must be a number between 0 and 1." };
          out[k] = a[k];
        }
      }
      return { ok: true, name: toolName, args: out };
    }
    case "seek": {
      if (!isFiniteNum(a.time) || a.time < 0) return { ok: false, error: "seek requires a non-negative number 'time'." };
      return { ok: true, name: toolName, args: { time: a.time } };
    }
    case "remove_silences": {
      const out = {
        clipId: a.clipId ?? null,
        clipNumber: a.clipNumber ?? null,
        thresholdDb: a.thresholdDb ?? -35,
        minDuration: a.minDuration ?? 0.4,
        padding: a.padding ?? 0.06,
      };
      if (out.clipId != null && !isPosInt(out.clipId)) return { ok: false, error: "clipId must be a positive integer." };
      if (out.clipNumber != null && !isPosInt(out.clipNumber)) return { ok: false, error: "clipNumber must be a positive integer." };
      if (!isFiniteNum(out.thresholdDb) || out.thresholdDb < -80 || out.thresholdDb > -5) {
        return { ok: false, error: "thresholdDb must be between -80 and -5." };
      }
      if (!isFiniteNum(out.minDuration) || out.minDuration < 0.05 || out.minDuration > 30) {
        return { ok: false, error: "minDuration must be between 0.05 and 30." };
      }
      if (!isFiniteNum(out.padding) || out.padding < 0 || out.padding > 0.5) {
        return { ok: false, error: "padding must be between 0 and 0.5." };
      }
      return { ok: true, name: toolName, args: out };
    }
    default:
      return { ok: false, error: `Unknown tool: ${toolName}` };
  }
}

/**
 * Validate and execute a list of OpenAI tool_calls against a handler map.
 */
export async function dispatchToolCalls(toolCalls, handlers) {
  const results = [];
  let anyMutated = false;

  for (const call of toolCalls || []) {
    const id = call?.id || `call_${results.length + 1}`;
    const fnName = call?.function?.name || call?.name || "";
    const rawArgs = call?.function?.arguments ?? call?.arguments;
    const validated = validateToolCall(fnName, rawArgs);

    if (!validated.ok) {
      results.push({ id, name: fnName, ok: false, error: validated.error, mutated: false });
      continue;
    }

    const handler = handlers?.[validated.name];
    if (typeof handler !== "function") {
      results.push({ id, name: validated.name, ok: false, error: `No handler for ${validated.name}.`, mutated: false });
      continue;
    }

    try {
      const res = await handler(validated.args);
      const ok = res?.ok !== false;
      const mutated = Boolean(res?.mutated && ok);
      if (mutated) anyMutated = true;
      results.push({
        id,
        name: validated.name,
        ok,
        summary: res?.summary || "",
        error: ok ? "" : (res?.error || "Action failed."),
        mutated,
      });
    } catch (err) {
      results.push({
        id,
        name: validated.name,
        ok: false,
        error: String(err?.message || err || "Unexpected error"),
        mutated: false,
      });
    }
  }

  return { results, anyMutated };
}

export function buildSystemPrompt(lang, projectSummary) {
  const langLine = lang === "en"
    ? "Reply concisely in English."
    : "Responde de forma breve y clara en español (o en el idioma que use el usuario).";
  return [
    "You are the built-in AI assistant for a browser video editor.",
    langLine,
    "Use the provided tools to apply edits directly to the timeline. Never claim an edit was applied unless you called a tool for it.",
    "Reference V1 clips by clipId or 1-based clipNumber from the project state below.",
    "If the user asks to increase/decrease brightness, contrast, or saturation without giving an exact number, use a sensible delta like +15 or -15.",
    "Only pass arguments needed for the requested edit; omit other optional arguments so the editor uses its defaults.",
    "When the user asks for an edit, call the tool yourself instead of explaining how to do it manually.",
    "Examples:",
    '- "sube el contraste" / "increase contrast" -> adjust_color {"contrastDelta": 15}',
    '- "baja el brillo" / "decrease brightness" -> adjust_color {"brightnessDelta": -15}',
    '- "baja el volumen de A2 a la mitad" -> set_track_audio with track "a2" and volume equal to half of the current volume of A2 (1 -> 0.5, 0.8 -> 0.4).',
    '- "corta los silencios" / "remove silences" -> remove_silences {}',
    '- "pon croma verde en el clip de V2" / "green screen the V2 clip" -> chroma_key {"track": "v2"}',
    "Current project state (JSON):",
    JSON.stringify(projectSummary),
  ].join("\n");
}

/**
 * Call an OpenAI-compatible /chat/completions endpoint.
 */
export async function callChatCompletions({
  baseUrl,
  model,
  apiKey = "",
  messages,
  tools = TOOL_DEFINITIONS,
  signal,
  fetchImpl = globalThis.fetch,
}) {
  const cleanBase = normalizeBaseUrl(baseUrl);
  if (!cleanBase) {
    return { ok: false, code: "invalid_url", error: "Invalid base URL (must start with http:// or https://)." };
  }
  const cleanModel = String(model || "").trim();
  if (!cleanModel) {
    return { ok: false, code: "missing_model", error: "Model name is required." };
  }

  const headers = { "Content-Type": "application/json" };
  const key = String(apiKey || "").trim();
  if (key) headers.Authorization = `Bearer ${key}`;

  const body = { model: cleanModel, messages };
  if (tools && tools.length) {
    body.tools = tools;
    body.tool_choice = "auto";
  }

  let response;
  try {
    response = await fetchImpl(`${cleanBase}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (err?.name === "AbortError") {
      return { ok: false, code: "aborted", error: "Request cancelled." };
    }
    return {
      ok: false,
      code: isLocalEndpoint(cleanBase) ? "network_local" : "network_error",
      error: String(err?.message || "Network error"),
    };
  }

  let data = null;
  let rawText = "";
  try {
    rawText = await response.text();
    data = rawText ? JSON.parse(rawText) : null;
  } catch {
    data = null;
  }

  if (!response.ok) {
    const msg = data?.error?.message || data?.message || rawText || `HTTP ${response.status}`;
    const lower = String(msg).toLowerCase();
    if (response.status === 401 || response.status === 403) {
      return { ok: false, code: "auth_error", status: response.status, error: msg };
    }
    if (
      (response.status === 400 || response.status === 404 || response.status === 422) &&
      (lower.includes("tool") || lower.includes("function") || lower.includes("does not support"))
    ) {
      return { ok: false, code: "tools_unsupported", status: response.status, error: msg };
    }
    return { ok: false, code: "http_error", status: response.status, error: msg };
  }

  const choice = data?.choices?.[0];
  const message = choice?.message;
  if (!message) {
    return { ok: false, code: "bad_response", error: "Endpoint returned no choices[0].message." };
  }

  return {
    ok: true,
    message: {
      role: "assistant",
      content: typeof message.content === "string" ? message.content : "",
      tool_calls: Array.isArray(message.tool_calls) ? message.tool_calls : [],
    },
  };
}
