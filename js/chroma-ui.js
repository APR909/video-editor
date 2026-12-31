/** Chroma key (green screen) controls shared by the V1 and overlay clip inspectors. */
import { normalizeChromaKey, rgbToHex } from "./chroma.js";
import { state, t, canvas, ctx, pushHistory, commitHistoryGesture, trackHistoryGesture } from "./state.js";
import { refreshPreviewIfPaused } from "./preview.js";

let picking = null; // { clip, refresh }

function setPick(target) {
  picking = target;
  canvas.style.cursor = target ? "crosshair" : "";
  document.querySelectorAll(".chroma-pick").forEach((b) => b.setAttribute("aria-pressed", String(Boolean(target) && b.dataset.clip === target.clipKey)));
}

canvas.addEventListener("pointerdown", (e) => {
  if (!picking) return;
  e.preventDefault();
  e.stopPropagation();
  const rect = canvas.getBoundingClientRect();
  const x = Math.floor(((e.clientX - rect.left) / rect.width) * canvas.width);
  const y = Math.floor(((e.clientY - rect.top) / rect.height) * canvas.height);
  if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return;
  const [r, g, b] = ctx.getImageData(x, y, 1, 1).data;
  const { clip, refresh } = picking;
  pushHistory();
  clip.chromaKey = { ...normalizeChromaKey(clip.chromaKey), enabled: true, color: rgbToHex(r, g, b) };
  setPick(null);
  refresh();
  refreshPreviewIfPaused();
}, true);

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && picking) setPick(null);
});

export function buildChromaControls(clip, clipKey, refresh) {
  const key = normalizeChromaKey(clip.chromaKey);
  const box = document.createElement("div");
  box.className = "chroma-key-controls";
  box.dataset.clip = clipKey;

  const set = (patch, history = true) => {
    if (history) pushHistory();
    clip.chromaKey = { ...normalizeChromaKey(clip.chromaKey), ...patch };
    refreshPreviewIfPaused();
  };

  const head = document.createElement("label");
  head.className = "chroma-toggle";
  const toggle = document.createElement("input");
  toggle.type = "checkbox";
  toggle.className = "chroma-enabled";
  toggle.checked = key.enabled;
  const headText = document.createElement("span");
  headText.textContent = t("chroma.title");
  head.append(toggle, headText);
  toggle.addEventListener("change", () => {
    set({ enabled: toggle.checked });
    refresh();
  });
  box.appendChild(head);

  if (!key.enabled) return box;

  const colorRow = document.createElement("div");
  colorRow.className = "chroma-color-row";
  const colorLabel = document.createElement("label");
  colorLabel.className = "chroma-color-label";
  const colorText = document.createElement("span");
  colorText.textContent = t("chroma.color");
  const color = document.createElement("input");
  color.type = "color";
  color.className = "chroma-color";
  color.value = key.color;
  color.setAttribute("aria-label", t("chroma.color"));
  trackHistoryGesture(color);
  color.addEventListener("input", () => {
    clip.chromaKey = { ...normalizeChromaKey(clip.chromaKey), color: color.value.toLowerCase() };
    refreshPreviewIfPaused();
  });
  color.addEventListener("change", () => commitHistoryGesture());
  colorLabel.append(colorText, color);

  const pick = document.createElement("button");
  pick.type = "button";
  pick.className = "btn-secondary chroma-pick";
  pick.dataset.clip = clipKey;
  pick.textContent = t("chroma.pick");
  pick.title = t("chroma.pickHint");
  pick.setAttribute("aria-pressed", String(Boolean(picking) && picking.clip === clip));
  pick.addEventListener("click", () => {
    if (picking && picking.clip === clip) setPick(null);
    else setPick({ clip, refresh, clipKey });
    pick.setAttribute("aria-pressed", String(Boolean(picking) && picking.clip === clip));
  });
  colorRow.append(colorLabel, pick);
  box.appendChild(colorRow);

  for (const [prop, labelKey] of [["similarity", "chroma.similarity"], ["softness", "chroma.softness"], ["spill", "chroma.spill"]]) {
    const label = document.createElement("label");
    label.className = "editor-control chroma-slider";
    const caption = document.createElement("span");
    caption.className = "slider-caption";
    const name = document.createElement("span");
    name.textContent = t(labelKey);
    const readout = document.createElement("span");
    readout.className = "slider-value mono";
    readout.textContent = Math.round(key[prop] * 100) + "%";
    caption.append(name, readout);
    const input = document.createElement("input");
    input.type = "range";
    input.className = "chroma-" + prop;
    input.min = "0";
    input.max = "1";
    input.step = "0.01";
    input.value = String(key[prop]);
    input.setAttribute("aria-label", t(labelKey));
    trackHistoryGesture(input);
    input.addEventListener("input", () => {
      const n = parseFloat(input.value);
      readout.textContent = Math.round(n * 100) + "%";
      clip.chromaKey = { ...normalizeChromaKey(clip.chromaKey), [prop]: n };
      refreshPreviewIfPaused();
    });
    input.addEventListener("change", () => commitHistoryGesture());
    label.append(caption, input);
    box.appendChild(label);
  }
  return box;
}
