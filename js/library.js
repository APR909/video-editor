/** Text overlays, color-filter controls, and the imported LUT / transition / effect library. */
import {
  MAX_CUBE_BYTES, MAX_MASK_BYTES, MAX_EFFECT_BYTES, EFFECT_TYPES, FormatError,
  parseCube, parseEffectPreset, clampIntensity, lumaFromPixels,
} from "./customfx.js";
import { clampOverlaySize, clampTransitionType, maxTransitionDuration, clampAllTransitions } from "./logic.js";
import {
  state, t, overlayListEl, btnAddOverlay, filterPresetEl, filterBrightnessEl, filterContrastEl,
  filterSaturateEl, filterHueEl, filterTemperatureEl, filterTintEl, filterVignetteEl,
  clipEffectsEl, lutSelectEl, lutIntensityEl, lutIntensityValueEl, svgIcon, pushHistory,
  beginHistoryGesture, commitHistoryGesture, trackHistoryGesture, copyEffects, getTotalDuration,
} from "./state.js";
import { refreshPreviewIfPaused } from "./preview.js";
import { renderTimeline, renderInspector, updateTotalDuration } from "./timeline.js";

// ============================================================
// TEXT OVERLAYS
// ============================================================
export function bindOverlays() {
  btnAddOverlay.addEventListener("click", () => {
    state.overlays.push({
      id: state.nextOverlayId++,
      text: t("overlay.default"),
      start: 0,
      end: Math.min(3, getTotalDuration() || 3),
      color: "#ffffff",
      position: "bottom",
      size: 1,
    });
    renderOverlays();
    refreshPreviewIfPaused();
  });
}

export function renderOverlays() {
  overlayListEl.replaceChildren();
  state.overlays.forEach((ov) => {
    const row = document.createElement("div");
    row.className = "overlay-row";

    const text = document.createElement("input");
    text.type = "text";
    text.className = "ov-text";
    text.value = ov.text;
    text.placeholder = t("overlay.placeholder");

    const start = document.createElement("input");
    start.type = "number";
    start.className = "ov-start";
    start.min = "0";
    start.step = "0.1";
    start.value = ov.start.toFixed(1);
    start.title = t("overlay.start");
    start.setAttribute("aria-label", t("overlay.start"));

    const arrow = document.createElement("span");
    arrow.className = "mono";
    arrow.style.color = "var(--ink-soft)";
    arrow.style.fontSize = "0.75rem";
    arrow.textContent = "→";

    const end = document.createElement("input");
    end.type = "number";
    end.className = "ov-end";
    end.min = "0";
    end.step = "0.1";
    end.value = ov.end.toFixed(1);
    end.title = t("overlay.end");
    end.setAttribute("aria-label", t("overlay.end"));

    const position = document.createElement("select");
    position.className = "ov-position";
    [["top", "overlay.top"], ["center", "overlay.center"], ["bottom", "overlay.bottom"]].forEach(([value, key]) => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = t(key);
      if (ov.position === value) option.selected = true;
      position.appendChild(option);
    });

    const color = document.createElement("input");
    color.type = "color";
    color.className = "ov-color";
    color.value = ov.color;
    color.title = t("overlay.color");
    color.setAttribute("aria-label", t("overlay.color"));

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "overlay-remove";
    remove.title = t("overlay.remove");
    remove.setAttribute("aria-label", remove.title);
    remove.appendChild(svgIcon(["M18 6 6 18M6 6l12 12"]));

    const size = document.createElement("input");
    size.type = "range";
    size.className = "ov-size";
    size.min = "0.5";
    size.max = "2.5";
    size.step = "0.1";
    size.value = String(clampOverlaySize(ov.size));
    size.title = t("overlay.size");
    size.setAttribute("aria-label", t("overlay.size"));

    row.append(text, start, arrow, end, position, size, color, remove);

    text.addEventListener("input", (e) => { ov.text = e.target.value; refreshPreviewIfPaused(); });
    start.addEventListener("change", (e) => { ov.start = Math.max(0, parseFloat(e.target.value) || 0); refreshPreviewIfPaused(); });
    end.addEventListener("change", (e) => {
      ov.end = Math.max(ov.start + 0.1, parseFloat(e.target.value) || ov.start + 1);
      refreshPreviewIfPaused();
    });
    position.addEventListener("change", (e) => { ov.position = e.target.value; refreshPreviewIfPaused(); });
    color.addEventListener("input", (e) => { ov.color = e.target.value; refreshPreviewIfPaused(); });
    size.addEventListener("input", (e) => { ov.size = clampOverlaySize(e.target.value); refreshPreviewIfPaused(); });
    remove.addEventListener("click", () => {
      state.overlays = state.overlays.filter((o) => o.id !== ov.id);
      renderOverlays();
      refreshPreviewIfPaused();
    });
    overlayListEl.appendChild(row);
  });
}

// ============================================================
// FILTERS
// ============================================================
const filterReadouts = new Map();

const FILTER_PRESETS = {
  none: { brightness: 100, contrast: 100, saturate: 100, hue: 0, temperature: 0, tint: 0, vignette: 0 },
  warm: { brightness: 108, contrast: 105, saturate: 118, hue: 0, temperature: 18, tint: 0, vignette: 8 },
  cool: { brightness: 100, contrast: 108, saturate: 88, hue: 0, temperature: -16, tint: 0, vignette: 6 },
  bw: { brightness: 105, contrast: 112, saturate: 0, hue: 0, temperature: 0, tint: 0, vignette: 12 },
};

function applyPreset(name) {
  const p = FILTER_PRESETS[name];
  if (!p) return;
  filterBrightnessEl.value = p.brightness;
  filterContrastEl.value = p.contrast;
  filterSaturateEl.value = p.saturate;
  filterHueEl.value = p.hue;
  filterTemperatureEl.value = p.temperature;
  filterTintEl.value = p.tint;
  filterVignetteEl.value = p.vignette;
  refreshFilterReadouts();
  document.addEventListener("filters-restored", refreshFilterReadouts);
}

export function bindFilters() {
  filterPresetEl.addEventListener("change", () => {
    if (filterPresetEl.value !== "custom") applyPreset(filterPresetEl.value);
    refreshPreviewIfPaused();
  });
  const filterDefaults = new Map(
    [
      filterBrightnessEl, filterContrastEl, filterSaturateEl, filterHueEl,
      filterTemperatureEl, filterTintEl, filterVignetteEl,
    ].map((el) => [el, el.value]),
  );
  filterDefaults.forEach((def, el) => {
    const readout = document.createElement("span");
    readout.className = "slider-value mono";
    el.closest("label")?.appendChild(readout);
    filterReadouts.set(el, readout);
    el.title = t("tip.reset");
    el.addEventListener("dblclick", () => {
      if (el.value === def) return;
      el.value = def;
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  });

  refreshFilterReadouts();

  [
    filterBrightnessEl, filterContrastEl, filterSaturateEl, filterHueEl,
    filterTemperatureEl, filterTintEl, filterVignetteEl,
  ].forEach((el) => {
    el.addEventListener("input", () => {
      filterPresetEl.value = "custom";
      refreshPreviewIfPaused();
      refreshFilterReadouts();
    });
  });
}

export function refreshFilterReadouts() {
  filterReadouts.forEach((readout, el) => { readout.textContent = el.value; });
}

const BUILTIN_EFFECTS = EFFECT_TYPES.map((type) => ({ id: "builtin-" + type, type, intensity: type === "mirror" ? 1 : 0.5 }));

export function effectName(fx) {
  return fx.name || t("vfx." + fx.type);
}

export function libraryId(prefix) {
  return prefix + "-" + Date.now().toString(36) + "-" + (state.nextLibraryId++);
}

export function openLibraryDb() {
  return new Promise((resolve, reject) => {
    if (!("indexedDB" in window)) { resolve(null); return; }
    const req = indexedDB.open("video-editor-library", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("items", { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function libraryTx(mode, fn) {
  try {
    const db = await openLibraryDb();
    if (!db) return null;
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("items", mode);
      const result = fn(tx.objectStore("items"));
      tx.oncomplete = () => resolve(result?.result ?? null);
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn("library storage unavailable", err);
    return null;
  }
}

export function saveLibraryItem(item) {
  return libraryTx("readwrite", (store) => store.put(item));
}

export function deleteLibraryItem(id) {
  return libraryTx("readwrite", (store) => store.delete(id));
}

export async function loadLibrary() {
  const items = await libraryTx("readonly", (store) => store.getAll());
  if (!Array.isArray(items)) return;
  for (const item of items) {
    try {
      if (item.kind === "lut") {
        const lut = parseCube(item.text);
        state.customLuts.push({ id: item.id, name: item.name, lut });
      } else if (item.kind === "transition" && item.blob) {
        const mask = await decodeMaskBlob(item.blob);
        state.customTransitions.push({ id: item.id, name: item.name, blob: item.blob, ...mask });
      } else if (item.kind === "effect" && EFFECT_TYPES.includes(item.type)) {
        state.customEffects.push({ id: item.id, name: item.name, type: item.type, intensity: clampIntensity(item.intensity) });
      }
    } catch (err) {
      console.warn("skipping stored library item", item?.id, err);
    }
  }
  renderLibrary();
  if (state.clips.length) renderTimeline();
}

export async function decodeMaskBlob(blob) {
  const bitmap = await createImageBitmap(blob);
  try {
    if (bitmap.width < 2 || bitmap.height < 2) throw new FormatError("trans.tooSmall");
    const scale = Math.min(1, 640 / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(2, Math.round(bitmap.width * scale));
    const h = Math.max(2, Math.round(bitmap.height * scale));
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const cx = c.getContext("2d", { willReadFrequently: true });
    cx.drawImage(bitmap, 0, 0, w, h);
    return { width: w, height: h, luma: lumaFromPixels(cx.getImageData(0, 0, w, h).data) };
  } finally {
    bitmap.close?.();
  }
}

export function showLibraryError(id, key) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = key ? t(key) : "";
  el.classList.toggle("hidden", !key);
  el.dataset.key = key || "";
}

export function baseName(file) {
  return (file.name || "").replace(/\.[^.]+$/, "").slice(0, 60) || file.name;
}

export async function importLutFile(file) {
  showLibraryError("lut-error", "");
  if (!/\.cube$/i.test(file.name)) return showLibraryError("lut-error", "lut.badExt");
  if (file.size > MAX_CUBE_BYTES) return showLibraryError("lut-error", "lib.tooBig");
  let lut;
  try {
    lut = parseCube(await file.text());
  } catch (err) {
    return showLibraryError("lut-error", err instanceof FormatError ? err.code : "cube.badLine");
  }
  const item = { id: libraryId("lut"), name: lut.title || baseName(file), lut };
  state.customLuts.push(item);
  await saveLibraryItem({ id: item.id, kind: "lut", name: item.name, text: await file.text() });
  pushHistory();
  state.activeLutId = item.id;
  state.lutIntensity = 1;
  renderLibrary();
  refreshPreviewIfPaused();
}

export async function importTransitionFile(file) {
  showLibraryError("transition-error", "");
  if (!/\.png$/i.test(file.name) && file.type !== "image/png") return showLibraryError("transition-error", "trans.badExt");
  if (file.size > MAX_MASK_BYTES) return showLibraryError("transition-error", "lib.tooBig");
  const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (head.length < 8 || signature.some((b, i) => head[i] !== b)) return showLibraryError("transition-error", "trans.badPng");
  let mask;
  try {
    mask = await decodeMaskBlob(file);
  } catch (err) {
    return showLibraryError("transition-error", err instanceof FormatError ? err.code : "trans.badPng");
  }
  const item = { id: libraryId("mask"), name: baseName(file), blob: file, ...mask };
  state.customTransitions.push(item);
  await saveLibraryItem({ id: item.id, kind: "transition", name: item.name, blob: file });
  renderLibrary();
  if (state.clips.length) renderTimeline();
}

export async function importEffectFile(file) {
  showLibraryError("effect-error", "");
  if (!/\.json$/i.test(file.name)) return showLibraryError("effect-error", "effect.badExt");
  if (file.size > MAX_EFFECT_BYTES) return showLibraryError("effect-error", "lib.tooBig");
  let preset;
  try {
    preset = parseEffectPreset(await file.text());
  } catch (err) {
    return showLibraryError("effect-error", err instanceof FormatError ? err.code : "effect.badJson");
  }
  const item = { id: libraryId("fx"), ...preset };
  state.customEffects.push(item);
  await saveLibraryItem({ id: item.id, kind: "effect", ...preset });
  renderLibrary();
}

export function bindImport(buttonId, inputId, handler) {
  const input = document.getElementById(inputId);
  document.getElementById(buttonId)?.addEventListener("click", () => input?.click());
  input?.addEventListener("change", async () => {
    const file = input.files?.[0];
    input.value = "";
    if (file) await handler(file);
  });
}

export function libraryRow(label, onApply, onRemove, applyTitle) {
  const row = document.createElement("div");
  row.className = "lib-row";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "fx-item lib-apply";
  btn.textContent = label;
  btn.title = applyTitle;
  btn.addEventListener("click", onApply);
  row.appendChild(btn);
  if (onRemove) {
    const del = document.createElement("button");
    del.type = "button";
    del.className = "lib-remove";
    del.textContent = "×";
    del.title = t("lib.remove");
    del.setAttribute("aria-label", t("lib.remove") + ": " + label);
    del.addEventListener("click", onRemove);
    row.appendChild(del);
  }
  return row;
}

export function setActiveLut(id) {
  if (state.activeLutId === id) return;
  pushHistory();
  state.activeLutId = id;
  renderLibrary();
  refreshPreviewIfPaused();
}

export function applyTransitionType(value) {
  const clip = state.clips.find((item) => item.id === state.selectedClipId);
  if (!clip) return;
  const index = state.clips.indexOf(clip);
  if (index >= state.clips.length - 1) return;
  pushHistory();
  clip.transitionType = clampTransitionType(value);
  if (!clip.transitionOut) {
    const next = state.clips[index + 1];
    clip.transitionOut = Math.min(0.5, maxTransitionDuration(clip, next));
    clampAllTransitions(state.clips);
  }
  renderTimeline();
  renderInspector();
  updateTotalDuration();
  refreshPreviewIfPaused();
}

export function addEffectToSelected(fx) {
  const clip = state.clips.find((item) => item.id === state.selectedClipId);
  if (!clip) return;
  pushHistory();
  clip.effects = copyEffects(clip.effects);
  clip.effects.push({ type: fx.type, intensity: clampIntensity(fx.intensity), name: fx.name || "" });
  renderInspector();
  refreshPreviewIfPaused();
}

export function removeLibraryEntry(list, id, kind) {
  const index = list.findIndex((item) => item.id === id);
  if (index < 0) return;
  list.splice(index, 1);
  deleteLibraryItem(id);
  if (kind === "lut" && state.activeLutId === id) state.activeLutId = null;
  renderLibrary();
  if (state.clips.length) {
    renderTimeline();
    renderInspector();
  }
  refreshPreviewIfPaused();
}

export function renderLibrary() {
  if (lutSelectEl) {
    lutSelectEl.replaceChildren();
    const none = document.createElement("option");
    none.value = "";
    none.textContent = t("lut.none");
    lutSelectEl.appendChild(none);
    state.customLuts.forEach((item) => {
      const option = document.createElement("option");
      option.value = item.id;
      option.textContent = item.name;
      lutSelectEl.appendChild(option);
    });
    if (state.activeLutId && !state.customLuts.some((item) => item.id === state.activeLutId)) state.activeLutId = null;
    lutSelectEl.value = state.activeLutId || "";
  }
  if (lutIntensityEl) {
    lutIntensityEl.value = String(state.lutIntensity);
    lutIntensityEl.disabled = !state.activeLutId;
    if (lutIntensityValueEl) lutIntensityValueEl.textContent = Math.round(state.lutIntensity * 100) + "%";
  }

  const lutPool = document.getElementById("custom-luts");
  const lutList = document.getElementById("lut-library");
  [lutPool, lutList].forEach((container) => {
    if (!container) return;
    container.replaceChildren();
    state.customLuts.forEach((item) => {
      const row = libraryRow(
        item.name,
        () => setActiveLut(item.id),
        () => removeLibraryEntry(state.customLuts, item.id, "lut"),
        t("lut.apply"),
      );
      row.classList.toggle("is-active", item.id === state.activeLutId);
      if (item.id === state.activeLutId) row.querySelector("button").classList.add("is-active");
      container.appendChild(row);
    });
  });

  const transPool = document.getElementById("custom-transitions");
  if (transPool) {
    transPool.replaceChildren();
    state.customTransitions.forEach((item) => {
      transPool.appendChild(libraryRow(
        item.name,
        () => applyTransitionType("luma:" + item.id),
        () => removeLibraryEntry(state.customTransitions, item.id, "transition"),
        t("trans.apply"),
      ));
    });
  }

  const pool = document.getElementById("vfx-pool");
  if (pool) {
    pool.replaceChildren();
    BUILTIN_EFFECTS.forEach((fx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "fx-item";
      btn.dataset.vfx = fx.type;
      btn.textContent = t("vfx." + fx.type);
      btn.title = t("vfx.apply");
      btn.addEventListener("click", () => addEffectToSelected(fx));
      pool.appendChild(btn);
    });
  }
  const customPool = document.getElementById("custom-effects");
  if (customPool) {
    customPool.replaceChildren();
    state.customEffects.forEach((fx) => {
      customPool.appendChild(libraryRow(
        fx.name,
        () => addEffectToSelected(fx),
        () => removeLibraryEntry(state.customEffects, fx.id, "effect"),
        t("vfx.apply"),
      ));
    });
  }
}

export function bindLibrary() {
  bindImport("btn-import-lut", "lut-input", importLutFile);
  bindImport("btn-import-lut-pool", "lut-input", importLutFile);
  bindImport("btn-import-transition", "transition-input", importTransitionFile);
  bindImport("btn-import-effect", "effect-input", importEffectFile);
  lutSelectEl?.addEventListener("change", () => setActiveLut(lutSelectEl.value || null));
  lutIntensityEl?.addEventListener("pointerdown", beginHistoryGesture);
  lutIntensityEl?.addEventListener("keydown", beginHistoryGesture, true);
  lutIntensityEl?.addEventListener("input", () => {
    state.lutIntensity = clampIntensity(lutIntensityEl.value, 1);
    if (lutIntensityValueEl) lutIntensityValueEl.textContent = Math.round(state.lutIntensity * 100) + "%";
    refreshPreviewIfPaused();
  });
  lutIntensityEl?.addEventListener("change", () => commitHistoryGesture());
  renderLibrary();
  loadLibrary();
}

export function renderClipEffects(clip) {
  if (!clipEffectsEl) return;
  clipEffectsEl.replaceChildren();
  const effects = clip?.effects || [];
  if (!effects.length) {
    const empty = document.createElement("p");
    empty.className = "panel-note";
    empty.textContent = t("vfx.empty");
    clipEffectsEl.appendChild(empty);
    return;
  }
  effects.forEach((fx, index) => {
    const row = document.createElement("div");
    row.className = "clip-effect";
    const head = document.createElement("div");
    head.className = "slider-caption";
    const name = document.createElement("span");
    name.textContent = effectName(fx);
    const value = document.createElement("span");
    value.className = "slider-value mono";
    value.textContent = Math.round(fx.intensity * 100) + "%";
    head.append(name, value);
    const line = document.createElement("div");
    line.className = "clip-effect-line";
    const slider = document.createElement("input");
    slider.type = "range";
    slider.min = "0";
    slider.max = "1";
    slider.step = "0.05";
    slider.value = String(fx.intensity);
    slider.setAttribute("aria-label", t("vfx.intensity") + ": " + effectName(fx));
    trackHistoryGesture(slider);
    slider.addEventListener("input", () => {
      fx.intensity = clampIntensity(slider.value);
      value.textContent = Math.round(fx.intensity * 100) + "%";
      refreshPreviewIfPaused();
    });
    slider.addEventListener("change", () => commitHistoryGesture());
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "lib-remove";
    remove.textContent = "×";
    remove.title = t("vfx.remove");
    remove.setAttribute("aria-label", t("vfx.remove") + ": " + effectName(fx));
    remove.addEventListener("click", () => {
      pushHistory();
      clip.effects = copyEffects(clip.effects);
      clip.effects.splice(index, 1);
      renderClipEffects(clip);
      refreshPreviewIfPaused();
    });
    line.append(slider, remove);
    row.append(head, line);
    clipEffectsEl.appendChild(row);
  });
}
