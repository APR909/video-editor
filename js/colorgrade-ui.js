// Interactive Lift/Gamma/Gain color wheels and RGB curves UI.
import {
  CURVE_CHANNELS, WHEEL_NAMES, defaultColorGrade, defaultCurve, defaultWheel,
  cloneColorGrade, clamp01, clampWheelPoint, evalCurve, buildColorGradeLuts, applyColorGradeLuts,
} from "./colorgrade.js";

export function createColorGradeUi(api) {
  const t = (key) => api.t(key);
  let state = defaultColorGrade();
  let activeChannel = "master";
  let cachedLuts = null;

  const wheelsEl = document.getElementById("color-wheels");
  const curveCanvas = document.getElementById("curve-canvas");
  const curveTabsEl = document.getElementById("curve-tabs");
  const curveResetBtn = document.getElementById("btn-curve-reset");

  function rebuildLuts() {
    cachedLuts = buildColorGradeLuts(state);
  }

  function snapshot() {
    return cloneColorGrade(state);
  }

  function restore(snap) {
    state = cloneColorGrade(snap || defaultColorGrade());
    rebuildLuts();
    render();
  }

  function applyToCanvas(canvas) {
    if (!cachedLuts) return;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    applyColorGradeLuts(img.data, cachedLuts);
    ctx.putImageData(img, 0, 0);
  }

  // ---- Color Wheels ----
  function drawWheelCanvas(canvas, w) {
    const size = canvas.width;
    const cx = size / 2;
    const cy = size / 2;
    const rad = size / 2 - 4;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, size, size);

    // Draw hue-saturation disc.
    const img = ctx.createImageData(size, size);
    const d = img.data;
    for (let py = 0; py < size; py++) {
      for (let px = 0; px < size; px++) {
        const dx = (px - cx) / rad;
        const dy = (py - cy) / rad;
        const dist = Math.hypot(dx, dy);
        if (dist > 1) continue;
        const angle = Math.atan2(dy, dx);
        const r = 128 + 127 * dist * Math.cos(angle);
        const g = 128 + 127 * dist * Math.cos(angle - (2 * Math.PI) / 3);
        const b = 128 + 127 * dist * Math.cos(angle + (2 * Math.PI) / 3);
        const idx = (py * size + px) * 4;
        d[idx] = Math.max(0, Math.min(255, r));
        d[idx + 1] = Math.max(0, Math.min(255, g));
        d[idx + 2] = Math.max(0, Math.min(255, b));
        d[idx + 3] = 220;
      }
    }
    ctx.putImageData(img, 0, 0);

    // Ring + crosshair.
    ctx.strokeStyle = "rgba(255,255,255,0.22)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - 5, cy); ctx.lineTo(cx + 5, cy);
    ctx.moveTo(cx, cy - 5); ctx.lineTo(cx, cy + 5);
    ctx.stroke();

    // Handle dot.
    const hx = cx + w.x * rad;
    const hy = cy + w.y * rad;
    ctx.fillStyle = "#fff";
    ctx.strokeStyle = "#111";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(hx, hy, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  function renderWheels() {
    if (!wheelsEl) return;
    wheelsEl.replaceChildren();
    for (const key of WHEEL_NAMES) {
      const w = state.wheels[key];
      const card = document.createElement("div");
      card.className = "wheel-card";
      card.dataset.wheel = key;

      const head = document.createElement("div");
      head.className = "wheel-head";
      const label = document.createElement("span");
      label.className = "ctrl-label";
      label.textContent = t("grade." + key);
      const reset = document.createElement("button");
      reset.type = "button";
      reset.className = "wheel-reset";
      reset.dataset.wheelReset = key;
      reset.textContent = "↺";
      reset.title = t("grade.reset");
      reset.setAttribute("aria-label", t("grade.reset") + " " + t("grade." + key));
      reset.addEventListener("click", () => {
        api.pushHistory();
        state.wheels[key] = defaultWheel();
        rebuildLuts();
        renderWheels();
        api.onChange();
      });
      head.append(label, reset);

      const canvas = document.createElement("canvas");
      canvas.className = "wheel-canvas";
      canvas.width = 76;
      canvas.height = 76;
      canvas.dataset.wheelCanvas = key;
      canvas.setAttribute("aria-label", t("grade." + key));
      drawWheelCanvas(canvas, w);

      const updateFromEvent = (e) => {
        const rect = canvas.getBoundingClientRect();
        const rad = Math.max(1, rect.width / 2 - 4);
        const nx = (e.clientX - (rect.left + rect.width / 2)) / rad;
        const ny = (e.clientY - (rect.top + rect.height / 2)) / rad;
        const p = clampWheelPoint(nx, ny);
        w.x = p.x;
        w.y = p.y;
        rebuildLuts();
        drawWheelCanvas(canvas, w);
        api.onChange();
      };
      canvas.addEventListener("pointerdown", (e) => {
        if (e.button !== 0 && e.pointerType === "mouse") return;
        api.beginGesture();
        canvas.setPointerCapture(e.pointerId);
        updateFromEvent(e);
      });
      canvas.addEventListener("pointermove", (e) => {
        if (!canvas.hasPointerCapture(e.pointerId)) return;
        updateFromEvent(e);
      });
      const endDrag = (e) => {
        if (!canvas.hasPointerCapture?.(e.pointerId)) return;
        canvas.releasePointerCapture(e.pointerId);
        api.commitGesture();
      };
      canvas.addEventListener("pointerup", endDrag);
      canvas.addEventListener("pointercancel", endDrag);
      canvas.addEventListener("dblclick", () => {
        api.pushHistory();
        w.x = 0; w.y = 0;
        rebuildLuts();
        drawWheelCanvas(canvas, w);
        api.onChange();
      });

      const luma = document.createElement("input");
      luma.type = "range";
      luma.className = "wheel-luma";
      luma.min = "-1";
      luma.max = "1";
      luma.step = "0.02";
      luma.value = String(w.luma);
      luma.dataset.wheelLuma = key;
      luma.setAttribute("aria-label", t("grade." + key) + " " + t("grade.luma"));
      api.trackGesture(luma);
      luma.addEventListener("input", () => {
        w.luma = Number(luma.value) || 0;
        rebuildLuts();
        api.onChange();
      });
      luma.addEventListener("change", () => api.commitGesture());

      card.append(head, canvas, luma);
      wheelsEl.appendChild(card);
    }
  }

  // ---- Curves ----
  const CHANNEL_COLORS = { master: "#e6e6e6", r: "#ff5c5c", g: "#57d97a", b: "#5aa9ff" };

  function drawCurveCanvas() {
    if (!curveCanvas) return;
    const w = curveCanvas.width;
    const h = curveCanvas.height;
    const pad = 8;
    const innerW = w - pad * 2;
    const innerH = h - pad * 2;
    const ctx = curveCanvas.getContext("2d");
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#121215";
    ctx.fillRect(0, 0, w, h);

    // 4x4 grid + identity diagonal.
    ctx.strokeStyle = "rgba(255,255,255,0.08)";
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const gx = pad + (innerW * i) / 4;
      const gy = pad + (innerH * i) / 4;
      ctx.beginPath(); ctx.moveTo(gx, pad); ctx.lineTo(gx, h - pad); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(pad, gy); ctx.lineTo(w - pad, gy); ctx.stroke();
    }
    ctx.strokeStyle = "rgba(255,255,255,0.16)";
    ctx.beginPath();
    ctx.moveTo(pad, h - pad);
    ctx.lineTo(w - pad, pad);
    ctx.stroke();

    // Draw inactive channels faintly, then active channel bright.
    const order = [...CURVE_CHANNELS.filter((c) => c !== activeChannel), activeChannel];
    for (const ch of order) {
      const pts = state.curves[ch];
      const active = ch === activeChannel;
      ctx.strokeStyle = CHANNEL_COLORS[ch];
      ctx.globalAlpha = active ? 1 : 0.25;
      ctx.lineWidth = active ? 2 : 1;
      ctx.beginPath();
      for (let px = 0; px <= innerW; px += 2) {
        const x = px / innerW;
        const y = evalCurve(pts, x);
        const cx = pad + px;
        const cy = pad + (1 - y) * innerH;
        if (px === 0) ctx.moveTo(cx, cy);
        else ctx.lineTo(cx, cy);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // Control points for active channel.
    for (const p of state.curves[activeChannel]) {
      const cx = pad + p.x * innerW;
      const cy = pad + (1 - p.y) * innerH;
      ctx.fillStyle = CHANNEL_COLORS[activeChannel];
      ctx.strokeStyle = "#111";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }

  let dragIndex = -1;
  function curveCoords(e) {
    const rect = curveCanvas.getBoundingClientRect();
    const pad = 8 * (rect.width / curveCanvas.width);
    const x = clamp01((e.clientX - rect.left - pad) / Math.max(1, rect.width - pad * 2));
    const y = clamp01(1 - (e.clientY - rect.top - pad) / Math.max(1, rect.height - pad * 2));
    return { x, y };
  }

  if (curveCanvas) {
    curveCanvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      const { x, y } = curveCoords(e);
      const pts = state.curves[activeChannel];
      let hit = -1;
      let best = 0.08;
      for (let i = 0; i < pts.length; i++) {
        const d = Math.hypot(pts[i].x - x, pts[i].y - y);
        if (d < best) { best = d; hit = i; }
      }
      api.beginGesture();
      if (hit === -1 && pts.length < 8) {
        const nx = Math.max(0.03, Math.min(0.97, x));
        pts.push({ x: nx, y });
        pts.sort((a, b) => a.x - b.x);
        hit = pts.findIndex((p) => p.x === nx && p.y === y);
      }
      dragIndex = hit;
      curveCanvas.setPointerCapture(e.pointerId);
      if (dragIndex >= 0) {
        if (dragIndex === 0) pts[0].y = y;
        else if (dragIndex === pts.length - 1) pts[dragIndex].y = y;
        else {
          const minX = pts[dragIndex - 1].x + 0.02;
          const maxX = pts[dragIndex + 1].x - 0.02;
          pts[dragIndex].x = Math.max(minX, Math.min(maxX, x));
          pts[dragIndex].y = y;
        }
        rebuildLuts();
        drawCurveCanvas();
        api.onChange();
      }
    });
    curveCanvas.addEventListener("pointermove", (e) => {
      if (dragIndex < 0 || !curveCanvas.hasPointerCapture(e.pointerId)) return;
      const { x, y } = curveCoords(e);
      const pts = state.curves[activeChannel];
      if (dragIndex === 0 || dragIndex === pts.length - 1) {
        pts[dragIndex].y = y;
      } else {
        const minX = pts[dragIndex - 1].x + 0.02;
        const maxX = pts[dragIndex + 1].x - 0.02;
        pts[dragIndex].x = Math.max(minX, Math.min(maxX, x));
        pts[dragIndex].y = y;
      }
      rebuildLuts();
      drawCurveCanvas();
      api.onChange();
    });
    const endCurve = (e) => {
      if (dragIndex < 0) return;
      dragIndex = -1;
      if (curveCanvas.hasPointerCapture?.(e.pointerId)) curveCanvas.releasePointerCapture(e.pointerId);
      api.commitGesture();
    };
    curveCanvas.addEventListener("pointerup", endCurve);
    curveCanvas.addEventListener("pointercancel", endCurve);
    curveCanvas.addEventListener("dblclick", (e) => {
      const { x, y } = curveCoords(e);
      const pts = state.curves[activeChannel];
      for (let i = 1; i < pts.length - 1; i++) {
        if (Math.hypot(pts[i].x - x, pts[i].y - y) < 0.08) {
          api.pushHistory();
          pts.splice(i, 1);
          rebuildLuts();
          drawCurveCanvas();
          api.onChange();
          return;
        }
      }
    });
  }

  function renderCurveTabs() {
    if (!curveTabsEl) return;
    curveTabsEl.querySelectorAll("[data-curve-ch]").forEach((btn) => {
      const on = btn.dataset.curveCh === activeChannel;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-pressed", String(on));
    });
  }

  curveTabsEl?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-curve-ch]");
    if (!btn) return;
    activeChannel = btn.dataset.curveCh;
    renderCurveTabs();
    drawCurveCanvas();
  });

  curveResetBtn?.addEventListener("click", () => {
    api.pushHistory();
    state.curves[activeChannel] = defaultCurve();
    rebuildLuts();
    drawCurveCanvas();
    api.onChange();
  });

  function render() {
    renderWheels();
    renderCurveTabs();
    drawCurveCanvas();
  }

  render();

  return {
    snapshot,
    restore,
    render,
    applyToCanvas,
    hasGrade: () => Boolean(cachedLuts),
  };
}
