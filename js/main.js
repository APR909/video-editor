/** Editor entry point: language, keyboard shortcuts, and wiring of the feature modules. */
import { Input, ALL_FORMATS, BlobSource, CanvasSink } from "./vendor/mediabunny.min.mjs";
import { resolveLang } from "./logic.js";
import { createAudioTrack } from "./audio-ui.js";
import { createVideoTracks } from "./videotracks-ui.js";
import { createColorGradeUi } from "./colorgrade-ui.js";
import { initAssistantUi } from "./assistant-ui.js";
import {
  state, t, dropzone, shortcutsDialog, canvas, seekEl, btnPlay, timelinePanel, previewPanel,
  fxPanel, exportPanel, readStoredLang, persistLang, applyStaticI18n, showFileError,
  pushHistory, beginHistoryGesture, commitHistoryGesture, trackHistoryGesture,
  getTotalDuration, hasAnyVideo, seekMedia, undo, redo,
} from "./state.js";
import { bindImport } from "./import.js";
import {
  renderTimeline, renderInspector, currentPlayheadTime, splitAtPlayhead, rippleDeleteSelected,
  duplicateSelected, isTypingTarget, nudgePlayhead, bindTimelineButtons, updateTotalDuration,
  moveOverlayToV1,
} from "./timeline.js";
import {
  refreshPreviewIfPaused, applyActiveClipVolume, drawCurrentFrame, drawSourceTransformed,
  seekPlayheadTo, bindPreview,
} from "./preview.js";
import { bindExport, updateExportButtons } from "./export.js";
import {
  renderOverlays, renderLibrary, renderClipEffects, bindOverlays, bindFilters, bindLibrary,
} from "./library.js";

function setLang(next, { persist = true, updateUrl = false } = {}) {
  if (next !== "es" && next !== "en") return;
  state.currentLang = next;
  if (persist) persistLang(next);
  if (updateUrl) {
    try {
      const url = new URL(location.href);
      url.searchParams.set("lang", next);
      history.replaceState(null, "", url);
    } catch { /* ignore malformed URLs */ }
  }
  applyStaticI18n();
  if (state.clips.length) {
    renderTimeline();
    renderInspector();
  }
  if (state.overlays.length) renderOverlays();
  renderLibrary();
  state.audioTrack?.render();
  state.videoTracks?.render();
  state.colorGradeUi?.render();
  state.assistantUi?.renderLang();
  document.querySelectorAll(".field-error[data-key]").forEach((el) => {
    if (el.dataset.key) el.textContent = t(el.dataset.key);
  });
  const sel = state.clips.find((c) => c.id === state.selectedClipId);
  if (sel) renderClipEffects(sel);
}

// ============================================================
// LANGUAGE SWITCHER
// ============================================================
state.currentLang = resolveLang({
  search: location.search,
  stored: readStoredLang(),
  navigatorLanguage: navigator.language,
});
if (new URLSearchParams(location.search).get("lang") === state.currentLang) persistLang(state.currentLang);
applyStaticI18n();

document.querySelector(".langs")?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-lang-btn]");
  if (!button) return;
  setLang(button.dataset.langBtn, { persist: true, updateUrl: true });
});

bindImport();
bindOverlays();
bindFilters();
bindPreview();
bindExport();
bindTimelineButtons();

function toggleShortcuts(open) {
  if (!shortcutsDialog) return;
  if (open ?? !shortcutsDialog.open) shortcutsDialog.showModal();
  else shortcutsDialog.close();
}
document.getElementById("btn-shortcuts")?.addEventListener("click", () => toggleShortcuts(true));
shortcutsDialog?.addEventListener("click", (e) => {
  if (e.target === shortcutsDialog) shortcutsDialog.close();
});

document.addEventListener("keydown", (e) => {
  if (isTypingTarget(e.target) || shortcutsDialog?.open) return;
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === "z") {
    e.preventDefault();
    if (e.shiftKey) redo();
    else undo();
    return;
  }
  if (mod && e.key.toLowerCase() === "y") {
    e.preventDefault();
    redo();
    return;
  }
  if (!hasAnyVideo()) return;
  if (e.key === " " && e.target !== dropzone && !dropzone.contains(e.target)) {
    e.preventDefault();
    btnPlay.click();
    return;
  }
  if (e.key === "b" || e.key === "B") {
    e.preventDefault();
    splitAtPlayhead();
    return;
  }
  if (e.key === "Delete" || e.key === "Backspace") {
    e.preventDefault();
    rippleDeleteSelected();
    return;
  }
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    e.preventDefault();
    const step = e.shiftKey ? 1 : 1 / 30;
    nudgePlayhead(e.key === "ArrowLeft" ? -step : step);
    return;
  }
  if (mod && e.key.toLowerCase() === "d") {
    e.preventDefault();
    duplicateSelected();
    return;
  }
  if (e.key === "Home") {
    e.preventDefault();
    seekPlayheadTo(0);
  } else if (e.key === "End") {
    e.preventDefault();
    seekPlayheadTo(getTotalDuration());
  } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
    e.preventDefault();
    document.getElementById(e.key === "ArrowUp" ? "btn-prev-clip" : "btn-next-clip")?.click();
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "?" && !isTypingTarget(e.target) && !e.ctrlKey && !e.metaKey) {
    e.preventDefault();
    toggleShortcuts();
  }
});

bindLibrary();

// ============================================================
// AUDIO TRACK (A2) — independent music/voice clips mixed with A1
// ============================================================

state.audioTrack = createAudioTrack({
  t,
  pushHistory,
  beginGesture: beginHistoryGesture,
  commitGesture: commitHistoryGesture,
  trackGesture: trackHistoryGesture,
  videoDuration: () => (hasAnyVideo() ? getTotalDuration() : 0),
  playhead: () => currentPlayheadTime(),
  isPlaying: () => state.isPlaying,
  applyVideoVolume: () => applyActiveClipVolume(),
  onSelectAudio: () => {
    state.v1SelectionActive = false;
    renderTimeline();
    state.videoTracks?.clearSelection();
    state.videoTracks?.render();
    renderInspector();
  },
  refresh: () => {
    state.audioTrack.render();
    document.dispatchEvent(new Event("timeline-layout"));
  },
});
state.audioTrack.render();

state.videoTracks = createVideoTracks({
  t,
  pushHistory,
  beginGesture: beginHistoryGesture,
  commitGesture: commitHistoryGesture,
  totalDuration: () => getTotalDuration(),
  drawTransformed: drawSourceTransformed,
  seekMedia,
  createCanvasSink: (track, width) => new CanvasSink(track, { width }),
  moveOverlayToV1: () => moveOverlayToV1(),
  probeVideoFile: async (file) => {
    try {
      const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
      const videoTrack = await input.getPrimaryVideoTrack();
      if (!videoTrack) return null;
      const duration = await input.computeDuration();
      const width = await videoTrack.getDisplayWidth();
      const height = await videoTrack.getDisplayHeight();
      const objectUrl = URL.createObjectURL(file);
      return {
        mediaId: state.nextMediaId++, input, videoTrack, duration, width, height, objectUrl,
      };
    } catch (err) {
      console.error(err);
      showFileError("import.mediaError");
      return null;
    }
  },
  onSelectOverlay: () => {
    state.v1SelectionActive = false;
    renderTimeline();
    state.audioTrack?.clearSelection();
    state.audioTrack?.render();
    renderInspector();
  },
  refreshPreview: () => {
    const cur = parseFloat(seekEl.value) || 0;
    state.videoTracks.seekTo(cur).then(() => drawCurrentFrame()).catch(() => {});
  },
  refresh: () => {
    if (hasAnyVideo()) {
      timelinePanel.classList.remove("hidden");
      previewPanel.classList.remove("hidden");
      fxPanel.classList.remove("hidden");
      exportPanel.classList.remove("hidden");
      if (!state.clips.length) {
        const d = state.videoTracks.firstDimensions();
        if (d) { canvas.width = d.width; canvas.height = d.height; }
      }
    }
    updateTotalDuration();
    updateExportButtons();
    state.audioTrack?.render();
    state.videoTracks?.render();
    document.dispatchEvent(new Event("timeline-layout"));
    const cur = parseFloat(seekEl.value) || 0;
    state.videoTracks.seekTo(cur).then(() => drawCurrentFrame()).catch(() => {});
  },
});
state.videoTracks.render();

state.colorGradeUi = createColorGradeUi({
  t,
  pushHistory,
  beginGesture: beginHistoryGesture,
  commitGesture: commitHistoryGesture,
  trackGesture: trackHistoryGesture,
  onChange: () => refreshPreviewIfPaused(),
});

state.assistantUi = initAssistantUi();
