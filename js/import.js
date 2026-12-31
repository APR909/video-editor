/** Video file import: dropzone, picker, and adding clips to the V1 timeline. */
import {
  Input, ALL_FORMATS, BlobSource, CanvasSink,
} from "./vendor/mediabunny.min.mjs";
import { clampAllTransitions } from "./logic.js";
import { isAudioFile } from "./audiotrack.js";
import {
  state, dropzone, fileInput, fileError, loadingNote, showFileError,
  timelinePanel, previewPanel, fxPanel, exportPanel, clipEffectsBlock,
  pushHistory, makeClip, buildWaveform, hydrateClip,
} from "./state.js";
import { renderTimeline, renderInspector } from "./timeline.js";
import { resetPlayhead } from "./preview.js";
import { updateExportButtons } from "./export.js";

function openFilePicker() {
  // Chrome grants file-picker activation more reliably from keyup/showPicker
  // than from a keydown handler that calls input.click() on a div.
  try {
    if (typeof fileInput.showPicker === "function") {
      fileInput.showPicker();
      return;
    }
  } catch {
    // Fall through when the browser blocks showPicker or does not support it.
  }
  fileInput.click();
}

export function bindImport() {
  dropzone.addEventListener("click", (e) => {
    if (e.target === fileInput) return;
    openFilePicker();
  });
  fileInput.addEventListener("click", (e) => e.stopPropagation());
  dropzone.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") e.preventDefault();
  });
  dropzone.addEventListener("keyup", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openFilePicker();
    }
  });
  fileInput.addEventListener("change", () => {
    if (fileInput.files.length) importFiles([...fileInput.files]);
    fileInput.value = "";
  });
  ["dragenter", "dragover"].forEach((evt) =>
    dropzone.addEventListener(evt, (e) => { e.preventDefault(); dropzone.classList.add("drag-over"); })
  );
  ["dragleave", "drop"].forEach((evt) =>
    dropzone.addEventListener(evt, (e) => { e.preventDefault(); dropzone.classList.remove("drag-over"); })
  );
  dropzone.addEventListener("drop", (e) => {
    const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith("video/"));
    if (files.length) importFiles(files);
    else if (e.dataTransfer.files.length && ![...e.dataTransfer.files].some(isAudioFile)) showFileError("import.fileError");
  });
}

export async function importFiles(files) {
  fileError.classList.add("hidden");
  state.fileErrorState = null;
  loadingNote.classList.remove("hidden");

  for (const file of files) {
    if (!file.type.startsWith("video/")) continue;
    try {
      const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
      const videoTrack = await input.getPrimaryVideoTrack();
      if (!videoTrack) throw new Error("no video track");

      const duration = await input.computeDuration();
      const width = await videoTrack.getDisplayWidth();
      const height = await videoTrack.getDisplayHeight();

      const thumbSink = new CanvasSink(videoTrack, { width: 160 });
      const thumbT = Math.min(duration * 0.1, 1);
      const thumbResult = await thumbSink.getCanvas(thumbT);
      const thumbUrl = thumbResult ? thumbResult.canvas.toDataURL("image/jpeg", 0.8) : "";

      const objectUrl = URL.createObjectURL(file);
      const media = {
        id: state.nextMediaId++,
        file, input, videoTrack, duration, width, height,
        thumbUrl, objectUrl,
      };
      media.peaks = [];
      state.mediaLibrary.push(media);
      pushHistory();
      state.clips.push(makeClip(media, 0, duration));
      buildWaveform(file).then((peaks) => {
        media.peaks = peaks;
        state.clips.filter((clip) => clip.mediaId === media.id).forEach(hydrateClip);
        renderTimeline();
      });
    } catch (err) {
      console.error(err);
      showFileError("import.readError", { name: file.name });
    }
  }

  loadingNote.classList.add("hidden");
  if (state.clips.length) {
    timelinePanel.classList.remove("hidden");
    previewPanel.classList.remove("hidden");
    fxPanel.classList.remove("hidden");
    clipEffectsBlock?.classList.remove("hidden");
    exportPanel.classList.remove("hidden");
    updateExportButtons();
    clampAllTransitions(state.clips);
    if (!state.selectedClipId) state.selectedClipId = state.clips[0].id;
    renderTimeline();
    renderInspector();
    resetPlayhead();
  }
}
