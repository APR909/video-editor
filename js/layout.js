/** Layout chrome for the edit page: panel toggles, media pool, timecodes, playhead, transport extras. */

const FPS = 30;

const body = document.body;
const clipList = document.getElementById("clip-list");
const mediaGrid = document.getElementById("media-grid");
const sourceThumb = document.getElementById("source-thumb");
const sourceName = document.getElementById("source-name");
const sourceTc = document.getElementById("source-tc");
const programTc = document.getElementById("program-tc");
const timelineTc = document.getElementById("timeline-tc");
const playhead = document.getElementById("timeline-playhead");
const ruler = document.getElementById("timeline-ruler");
const rulerInner = document.getElementById("ruler-inner") || ruler;
const trackCanvas = document.getElementById("track-canvas") || trackBody;
const timelineEmpty = document.getElementById("timeline-empty");
const snapBtn = document.getElementById("btn-snap");
const zoomSlider = document.getElementById("timeline-zoom");
const seek = document.getElementById("seek");
const trackBody = document.getElementById("track-body");
const audioLane = document.getElementById("audio-lane");
const loopBtn = document.getElementById("btn-loop");
const meterL = document.getElementById("meter-l");
const meterR = document.getElementById("meter-r");
const iconPause = document.getElementById("icon-pause");

function pad(n) {
  return String(n).padStart(2, "0");
}

function formatTc(sec) {
  const t = Math.max(0, Number(sec) || 0);
  const frames = Math.floor((t % 1) * FPS);
  const s = Math.floor(t) % 60;
  const m = Math.floor(t / 60) % 60;
  const h = Math.floor(t / 3600);
  return pad(h) + ":" + pad(m) + ":" + pad(s) + ":" + pad(frames);
}

function rows() {
  return clipList ? [...clipList.querySelectorAll(".clip-row")] : [];
}

function clipSpan(row) {
  const length = parseFloat(row.dataset.length || "");
  if (Number.isFinite(length) && length > 0) return Math.max(0.05, length);
  const start = parseFloat(row.querySelector(".trim-start")?.value || "0") || 0;
  const end = parseFloat(row.querySelector(".trim-end")?.value || "0") || 0;
  return Math.max(0.1, end - start);
}

function syncMediaPool() {
  if (!clipList) return;
  timelineEmpty?.classList.toggle("hidden", rows().length > 0);
  if (!mediaGrid) return;
  const items = rows();
  mediaGrid.replaceChildren();
  let selectedImg = null;
  let selectedName = "";
  const seenMedia = new Set();
  items.forEach((row) => {
    const mediaKey = (row.querySelector(".clip-name")?.textContent || "") + "|" + (row.querySelector("img.clip-thumb")?.src || "");
    if (seenMedia.has(mediaKey)) return;
    seenMedia.add(mediaKey);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "media-item" + (row.classList.contains("is-selected") ? " is-selected" : "");
    const img = row.querySelector("img.clip-thumb");
    if (img && img.src) {
      const copy = document.createElement("img");
      copy.src = img.src;
      copy.alt = "";
      btn.appendChild(copy);
    }
    const label = document.createElement("span");
    const name = row.querySelector(".clip-name")?.textContent || "";
    label.textContent = name;
    btn.appendChild(label);
    btn.addEventListener("click", () => row.click());
    mediaGrid.appendChild(btn);
    if (row.classList.contains("is-selected") && img) {
      selectedImg = img.src;
      selectedName = name;
    }
  });
  if (!selectedImg && items[0]) {
    const img = items[0].querySelector("img.clip-thumb");
    selectedImg = img?.src || null;
    selectedName = items[0].querySelector(".clip-name")?.textContent || "";
  }
  if (sourceThumb) {
    if (selectedImg) {
      sourceThumb.src = selectedImg;
      sourceThumb.hidden = false;
    } else {
      sourceThumb.removeAttribute("src");
      sourceThumb.hidden = true;
    }
  }
  if (sourceName) sourceName.textContent = selectedName;
  layoutClipWidths();
}

function layoutClipWidths() {
  const items = rows();
  const lengths = items.map(clipSpan);
  const total = lengths.reduce((sum, n) => sum + n, 0) || 1;
  const basis = (i) => "0 0 " + (lengths[i] / total) * 100 + "%";
  items.forEach((row, i) => {
    row.style.flex = basis(i);
  });
  const waves = audioLane ? [...audioLane.querySelectorAll(".audio-clip")] : [];
  waves.forEach((wave, i) => {
    if (i < lengths.length) wave.style.flex = basis(i);
  });
  drawRuler();
  drawTitles();
}

function drawTitles() {
  const lane = document.getElementById("title-lane");
  if (!lane) return;
  lane.replaceChildren();
  const dur = parseFloat(seek?.max || "0") || 0;
  if (dur <= 0) return;
  document.querySelectorAll("#overlay-list .overlay-row").forEach((row) => {
    const start = Math.max(0, parseFloat(row.querySelector(".ov-start")?.value || "0") || 0);
    const end = Math.max(start, parseFloat(row.querySelector(".ov-end")?.value || "0") || 0);
    if (start >= dur) return;
    const block = document.createElement("div");
    block.className = "title-block";
    block.style.left = (start / dur) * 100 + "%";
    block.style.width = Math.max(0.6, ((Math.min(end, dur) - start) / dur) * 100) + "%";
    block.textContent = row.querySelector(".ov-text")?.value || "";
    lane.appendChild(block);
  });
}

function drawRuler() {
  if (!ruler) return;
  const dur = parseFloat(seek?.max || "0") || 0;
  rulerInner.replaceChildren();
  if (dur <= 0) return;
  const visible = dur / zoom;
  const step = visible > 60 ? 10 : visible > 20 ? 5 : visible > 8 ? 2 : visible > 3 ? 1 : 0.5;
  for (let t = 0; t <= dur + 0.001; t += step) {
    const tick = document.createElement("span");
    tick.className = "ruler-tick";
    tick.style.left = (t / dur) * 100 + "%";
    tick.textContent = formatTc(t).slice(3);
    rulerInner.appendChild(tick);
  }
}

function updateChrome() {
  const t = parseFloat(seek?.value || "0") || 0;
  const dur = parseFloat(seek?.max || "0") || 0;
  const label = formatTc(t);
  if (programTc) programTc.textContent = label;
  if (timelineTc) timelineTc.textContent = label;
  if (sourceTc) sourceTc.textContent = label;
  if (playhead && trackBody) {
    const pct = dur > 0 ? Math.min(100, Math.max(0, (t / dur) * 100)) : 0;
    playhead.style.left = pct + "%";
    followPlayhead(pct);
  }
  const playing = iconPause && !iconPause.classList.contains("hidden");
  const level = playing ? 35 + Math.abs(Math.sin(t * 6)) * 55 : 4;
  if (meterL) meterL.style.height = level + "%";
  if (meterR) meterR.style.height = Math.max(4, level - 8) + "%";
  requestAnimationFrame(updateChrome);
}

function seekTo(time) {
  if (!seek) return;
  const dur = parseFloat(seek.max) || 0;
  const next = Math.max(0, Math.min(dur, time));
  seek.value = String(next);
  seek.dispatchEvent(new Event("input", { bubbles: true }));
  seek.dispatchEvent(new Event("change", { bubbles: true }));
}

function clipStarts() {
  const starts = [];
  let acc = 0;
  rows().forEach((row) => {
    starts.push(acc);
    acc += clipSpan(row);
  });
  return starts;
}

function jumpClip(dir) {
  const starts = clipStarts();
  if (!starts.length) return;
  const now = parseFloat(seek.value) || 0;
  if (dir < 0) {
    let target = 0;
    for (let i = 0; i < starts.length; i++) {
      if (starts[i] < now - 0.05) target = starts[i];
    }
    seekTo(target);
  } else {
    const next = starts.find((s) => s > now + 0.05);
    seekTo(next == null ? (parseFloat(seek.max) || 0) : next);
  }
}

function nudge(dir) {
  document.dispatchEvent(new KeyboardEvent("keydown", {
    key: dir < 0 ? "ArrowLeft" : "ArrowRight",
    bubbles: true,
  }));
}

document.querySelectorAll("[data-toggle]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const key = btn.getAttribute("data-toggle");
    const pressed = btn.getAttribute("aria-pressed") === "true";
    btn.setAttribute("aria-pressed", String(!pressed));
    body.classList.toggle("hide-" + key, pressed);
  });
});

document.getElementById("btn-prev-frame")?.addEventListener("click", () => nudge(-1));
document.getElementById("btn-next-frame")?.addEventListener("click", () => nudge(1));
document.getElementById("btn-prev-clip")?.addEventListener("click", () => jumpClip(-1));
document.getElementById("btn-next-clip")?.addEventListener("click", () => jumpClip(1));

let loopOn = false;
loopBtn?.addEventListener("click", () => {
  loopOn = !loopOn;
  loopBtn.setAttribute("aria-pressed", String(loopOn));
  loopBtn.classList.toggle("is-on", loopOn);
});

let sawPlayback = false;
let wasPlaying = false;
setInterval(() => {
  const playing = iconPause && !iconPause.classList.contains("hidden");
  if (playing) sawPlayback = true;
  if (loopOn && sawPlayback && wasPlaying && !playing) {
    const now = parseFloat(seek.value) || 0;
    if (now < 0.15) {
      sawPlayback = false;
      document.getElementById("btn-play")?.click();
    }
  }
  wasPlaying = playing;
}, 200);

let zoom = 1;
let snapOn = true;

function setZoom(next, anchorTime) {
  const value = Math.max(1, Math.min(8, Math.round(next * 4) / 4));
  zoom = value;
  document.documentElement.style.setProperty("--tl-zoom", String(zoom));
  if (zoomSlider) zoomSlider.value = String(zoom);
  const dur = parseFloat(seek?.max || "0") || 0;
  const anchor = anchorTime ?? (parseFloat(seek?.value || "0") || 0);
  if (trackBody && dur > 0) {
    const width = trackBody.clientWidth;
    trackBody.scrollLeft = (anchor / dur) * width * zoom - width / 2;
    ruler.scrollLeft = trackBody.scrollLeft;
  }
  drawRuler();
}

let lastFollowLeft = -1;
function followPlayhead(pct) {
  if (zoom <= 1 || !trackBody || !isPlayingNow()) return;
  const x = (pct / 100) * trackBody.scrollWidth;
  const left = trackBody.scrollLeft;
  if (x < left || x > left + trackBody.clientWidth - 8) {
    trackBody.scrollLeft = Math.max(0, x - trackBody.clientWidth * 0.1);
    ruler.scrollLeft = trackBody.scrollLeft;
  }
  lastFollowLeft = x;
}

function isPlayingNow() {
  return iconPause && !iconPause.classList.contains("hidden");
}

function snapTime(time, rectWidth) {
  if (!snapOn) return time;
  const dur = parseFloat(seek?.max || "0") || 0;
  if (dur <= 0 || rectWidth <= 0) return time;
  const threshold = (8 / rectWidth) * dur;
  const points = [0, dur, ...clipStarts()];
  let best = time;
  let bestDist = threshold;
  points.forEach((point) => {
    const dist = Math.abs(point - time);
    if (dist <= bestDist) {
      bestDist = dist;
      best = point;
    }
  });
  return best;
}

function setSnap(on) {
  snapOn = on;
  snapBtn?.setAttribute("aria-pressed", String(on));
  snapBtn?.classList.toggle("is-on", on);
}
snapBtn?.addEventListener("click", () => setSnap(!snapOn));
setSnap(true);

document.getElementById("btn-zoom-in")?.addEventListener("click", () => setZoom(zoom * 1.5));
document.getElementById("btn-zoom-out")?.addEventListener("click", () => setZoom(zoom / 1.5));
document.getElementById("btn-zoom-fit")?.addEventListener("click", () => setZoom(1));
zoomSlider?.addEventListener("input", () => setZoom(parseFloat(zoomSlider.value) || 1));

trackBody?.addEventListener("scroll", () => { if (ruler) ruler.scrollLeft = trackBody.scrollLeft; });
ruler?.addEventListener("scroll", () => { if (trackBody) trackBody.scrollLeft = ruler.scrollLeft; });

[trackBody, ruler].forEach((el) => {
  el?.addEventListener("wheel", (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    setZoom(zoom * (e.deltaY < 0 ? 1.25 : 0.8));
  }, { passive: false });
});

document.addEventListener("keydown", (e) => {
  const el = e.target;
  const tag = el?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el?.isContentEditable) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (document.querySelector("dialog[open]")) return;
  if (e.key === "+" || e.key === "=") {
    e.preventDefault();
    setZoom(zoom * 1.5);
  } else if (e.key === "-" || e.key === "_") {
    e.preventDefault();
    setZoom(zoom / 1.5);
  } else if (e.shiftKey && (e.key === "Z" || e.key === "z")) {
    e.preventDefault();
    setZoom(1);
  } else if (e.key === "n" || e.key === "N") {
    e.preventDefault();
    setSnap(!snapOn);
  }
});

function bindScrub(el, area) {
  if (!el) return;
  const timeAt = (clientX) => {
    const rect = (area || el).getBoundingClientRect();
    const dur = parseFloat(seek?.max || "0") || 0;
    if (rect.width <= 0 || dur <= 0) return null;
    return snapTime(((clientX - rect.left) / rect.width) * dur, rect.width);
  };
  el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const time = timeAt(e.clientX);
    if (time == null) return;
    el.setPointerCapture?.(e.pointerId);
    seekTo(time);
    const move = (ev) => {
      const next = timeAt(ev.clientX);
      if (next != null) seekTo(next);
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  });
}
bindScrub(rulerInner);
bindScrub(playhead, trackCanvas);
if (playhead) playhead.style.pointerEvents = "auto";

const overlayList = document.getElementById("overlay-list");
if (overlayList) {
  new MutationObserver(drawTitles).observe(overlayList, { childList: true, subtree: true, attributes: true, characterData: true });
  overlayList.addEventListener("input", drawTitles);
  overlayList.addEventListener("change", drawTitles);
}

function selectedRow() {
  return clipList?.querySelector(".clip-row.is-selected") || clipList?.querySelector(".clip-row");
}

document.querySelectorAll("[data-effect]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const effect = btn.getAttribute("data-effect");
    if (effect === "title") {
      document.getElementById("btn-add-overlay")?.click();
      return;
    }
    if (effect === "dissolve" || effect === "fadeblack" || effect === "wipe") {
      const row = selectedRow();
      const type = row?.querySelector(".clip-trans-type");
      const dur = row?.querySelector(".clip-trans");
      if (type) {
        type.value = effect;
        type.dispatchEvent(new Event("change", { bubbles: true }));
      }
      if (dur && Number(dur.value) === 0) {
        dur.value = Math.min(0.5, Number(dur.max) || 0.5).toFixed(1);
        dur.dispatchEvent(new Event("input", { bubbles: true }));
        dur.dispatchEvent(new Event("change", { bubbles: true }));
      }
      return;
    }
    const preset = document.getElementById("filter-preset");
    if (preset) {
      preset.value = effect;
      preset.dispatchEvent(new Event("change", { bubbles: true }));
      preset.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
});

if (clipList) {
  new MutationObserver(syncMediaPool).observe(clipList, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["class"],
  });
}
seek?.addEventListener("change", drawRuler);
document.addEventListener("timeline-layout", layoutClipWidths);
syncMediaPool();
requestAnimationFrame(updateChrome);
