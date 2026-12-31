const { test, expect } = require("@playwright/test");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const fixturesDir = path.join(__dirname, "fixtures");
const sampleA = path.join(fixturesDir, "sample-a.mp4");
const sampleB = path.join(fixturesDir, "sample-b.mp4");
const sampleLong = path.join(fixturesDir, "sample-long.mp4");

function generateClip(file, color, seconds) {
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", `color=c=${color}:s=320x240:d=${seconds}:r=20`,
    "-f", "lavfi", "-i", `sine=f=440:d=${seconds}`,
    "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac",
    "-movflags", "+faststart", file,
  ], { stdio: "ignore" });
}

test.beforeAll(() => {
  fs.mkdirSync(fixturesDir, { recursive: true });
  if (!fs.existsSync(sampleA)) generateClip(sampleA, "red", 2);
  if (!fs.existsSync(sampleB)) generateClip(sampleB, "blue", 2);
  if (!fs.existsSync(sampleLong)) generateClip(sampleLong, "green", 12);
});

function attachErrorGuards(page) {
  const errors = [];
  page.on("pageerror", (err) => errors.push(String(err)));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  page.addInitScript(() => {
    window.__unhandled = [];
    window.addEventListener("unhandledrejection", (event) => {
      window.__unhandled.push(String(event.reason));
    });
  });
  return errors;
}

async function canvasSignature(page) {
  return page.evaluate(() => {
    const canvas = document.getElementById("preview-canvas");
    const ctx = canvas.getContext("2d");
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let sum = 0;
    for (let i = 0; i < data.length; i += 16) sum = (sum + data[i] + data[i + 1] * 3 + data[i + 2] * 7) % 1000000007;
    return sum;
  });
}

async function loadClip(page, file) {
  await page.setInputFiles("#file-input", file);
  await expect(page.locator("#preview-panel")).toBeVisible();
  await expect(page.locator("#clip-list .clip-row")).toHaveCount(1);
  await page.waitForFunction(() => {
    const canvas = document.getElementById("preview-canvas");
    const ctx = canvas.getContext("2d");
    const pixel = ctx.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data;
    return pixel[0] + pixel[1] + pixel[2] > 20;
  });
}

test.describe("editor polish", () => {
  test("loads a clip, redraws paused preview, clamps fades, switches language, keyboard dropzone, cancels export", async ({ page }, testInfo) => {
    const errors = attachErrorGuards(page);
    await page.goto("/?lang=es");
    await expect(page.locator("html")).toHaveAttribute("lang", "es");
    await expect(page.locator("h2").first()).toHaveText("Importar vídeo");
    await expect(page.locator("#dropzone")).toHaveAttribute("tabindex", "0");
    await expect(page.locator("#dropzone")).toHaveAttribute("role", "button");
    await expect(page.locator("#dropzone")).toHaveAttribute("aria-label", /Importar vídeos/);

    await page.locator("[data-lang-btn='en']").focus();
    await page.keyboard.press("Tab");
    await expect(page.locator("#dropzone")).toBeFocused();
    const focusOutline = await page.locator("#dropzone").evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(focusOutline).not.toBe("none");

    const [enterChooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.keyboard.press("Enter"),
    ]);
    expect(enterChooser).toBeTruthy();

    await page.locator("#dropzone").focus();
    const [spaceChooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.keyboard.press("Space"),
    ]);
    expect(spaceChooser).toBeTruthy();

    await loadClip(page, sampleA);
    await expect(page.locator(".clip-name")).toHaveText("sample-a.mp4");

    const beforeFilter = await canvasSignature(page);
    await page.selectOption("#filter-preset", "bw");
    await expect.poll(async () => canvasSignature(page)).not.toBe(beforeFilter);

    await page.click("#btn-add-overlay");
    const beforeText = await canvasSignature(page);
    await page.fill(".ov-text", "Hola mundo");
    await expect.poll(async () => canvasSignature(page)).not.toBe(beforeText);

    await page.setInputFiles("#file-input", sampleB);
    await expect(page.locator("#clip-list .clip-row")).toHaveCount(2);
    const fade = page.locator(".clip-trans").first();
    await fade.evaluate((el) => {
      el.value = el.max;
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.locator(".trim-end").first().fill("1.0");
    await page.locator(".trim-end").first().dispatchEvent("change");
    await expect(page.locator(".clip-trans").first()).toHaveJSProperty("max", "0.50");
    const fadeValue = Number(await page.locator(".clip-trans").first().inputValue());
    expect(fadeValue).toBeLessThanOrEqual(0.5);

    await page.locator("[data-lang-btn='en']").click();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page).toHaveTitle("Video Editor");
    await expect(page.locator("h2").first()).toHaveText("Import video");
    await expect(page.locator("#clip-list .clip-row")).toHaveCount(2);
    await expect(page.locator(".ov-text")).toHaveValue("Hola mundo");

    await page.locator("[data-lang-btn='es']").click();
    await expect(page.locator("h2").first()).toHaveText("Importar vídeo");
    await expect(page.locator("#clip-list .clip-row")).toHaveCount(2);

    page.once("dialog", (dialog) => dialog.accept()); // clips are loaded: leaving asks for confirmation
    await page.goto("/?lang=en");
    await loadClip(page, sampleLong);
    let downloaded = false;
    page.on("download", () => { downloaded = true; });
    await page.click("#btn-export");
    await expect(page.locator("#btn-cancel-export")).toBeVisible();
    await page.click("#btn-cancel-export");
    await expect(page.locator("#export-status")).toHaveText("Export cancelled");
    await expect(page.locator("#btn-export")).toBeEnabled();
    await expect(page.locator("#btn-cancel-export")).toBeHidden();
    expect(downloaded).toBe(false);

    const unhandled = await page.evaluate(() => window.__unhandled || []);
    expect(unhandled, unhandled.join("\n")).toEqual([]);
    expect(errors, errors.join("\n")).toEqual([]);

    const shotName = testInfo.project.name.includes("mobile")
      ? "mobile-en.png"
      : "desktop-en.png";
    await page.screenshot({ path: `/opt/cursor/artifacts/${shotName}`, fullPage: true });
  });

  test("splits a clip at the playhead and undoes the cut", async ({ page }) => {
    const errors = attachErrorGuards(page);
    await page.goto("/?lang=es");
    await loadClip(page, sampleA);
    await page.locator("#seek").evaluate((el) => {
      el.value = "1";
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await page.click("#btn-split");
    await expect(page.locator("#clip-list .clip-row")).toHaveCount(2);
    await expect(page.locator("#total-duration")).toHaveText("0:02");
    await page.click("#btn-undo");
    await expect(page.locator("#clip-list .clip-row")).toHaveCount(1);

    const speed = page.locator("#clip-inspector input").first();
    await speed.evaluate((el) => {
      el.value = "2";
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await expect(page.locator("#total-duration")).toHaveText("0:01");

    const unhandled = await page.evaluate(() => window.__unhandled || []);
    expect(unhandled, unhandled.join("\n")).toEqual([]);
    expect(errors, errors.join("\n")).toEqual([]);
  });

  test("paused preview redraws when overlay size changes", async ({ page }) => {
    const errors = attachErrorGuards(page);
    await page.goto("/?lang=es");
    await loadClip(page, sampleA);
    await page.click("#btn-add-overlay");
    const before = await canvasSignature(page);
    await page.locator(".ov-size").evaluate((el) => {
      el.value = "2";
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await expect.poll(async () => canvasSignature(page)).not.toBe(before);
    const unhandled = await page.evaluate(() => window.__unhandled || []);
    expect(unhandled, unhandled.join("\n")).toEqual([]);
    expect(errors, errors.join("\n")).toEqual([]);
  });

  test("shows a waveform for a clip with audio", async ({ page }) => {
    const errors = attachErrorGuards(page);
    await page.goto("/?lang=es");
    await loadClip(page, sampleA);
    const wave = page.locator(".clip-wave");
    await expect(wave).toBeVisible();
    const painted = await wave.evaluate((canvas) => {
      const data = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
      let bright = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] > 80) bright++;
      }
      return bright;
    });
    expect(painted).toBeGreaterThan(10);
    const unhandled = await page.evaluate(() => window.__unhandled || []);
    expect(unhandled, unhandled.join("\n")).toEqual([]);
    expect(errors, errors.join("\n")).toEqual([]);
  });

  test("paused preview redraws when hue or vignette changes", async ({ page }) => {
    const errors = attachErrorGuards(page);
    await page.goto("/?lang=es");
    await loadClip(page, sampleA);
    const beforeHue = await canvasSignature(page);
    await page.locator("#filter-hue").evaluate((el) => {
      el.value = "80";
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await expect.poll(async () => canvasSignature(page)).not.toBe(beforeHue);
    const beforeVignette = await canvasSignature(page);
    await page.locator("#filter-vignette").evaluate((el) => {
      el.value = "60";
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await expect.poll(async () => canvasSignature(page)).not.toBe(beforeVignette);
    const unhandled = await page.evaluate(() => window.__unhandled || []);
    expect(unhandled, unhandled.join("\n")).toEqual([]);
    expect(errors, errors.join("\n")).toEqual([]);
  });

  test("escapes clip names and overlay text instead of injecting HTML", async ({ page }) => {
    const errors = attachErrorGuards(page);
    const xssClip = {
      name: "clip<img src=x onerror=alert(1)>.mp4",
      mimeType: "video/mp4",
      buffer: fs.readFileSync(sampleA),
    };
    page.on("dialog", async (dialog) => {
      errors.push("dialog:" + dialog.message());
      await dialog.dismiss();
    });

    await page.goto("/?lang=es");
    await page.setInputFiles("#file-input", xssClip);
    await expect(page.locator(".clip-name")).toHaveText("clip<img src=x onerror=alert(1)>.mp4");
    await expect(page.locator("#clip-list img.clip-thumb")).toHaveCount(1);
    expect(await page.locator("#clip-list").innerHTML()).not.toContain("<img src=x");

    await page.click("#btn-add-overlay");
    await page.fill(".ov-text", "<img src=x onerror=alert(1)>");
    await expect(page.locator(".ov-text")).toHaveValue("<img src=x onerror=alert(1)>");
    expect(await page.locator("#overlay-list img").count()).toBe(0);

    const unhandled = await page.evaluate(() => window.__unhandled || []);
    expect(unhandled, unhandled.join("\n")).toEqual([]);
    expect(errors, errors.join("\n")).toEqual([]);
  });

  test("desktop Spanish landing screenshot", async ({ page }, testInfo) => {
    test.skip(testInfo.project.name.includes("mobile"), "desktop screenshot only");
    const errors = attachErrorGuards(page);
    await page.goto("/?lang=es");
    await expect(page.locator("h2").first()).toHaveText("Importar vídeo");
    await page.screenshot({ path: "/opt/cursor/artifacts/desktop-es.png", fullPage: true });
    const unhandled = await page.evaluate(() => window.__unhandled || []);
    expect(unhandled).toEqual([]);
    expect(errors).toEqual([]);
  });
  test("quality of life: inspector labels, slider values, reset and undo", async ({ page }) => {
    const errors = attachErrorGuards(page);
    await page.goto("/?lang=es");
    await expect(page.locator("#inspector-empty")).toBeVisible();
    await expect(page.locator("#timeline-empty")).toBeVisible();
    await loadClip(page, sampleA);
    await page.setInputFiles("#file-input", sampleB);
    await expect(page.locator("#clip-list .clip-row")).toHaveCount(2);
    await expect(page.locator("#inspector-empty")).toBeHidden();
    await expect(page.locator("#timeline-empty")).toBeHidden();

    const controls = page.locator("#clip-inspector .clip-controls");
    await expect(controls.locator(".ctrl-label")).toHaveText(["Transición", "Entrada", "Salida", "Volumen"]);
    const speed = page.locator("#clip-inspector label input[type=range]").first();
    const speedValue = page.locator("#clip-inspector label .slider-value").first();
    await expect(speedValue).toHaveText("1.00×");

    await speed.focus();
    await speed.press("End");
    await expect(speed).not.toHaveValue("1");
    await expect(speedValue).not.toHaveText("1.00×");
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press("Control+z");
    await expect(page.locator("#clip-inspector label input[type=range]").first()).toHaveValue("1");

    const speedAgain = page.locator("#clip-inspector label input[type=range]").first();
    await speedAgain.evaluate((el) => {
      el.value = "2";
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await speedAgain.dblclick();
    await expect(page.locator("#clip-inspector label input[type=range]").first()).toHaveValue("1");
    await expect(page.locator("#total-duration")).toHaveText("0:04");

    await page.locator("[data-lang-btn='en']").click();
    await expect(controls.locator(".ctrl-label")).toHaveText(["Transition", "In", "Out", "Volume"]);

    const unhandled = await page.evaluate(() => window.__unhandled || []);
    expect(unhandled, unhandled.join("\n")).toEqual([]);
    expect(errors, errors.join("\n")).toEqual([]);
  });

  test("quality of life: shortcuts, help overlay, duplicate, zoom and snapping", async ({ page }) => {
    const errors = attachErrorGuards(page);
    await page.goto("/?lang=es");
    await loadClip(page, sampleLong);
    await page.evaluate(() => document.activeElement.blur());
    const tc = page.locator("#timeline-tc");

    await page.keyboard.press("End");
    await expect(tc).not.toHaveText("00:00:00:00");
    const endText = await tc.textContent();
    await page.keyboard.press("Home");
    await expect(tc).toHaveText("00:00:00:00");
    await page.keyboard.press("Shift+ArrowRight");
    await expect(tc).toHaveText("00:00:01:00");
    await page.keyboard.press("End");
    await expect(tc).toHaveText(endText);

    await page.keyboard.press("?");
    await expect(page.locator("#shortcuts-dialog")).toBeVisible();
    await page.keyboard.press("b");
    await expect(page.locator("#clip-list .clip-row")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.locator("#shortcuts-dialog")).toBeHidden();
    await page.click("#btn-shortcuts");
    await expect(page.locator("#shortcuts-dialog")).toBeVisible();
    await page.locator("#shortcuts-dialog form button").click();
    await expect(page.locator("#shortcuts-dialog")).toBeHidden();

    await page.locator(".ov-text").count();
    await page.click("#btn-duplicate");
    await expect(page.locator("#clip-list .clip-row")).toHaveCount(2);
    await page.keyboard.press("Control+d");
    await expect(page.locator("#clip-list .clip-row")).toHaveCount(3);
    await page.keyboard.press("Control+z");
    await expect(page.locator("#clip-list .clip-row")).toHaveCount(2);

    const canvasWidth = () => page.locator("#track-canvas").evaluate((el) => el.getBoundingClientRect().width);
    const bodyWidth = await page.locator("#track-body").evaluate((el) => el.clientWidth);
    expect(await canvasWidth()).toBeLessThanOrEqual(bodyWidth + 1);
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press("+");
    await expect.poll(canvasWidth).toBeGreaterThan(bodyWidth * 1.2);
    await page.keyboard.press("Shift+Z");
    await expect.poll(canvasWidth).toBeLessThanOrEqual(bodyWidth + 1);
    await page.click("#btn-zoom-in");
    await expect.poll(canvasWidth).toBeGreaterThan(bodyWidth * 1.2);
    await page.click("#btn-zoom-fit");
    await expect.poll(canvasWidth).toBeLessThanOrEqual(bodyWidth + 1);

    const rows = page.locator("#clip-list .clip-row");
    const firstLen = parseFloat(await rows.first().getAttribute("data-length"));
    const dur = parseFloat(await page.locator("#seek").getAttribute("max"));
    const ruler = await page.locator("#ruler-inner").boundingBox();
    const x = ruler.x + ruler.width * (firstLen / dur) + 4;
    await expect(page.locator("#btn-snap")).toHaveAttribute("aria-pressed", "true");
    await page.mouse.click(x, ruler.y + 8);
    await expect.poll(async () => parseFloat(await page.locator("#seek").inputValue())).toBeCloseTo(firstLen, 2);
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press("n");
    await expect(page.locator("#btn-snap")).toHaveAttribute("aria-pressed", "false");
    await page.mouse.click(x, ruler.y + 8);
    await expect.poll(async () => parseFloat(await page.locator("#seek").inputValue())).toBeGreaterThan(firstLen + 0.005);

    const unhandled = await page.evaluate(() => window.__unhandled || []);
    expect(unhandled, unhandled.join("\n")).toEqual([]);
    expect(errors, errors.join("\n")).toEqual([]);
  });

  test("quality of life: warns before leaving with clips loaded", async ({ page }) => {
    await page.goto("/?lang=es");
    const unloadPrevented = () => page.evaluate(() => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    });
    expect(await unloadPrevented()).toBe(false);
    await loadClip(page, sampleA);
    expect(await unloadPrevented()).toBe(true);
  });
  const patternClip = path.join(fixturesDir, "pattern.mp4");
  function ensurePatternClip() {
    if (fs.existsSync(patternClip)) return;
    execFileSync("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=20:duration=2",
      "-f", "lavfi", "-i", "sine=f=440:d=2", "-shortest",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart", patternClip,
    ], { stdio: "ignore" });
  }

  function previewPixels(page) {
    return page.evaluate(() => {
      const c = document.getElementById("preview-canvas");
      return Array.from(c.getContext("2d").getImageData(0, 0, c.width, c.height).data);
    });
  }

  function pixelDiff(a, b) {
    let changed = 0;
    for (let i = 0; i < a.length; i += 4) {
      if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 24) changed++;
    }
    return changed / (a.length / 4);
  }

  function frameStats(file) {
    const raw = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 64 * 1024 * 1024 });
    const px = [];
    for (let i = 0; i < raw.length; i += 3) px.push(raw[i], raw[i + 1], raw[i + 2], 255);
    return px;
  }

  async function exportTo(page, target) {
    const downloadPromise = page.waitForEvent("download", { timeout: 60000 });
    await page.click("#btn-export");
    const download = await downloadPromise;
    await fs.promises.copyFile(await download.path(), target);
  }

  test("custom LUT: import, apply, undo, reject bad files, persist and export", async ({ page }, testInfo) => {
    const errors = attachErrorGuards(page);
    ensurePatternClip();
    await page.goto("/?lang=es");
    await loadClip(page, patternClip);
    const before = await previewPixels(page);

    await page.setInputFiles("#lut-input", path.join(__dirname, "..", "samples", "negativo.cube"));
    await expect(page.locator("#lut-select option")).toHaveCount(2);
    await expect.poll(async () => pixelDiff(before, await previewPixels(page))).toBeGreaterThan(0.5);
    const withLut = await previewPixels(page);

    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press("Control+z");
    await expect.poll(async () => pixelDiff(before, await previewPixels(page))).toBeLessThan(0.01);
    await page.keyboard.press("Control+Shift+z");
    await expect.poll(async () => pixelDiff(withLut, await previewPixels(page))).toBeLessThan(0.01);

    await page.setInputFiles("#lut-input", { name: "roto.cube", mimeType: "text/plain", buffer: Buffer.from("LUT_3D_SIZE 2\n0 0 0\n") });
    await expect(page.locator("#lut-error")).toBeVisible();
    await expect(page.locator("#lut-error")).toContainText("no coincide");
    await page.setInputFiles("#lut-input", { name: "nota.txt", mimeType: "text/plain", buffer: Buffer.from("LUT_3D_SIZE 2") });
    await expect(page.locator("#lut-error")).toContainText(".cube");
    await expect(page.locator("#lut-select option")).toHaveCount(2);

    const exported = testInfo.outputPath("lut-export.mp4");
    await exportTo(page, exported);
    const plain = testInfo.outputPath("plain-export.mp4");
    await page.locator("#lut-select").selectOption("");
    await expect.poll(async () => pixelDiff(before, await previewPixels(page))).toBeLessThan(0.01);
    await exportTo(page, plain);
    expect(pixelDiff(frameStats(plain), frameStats(exported))).toBeGreaterThan(0.5);

    page.once("dialog", (dialog) => dialog.accept());
    await page.reload();
    await expect(page.locator("#custom-luts .lib-apply")).toHaveText(["Negativo"]);
    await page.locator("#custom-luts .lib-remove").click();
    await expect(page.locator("#custom-luts .lib-apply")).toHaveCount(0);

    const unhandled = await page.evaluate(() => window.__unhandled || []);
    expect(unhandled, unhandled.join("\n")).toEqual([]);
    expect(errors.filter((e) => !e.includes("willReadFrequently") && !e.includes("Unable to decode audio data")), errors.join("\n")).toEqual([]);
  });

  test("video effects: built-in and imported effects change the clip, undo, and export", async ({ page }, testInfo) => {
    test.setTimeout(240000); // 7 effects x apply/remove + 2 exports
    const errors = attachErrorGuards(page);
    ensurePatternClip();
    await page.goto("/?lang=es");
    await loadClip(page, patternClip);
    const before = await previewPixels(page);
    await expect(page.locator("#vfx-pool .fx-item")).toHaveCount(7);

    for (const type of ["blur", "vignette", "grain", "pixelate", "chroma", "mirror", "sharpen"]) {
      await page.click(`#vfx-pool [data-vfx="${type}"]`);
      await expect(page.locator("#clip-effects .clip-effect")).toHaveCount(1);
      await expect.poll(async () => pixelDiff(before, await previewPixels(page)), type).toBeGreaterThan(0.02);
      await page.locator("#clip-effects .lib-remove").click();
      await expect(page.locator("#clip-effects .clip-effect")).toHaveCount(0);
      await expect.poll(async () => pixelDiff(before, await previewPixels(page)), type).toBeLessThan(0.01);
    }

    await page.click('#vfx-pool [data-vfx="pixelate"]');
    await expect.poll(async () => pixelDiff(before, await previewPixels(page))).toBeGreaterThan(0.02);
    const pixelated = await previewPixels(page);
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press("Control+z");
    await expect.poll(async () => pixelDiff(before, await previewPixels(page))).toBeLessThan(0.01);

    await page.setInputFiles("#effect-input", path.join(__dirname, "..", "samples", "efecto-grano.json"));
    await expect(page.locator("#custom-effects .lib-apply")).toHaveText(["Grano fuerte"]);
    await page.click("#custom-effects .lib-apply");
    await expect(page.locator("#clip-effects .clip-effect")).toHaveCount(1);
    await expect(page.locator("#clip-effects .clip-effect")).toContainText("Grano fuerte");
    await page.setInputFiles("#effect-input", { name: "malo.json", mimeType: "application/json", buffer: Buffer.from('{"format":"video-editor-effect","name":"x","type":"evil"}') });
    await expect(page.locator("#effect-error")).toContainText("desconocido");

    await page.locator("#clip-effects .lib-remove").click();
    await page.click('#vfx-pool [data-vfx="pixelate"]');
    await expect.poll(async () => pixelDiff(pixelated, await previewPixels(page))).toBeLessThan(0.01);
    const exported = testInfo.outputPath("fx-export.mp4");
    await exportTo(page, exported);
    await page.locator("#clip-effects .lib-remove").click();
    const plain = testInfo.outputPath("fx-plain.mp4");
    await exportTo(page, plain);
    expect(pixelDiff(frameStats(plain), frameStats(exported))).toBeGreaterThan(0.02);

    const unhandled = await page.evaluate(() => window.__unhandled || []);
    expect(unhandled, unhandled.join("\n")).toEqual([]);
    expect(errors.filter((e) => !e.includes("willReadFrequently")), errors.join("\n")).toEqual([]);
  });

  test("custom luma transition: import PNG mask, apply it and see it mid-transition", async ({ page }, testInfo) => {
    const errors = attachErrorGuards(page);
    await page.goto("/?lang=es");
    await loadClip(page, sampleA);
    await page.setInputFiles("#file-input", sampleB);
    await expect(page.locator("#clip-list .clip-row")).toHaveCount(2);

    await page.setInputFiles("#transition-input", { name: "falsa.png", mimeType: "image/png", buffer: Buffer.from("esto no es un png") });
    await expect(page.locator("#transition-error")).toBeVisible();
    await expect(page.locator("#custom-transitions .lib-apply")).toHaveCount(0);

    await page.setInputFiles("#transition-input", path.join(__dirname, "..", "samples", "barrido-horizontal.png"));
    await expect(page.locator("#custom-transitions .lib-apply")).toHaveText(["barrido-horizontal"]);
    await page.locator("#clip-list .clip-row").first().click();
    await page.click("#custom-transitions .lib-apply");
    const type = page.locator(".clip-trans-type").first();
    await expect(type.locator("option:checked")).toHaveText("barrido-horizontal");
    await expect(page.locator(".clip-trans").first()).not.toHaveValue("0");

    // Seek into the middle of the transition (last 0.5 s of a 4 s timeline).
    await page.locator("#seek").evaluate((el) => {
      const first = parseFloat(document.querySelector("#clip-list .clip-row").dataset.length);
      el.value = String(first - 0.25);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await page.waitForTimeout(600);
    const columns = await page.evaluate(() => {
      const c = document.getElementById("preview-canvas");
      const ctx = c.getContext("2d");
      const y = Math.floor(c.height / 2);
      const at = (fx) => Array.from(ctx.getImageData(Math.floor(c.width * fx), y, 1, 1).data.slice(0, 3));
      return { left: at(0.2), right: at(0.8) };
    });
    // Left side (dark mask) already shows the blue clip, right side still shows red.
    expect(columns.left[2]).toBeGreaterThan(columns.left[0] + 60);
    expect(columns.right[0]).toBeGreaterThan(columns.right[2] + 60);

    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press("Control+z");
    await expect(page.locator(".clip-trans-type").first().locator("option:checked")).toHaveText("Fundido cruzado");
    await page.keyboard.press("Control+Shift+z");
    await expect(type.locator("option:checked")).toHaveText("barrido-horizontal");

    // The exported video must contain the luma wipe in the overlap, unlike a cross dissolve.
    const frameAt = (file) => {
      const raw = execFileSync("ffmpeg", ["-v", "error", "-ss", "1.75", "-i", file, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 64 * 1024 * 1024 });
      return { width: 0, raw };
    };
    const lumaExport = testInfo.outputPath("luma-export.mp4");
    await exportTo(page, lumaExport);
    await type.selectOption("dissolve");
    await expect(type.locator("option:checked")).toHaveText("Fundido cruzado");
    const dissolveExport = testInfo.outputPath("dissolve-export.mp4");
    await exportTo(page, dissolveExport);
    const probe = (file) => execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width", "-of", "csv=p=0", file]).toString().trim();
    const cols = (file) => {
      const { raw } = frameAt(file);
      const w = Number(probe(file));
      const y = 20;
      const at = (fx) => { const i = (y * w + Math.floor(w * fx)) * 3; return [raw[i], raw[i + 1], raw[i + 2]]; };
      return { left: at(0.2), right: at(0.8) };
    };
    const lumaCols = cols(lumaExport);
    const dissolveCols = cols(dissolveExport);
    expect(lumaCols.left[2]).toBeGreaterThan(lumaCols.left[0] + 60);
    expect(lumaCols.right[0]).toBeGreaterThan(lumaCols.right[2] + 60);

    const unhandled = await page.evaluate(() => window.__unhandled || []);
    expect(unhandled, unhandled.join("\n")).toEqual([]);
    expect(errors.filter((e) => !e.includes("willReadFrequently")), errors.join("\n")).toEqual([]);
  });

  test("export buttons: disabled without media, enabled with clips, disabled again after delete and undo", async ({ page }) => {
    const errors = attachErrorGuards(page);
    await page.goto("/?lang=es");
    const buttons = ["#btn-export", "#btn-export-avi", ".topbar-export-btn[data-export='mp4']", ".topbar-export-btn[data-export='avi']"];
    for (const sel of buttons) {
      await expect(page.locator(sel)).toBeVisible();
      await expect(page.locator(sel)).toBeDisabled();
    }
    await expect(page.locator("#export-panel")).toBeVisible();

    await loadClip(page, sampleA);
    for (const sel of buttons) await expect(page.locator(sel)).toBeEnabled();

    await page.locator("#clip-list .clip-row").first().click();
    await page.click("#btn-delete-clip");
    await expect(page.locator("#clip-list .clip-row")).toHaveCount(0);
    for (const sel of buttons) await expect(page.locator(sel)).toBeDisabled();

    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press("Control+z");
    await expect(page.locator("#clip-list .clip-row")).toHaveCount(1);
    for (const sel of buttons) await expect(page.locator(sel)).toBeEnabled();
    await page.keyboard.press("Control+z");
    await expect(page.locator("#clip-list .clip-row")).toHaveCount(0);
    for (const sel of buttons) await expect(page.locator(sel)).toBeDisabled();

    await page.locator("[data-lang-btn='en']").click();
    await expect(page.locator("#btn-export-avi")).toHaveText("Export AVI");

    const unhandled = await page.evaluate(() => window.__unhandled || []);
    expect(unhandled, unhandled.join("\n")).toEqual([]);
    expect(errors.filter((e) => !e.includes("willReadFrequently")), errors.join("\n")).toEqual([]);
  });

  test("AVI export: real AVI with MJPEG video and PCM audio, same content as MP4", async ({ page }, testInfo) => {
    test.setTimeout(180000);
    const errors = attachErrorGuards(page);
    await page.goto("/?lang=es");
    await loadClip(page, sampleA);
    await page.setInputFiles("#file-input", sampleB);
    await expect(page.locator("#clip-list .clip-row")).toHaveCount(2);
    await page.click('#vfx-pool [data-vfx="mirror"]');

    const grab = async (selector, target) => {
      const downloadPromise = page.waitForEvent("download", { timeout: 90000 });
      await page.click(selector);
      const download = await downloadPromise;
      await fs.promises.copyFile(await download.path(), target);
      return download.suggestedFilename();
    };
    const aviFile = testInfo.outputPath("export.avi");
    expect(await grab(".topbar-export-btn[data-export='avi']", aviFile)).toMatch(/\.avi$/);
    await expect(page.locator("#export-status")).toHaveText("¡Listo! Descarga iniciada.");
    const mp4File = testInfo.outputPath("export.mp4");
    expect(await grab("#btn-export", mp4File)).toMatch(/\.mp4$/);

    const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=format_name,duration,size:stream=codec_type,codec_name,width,height,sample_rate,channels", "-of", "json", aviFile]).toString());
    expect(probe.format.format_name).toBe("avi");
    const video = probe.streams.find((s) => s.codec_type === "video");
    const audio = probe.streams.find((s) => s.codec_type === "audio");
    expect(video.codec_name).toBe("mjpeg");
    expect(audio.codec_name).toBe("pcm_s16le");
    expect(Number(audio.channels)).toBeGreaterThan(0);
    const mp4Duration = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", mp4File]).toString());
    expect(Math.abs(Number(probe.format.duration) - mp4Duration)).toBeLessThan(0.2);
    execFileSync("ffmpeg", ["-v", "error", "-i", aviFile, "-f", "null", "-"], { stdio: "pipe" });

    // Same picture: compare a frame from each export (mirror effect included).
    const frame = (file) => {
      const raw = execFileSync("ffmpeg", ["-v", "error", "-ss", "0.5", "-i", file, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 64 * 1024 * 1024 });
      return raw;
    };
    const a = frame(aviFile);
    const m = frame(mp4File);
    expect(a.length).toBe(m.length);
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - m[i]);
    expect(sum / a.length).toBeLessThan(12);
    // Audio is not silent.
    const pcm = execFileSync("ffmpeg", ["-v", "error", "-i", aviFile, "-map", "0:a", "-f", "s16le", "-"], { maxBuffer: 64 * 1024 * 1024 });
    let peak = 0;
    for (let i = 0; i + 1 < pcm.length; i += 2) peak = Math.max(peak, Math.abs(pcm.readInt16LE(i)));
    expect(peak).toBeGreaterThan(500);
    console.log("AVI probe", JSON.stringify({ format: probe.format, streams: probe.streams, mp4Duration, mp4Size: fs.statSync(mp4File).size }));

    expect(errors.filter((e) => !e.includes("willReadFrequently")), errors.join("\n")).toEqual([]);
  });

  const audioFixtures = path.join(__dirname, "fixtures");
  const toneWav = path.join(audioFixtures, "tone-1000.wav");
  const silentVideo = path.join(audioFixtures, "silent-video.mp4");
  function ensureAudioFixtures() {
    if (!fs.existsSync(toneWav)) execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "sine=f=1000:d=3", "-ac", "1", toneWav], { stdio: "ignore" });
    if (!fs.existsSync(silentVideo)) execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "color=c=red:s=320x240:d=4:r=20", "-c:v", "libx264", "-pix_fmt", "yuv420p", silentVideo], { stdio: "ignore" });
  }

  function audioPcm(file) {
    return execFileSync("ffmpeg", ["-v", "error", "-i", file, "-map", "0:a:0", "-ac", "1", "-ar", "8000", "-f", "s16le", "-"], { maxBuffer: 64 * 1024 * 1024 });
  }

  // Goertzel magnitude of one frequency in a time window.
  function toneLevel(pcm, freq, from, to) {
    const sr = 8000;
    const i0 = Math.floor(from * sr);
    const i1 = Math.min(Math.floor(to * sr), pcm.length / 2);
    const k = 2 * Math.cos((2 * Math.PI * freq) / sr);
    let s1 = 0, s2 = 0;
    for (let i = i0; i < i1; i++) {
      const s0 = pcm.readInt16LE(i * 2) / 32768 + k * s1 - s2;
      s2 = s1;
      s1 = s0;
    }
    return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - k * s1 * s2)) / Math.max(1, i1 - i0);
  }

  async function exportFile(page, selector, target) {
    const downloadPromise = page.waitForEvent("download", { timeout: 90000 });
    await page.click(selector);
    const download = await downloadPromise;
    await fs.promises.copyFile(await download.path(), target);
  }

  test("audio track A2: import, errors, move, trim, delete and undo", async ({ page }) => {
    const errors = attachErrorGuards(page);
    ensureAudioFixtures();
    await page.goto("/?lang=es");
    await loadClip(page, sampleA);
    await page.setInputFiles("#audio-input", { name: "roto.mp3", mimeType: "audio/mpeg", buffer: Buffer.from("esto no es audio") });
    await expect(page.locator("#audio-error")).toBeVisible();
    await expect(page.locator("#audio-error")).toContainText("No se ha podido leer");
    await expect(page.locator(".a2-clip")).toHaveCount(0);
    await page.setInputFiles("#audio-input", { name: "nota.txt", mimeType: "text/plain", buffer: Buffer.from("hola") });
    await expect(page.locator("#audio-error")).toContainText("no es un audio");

    await page.setInputFiles("#audio-input", toneWav);
    await expect(page.locator(".a2-clip")).toHaveCount(1);
    await expect(page.locator(".a2-clip .a2-name")).toHaveText("tone-1000.wav");
    await expect(page.locator("#audio-inspector")).toBeVisible();
    await page.setInputFiles("#audio-input", toneWav);
    await expect(page.locator(".a2-clip")).toHaveCount(2);

    const startField = page.locator("#audio-inspector input").nth(0);
    await startField.fill("0.5");
    await startField.dispatchEvent("change");
    const trimEnd = page.locator("#audio-inspector input").nth(2);
    await trimEnd.fill("1.5");
    await trimEnd.dispatchEvent("change");
    await expect(trimEnd).toHaveValue("1.50");

    await startField.fill("0");
    await startField.dispatchEvent("change");
    const clip = page.locator(".a2-clip").nth(1);
    await clip.scrollIntoViewIfNeeded();
    const before = await clip.boundingBox();
    await page.mouse.move(before.x + 20, before.y + before.height / 2);
    await page.mouse.down();
    await page.mouse.move(before.x + 80, before.y + before.height / 2, { steps: 5 });
    await page.mouse.up();
    const after = await page.locator(".a2-clip").nth(1).boundingBox();
    expect(after.x).toBeGreaterThan(before.x + 20);

    await page.click("#btn-delete-audio");
    await expect(page.locator(".a2-clip")).toHaveCount(1);
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press("Control+z");
    await expect(page.locator(".a2-clip")).toHaveCount(2);
    await page.keyboard.press("Control+z");
    const restored = await page.locator(".a2-clip").nth(1).boundingBox();
    expect(Math.abs(restored.x - before.x)).toBeLessThan(3);

    await page.locator("[data-lang-btn='en']").click();
    await expect(page.locator("#btn-add-audio")).toHaveText("+ Add audio (A2)");
    const unhandled = await page.evaluate(() => window.__unhandled || []);
    expect(unhandled, unhandled.join("\n")).toEqual([]);
    expect(errors.filter((e) => !e.includes("willReadFrequently")), errors.join("\n")).toEqual([]);
  });

  test("audio track A2: MP4 and AVI exports contain the added audio, track mute removes it", async ({ page }, testInfo) => {
    test.setTimeout(240000);
    ensureAudioFixtures();
    await page.goto("/?lang=es");
    await loadClip(page, silentVideo);
    await page.setInputFiles("#audio-input", toneWav);
    await expect(page.locator(".a2-clip")).toHaveCount(1);
    const startField = page.locator("#audio-inspector input").nth(0);
    await startField.fill("1");
    await startField.dispatchEvent("change");

    for (const [name, selector] of [["mp4", "#btn-export"], ["avi", "#btn-export-avi"]]) {
      const file = testInfo.outputPath("a2." + name);
      await exportFile(page, selector, file);
      const pcm = audioPcm(file);
      const before = toneLevel(pcm, 1000, 0.2, 0.9);
      const during = toneLevel(pcm, 1000, 1.3, 3.5);
      console.log("A2 export", name, JSON.stringify({ before, during }));
      expect(during, name).toBeGreaterThan(0.02);
      expect(during, name).toBeGreaterThan(before * 10 + 0.005);
    }

    await page.click("#track-a2-mute");
    await expect(page.locator("#track-a2-mute")).toHaveAttribute("aria-pressed", "true");
    for (const [name, selector] of [["mp4", "#btn-export"], ["avi", "#btn-export-avi"]]) {
      const file = testInfo.outputPath("a2-muted." + name);
      await exportFile(page, selector, file);
      const during = toneLevel(audioPcm(file), 1000, 1.3, 3.5);
      console.log("A2 muted", name, during);
      expect(during, name).toBeLessThan(0.005);
    }
  });

  test("audio track A2: mixes with the video clip audio and A1 mute removes only A1", async ({ page }, testInfo) => {
    test.setTimeout(180000);
    ensureAudioFixtures();
    await page.goto("/?lang=es");
    await loadClip(page, sampleA); // sample-a has a 440 Hz tone
    await page.setInputFiles("#audio-input", toneWav);
    await expect(page.locator(".a2-clip")).toHaveCount(1);
    const mixed = testInfo.outputPath("mixed.mp4");
    await exportFile(page, "#btn-export", mixed);
    let pcm = audioPcm(mixed);
    const a1 = toneLevel(pcm, 440, 0.3, 1.8);
    const a2 = toneLevel(pcm, 1000, 0.3, 1.8);
    console.log("mix", JSON.stringify({ a1, a2 }));
    expect(a1).toBeGreaterThan(0.01);
    expect(a2).toBeGreaterThan(0.01);

    await page.click("#track-a1-mute");
    const muted = testInfo.outputPath("a1-muted.mp4");
    await exportFile(page, "#btn-export", muted);
    pcm = audioPcm(muted);
    const a1m = toneLevel(pcm, 440, 0.3, 1.8);
    const a2m = toneLevel(pcm, 1000, 0.3, 1.8);
    console.log("a1 muted", JSON.stringify({ a1m, a2m }));
    expect(a1m).toBeLessThan(0.005);
    expect(a2m).toBeGreaterThan(0.01);
  });

  test("audio track A2 preview: sync, 1x rate, continuous across cuts, pause, seek and mixer", async ({ page }) => {
    const errors = attachErrorGuards(page);
    fs.mkdirSync(audioFixtures, { recursive: true });
    const longWav = path.join(audioFixtures, "tone-1000-long.wav");
    if (!fs.existsSync(longWav)) execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "sine=f=1000:d=6", "-ac", "1", longWav], { stdio: "ignore" });
    await page.addInitScript(() => {
      window.__a2 = [];
      window.__a2Pauses = 0;
      const play = HTMLMediaElement.prototype.play;
      const pause = HTMLMediaElement.prototype.pause;
      HTMLMediaElement.prototype.play = function () {
        if (this instanceof HTMLAudioElement && !window.__a2.includes(this)) window.__a2.push(this);
        return play.call(this);
      };
      HTMLMediaElement.prototype.pause = function () {
        if (this instanceof HTMLAudioElement && !this.paused) window.__a2Pauses++;
        return pause.call(this);
      };
    });
    await page.goto("/?lang=es");
    await loadClip(page, sampleA);
    await page.setInputFiles("#file-input", sampleB);
    await expect(page.locator("#clip-list .clip-row")).toHaveCount(2);
    await page.locator("#clip-list .clip-row").first().click();
    const speed = page.locator("#clip-inspector input[aria-label='Velocidad']");
    await speed.evaluate((el) => {
      el.value = "2";
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await expect(page.locator("#clip-list .clip-row").first()).toHaveAttribute("data-length", "1");
    await page.setInputFiles("#audio-input", longWav);
    await expect(page.locator(".a2-clip")).toHaveCount(1);

    const state = () => page.evaluate(() => {
      const a = window.__a2[0];
      const playhead = Number(document.getElementById("seek").value);
      return {
        count: window.__a2.length,
        playhead,
        time: a ? a.currentTime : null,
        diff: a ? Math.abs(a.currentTime - playhead) : null,
        paused: a ? a.paused : true,
        rate: a ? a.playbackRate : null,
        volume: a ? a.volume : null,
        pauses: window.__a2Pauses,
      };
    });
    const expectSync = async () => {
      await expect.poll(async () => {
        const s = await state();
        return !s.paused && s.diff < 0.2;
      }, { timeout: 5000 }).toBe(true);
    };
    const setRange = (selector, value) => page.locator(selector).evaluate((el, v) => {
      el.value = String(v);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }, value);

    await page.click("#btn-play");
    await expectSync();
    for (let i = 0; i < 3; i++) {
      await page.waitForTimeout(150);
      const s = await state();
      expect(s.paused).toBe(false);
      expect(s.rate).toBe(1);
      expect(s.diff, JSON.stringify(s)).toBeLessThan(0.25);
    }

    // Cross the cut into the second video clip without pausing A2.
    await expect.poll(async () => (await state()).playhead, { timeout: 5000 }).toBeGreaterThan(1.3);
    await expectSync();
    const crossed = await state();
    expect(crossed.pauses).toBe(0);
    expect(crossed.count).toBe(1);

    await page.click("#btn-play");
    await expect(page.locator("#source-video")).toHaveJSProperty("paused", true);
    await expect.poll(async () => (await state()).paused).toBe(true);

    await page.locator("#seek").evaluate((el) => {
      el.value = "0.4";
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await page.waitForTimeout(300);
    expect((await state()).paused).toBe(true);
    await page.click("#btn-play");
    await expectSync();
    const resumed = await state();
    expect(resumed.time).toBeLessThan(1.1);
    expect(resumed.rate).toBe(1);

    // Seek while playing.
    await page.locator("#seek").evaluate((el) => {
      el.value = "1.5";
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await expect.poll(async () => {
      const s = await state();
      return !s.paused && s.time >= 1.45 && s.diff < 0.2;
    }).toBe(true);

    await setRange("#track-a2-volume", 0.4);
    await expect.poll(async () => (await state()).volume).toBeCloseTo(0.4, 2);
    await page.click("#track-a2-mute");
    await expect.poll(async () => (await state()).volume).toBe(0);
    await page.click("#track-a2-mute");
    await expect.poll(async () => (await state()).volume).toBeCloseTo(0.4, 2);

    // Stop at the end of the video.
    await expect(page.locator("#btn-play")).toHaveAttribute("aria-label", "Reproducir", { timeout: 5000 });
    await expect.poll(async () => (await state()).paused).toBe(true);

    // Loop starts A2 again from the beginning.
    await page.click("#btn-loop");
    await page.click("#btn-play");
    await expectSync();
    await page.locator("#seek").evaluate((el) => {
      el.value = "2.6";
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await expect.poll(async () => {
      const s = await state();
      return !s.paused && s.playhead > 0.1 && s.playhead < 1 && s.diff < 0.2;
    }, { timeout: 5000 }).toBe(true);
    await page.click("#btn-loop");
    if ((await page.locator("#btn-play").getAttribute("aria-label")) === "Pausar") await page.click("#btn-play");
    await expect.poll(async () => (await state()).paused).toBe(true);

    expect(errors.filter((e) => !e.includes("willReadFrequently")), errors.join("\n")).toEqual([]);
  });

  test("color wheels and RGB curves: change paused preview, undo, reset and export", async ({ page }, testInfo) => {
    test.setTimeout(180000);
    const errors = attachErrorGuards(page);
    ensurePatternClip();
    await page.goto("/?lang=es");
    await loadClip(page, patternClip);
    const before = await previewPixels(page);

    // Drag the Gain wheel toward +x (reddish/warm highlights).
    const wheel = page.locator("[data-wheel-canvas='gain']");
    await wheel.scrollIntoViewIfNeeded();
    const wb = await wheel.boundingBox();
    await page.mouse.move(wb.x + wb.width / 2, wb.y + wb.height / 2);
    await page.mouse.down();
    await page.mouse.move(wb.x + wb.width - 4, wb.y + wb.height / 2, { steps: 3 });
    await page.mouse.up();
    await expect.poll(async () => pixelDiff(before, await previewPixels(page))).toBeGreaterThan(0.06);

    // Reset the wheel -> back to original.
    await page.click("[data-wheel-reset='gain']");
    await expect.poll(async () => pixelDiff(before, await previewPixels(page))).toBeLessThan(0.01);

    // Drag the RGB master curve up in the middle (brighter midtones).
    const curve = page.locator("#curve-canvas");
    await curve.scrollIntoViewIfNeeded();
    const cb = await curve.boundingBox();
    await page.mouse.move(cb.x + cb.width * 0.5, cb.y + cb.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(cb.x + cb.width * 0.5, cb.y + cb.height * 0.15, { steps: 3 });
    await page.mouse.up();
    await expect.poll(async () => pixelDiff(before, await previewPixels(page))).toBeGreaterThan(0.06);

    // Undo restores original, redo reapplies curve.
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press("Control+z");
    await expect.poll(async () => pixelDiff(before, await previewPixels(page))).toBeLessThan(0.01);
    await page.keyboard.press("Control+Shift+z");
    await expect.poll(async () => pixelDiff(before, await previewPixels(page))).toBeGreaterThan(0.06);

    // Export MP4 and AVI with the curve active and verify both differ from neutral.
    const gradedMp4 = testInfo.outputPath("graded.mp4");
    const gradedAvi = testInfo.outputPath("graded.avi");
    await exportFile(page, "#btn-export", gradedMp4);
    await exportFile(page, "#btn-export-avi", gradedAvi);
    await page.click("#btn-curve-reset");
    await expect.poll(async () => pixelDiff(before, await previewPixels(page))).toBeLessThan(0.01);
    const plainMp4 = testInfo.outputPath("plain-grade.mp4");
    await exportFile(page, "#btn-export", plainMp4);
    expect(pixelDiff(frameStats(plainMp4), frameStats(gradedMp4))).toBeGreaterThan(0.06);
    expect(pixelDiff(frameStats(plainMp4), frameStats(gradedAvi))).toBeGreaterThan(0.06);

    const unhandled = await page.evaluate(() => window.__unhandled || []);
    expect(unhandled, unhandled.join("\n")).toEqual([]);
    expect(errors.filter((e) => !e.includes("willReadFrequently")), errors.join("\n")).toEqual([]);
  });

  test("voice isolation DSP: per-track toggle, strength, undo and quieter rumble in MP4 and AVI export", async ({ page }, testInfo) => {
    test.setTimeout(180000);
    const errors = attachErrorGuards(page);
    const rumbleClip = testInfo.outputPath("rumble.mp4");
    execFileSync("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "color=c=0x223344:s=320x180:d=1.5:r=20",
      "-f", "lavfi", "-i", "sine=frequency=50:duration=1.5:sample_rate=44100",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", rumbleClip,
    ], { stdio: "ignore" });
    await page.goto("/?lang=es");
    await loadClip(page, rumbleClip);

    const rawMp4 = testInfo.outputPath("voice-raw.mp4");
    await exportFile(page, "#btn-export", rawMp4);

    // Enable voice isolation on A1 and crank strength to 1.0
    await page.click("#track-a1-voice");
    await expect(page.locator("#track-a1-voice")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("#track-a1-voice-strength")).toBeEnabled();
    await page.locator("#track-a1-voice-strength").fill("1");

    const cleanMp4 = testInfo.outputPath("voice-clean.mp4");
    const cleanAvi = testInfo.outputPath("voice-clean.avi");
    await exportFile(page, "#btn-export", cleanMp4);
    await exportFile(page, "#btn-export-avi", cleanAvi);

    const rawLevel = toneLevel(audioPcm(rawMp4), 50, 0.3, 1.2);
    expect(rawLevel).toBeGreaterThan(0.05);
    expect(toneLevel(audioPcm(cleanMp4), 50, 0.3, 1.2)).toBeLessThan(rawLevel * 0.35);
    expect(toneLevel(audioPcm(cleanAvi), 50, 0.3, 1.2)).toBeLessThan(rawLevel * 0.35);

    // Undo disables voice isolation after reverting strength + toggle
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    await expect(page.locator("#track-a1-voice")).toHaveAttribute("aria-pressed", "false");

    const unhandled = await page.evaluate(() => window.__unhandled || []);
    expect(unhandled, unhandled.join("\n")).toEqual([]);
    expect(errors.filter((e) => !e.includes("willReadFrequently")), errors.join("\n")).toEqual([]);
  });

  test("multitrack V1-V4 and A1-A4: add/remove tracks, PiP overlay compositing and A3 audio in MP4 and AVI", async ({ page }, testInfo) => {
    test.setTimeout(240000);
    const errors = attachErrorGuards(page);
    ensureAudioFixtures();

    const bgClip = testInfo.outputPath("bg-blue.mp4");
    const pipClip = testInfo.outputPath("pip-green.mp4");
    const a3Tone = testInfo.outputPath("a3-tone.wav");
    execFileSync("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "color=c=0x1020d0:s=320x180:d=1.6:r=20",
      "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo:d=1.6",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", bgClip,
    ], { stdio: "ignore" });
    execFileSync("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "color=c=0x10e020:s=320x180:d=1.6:r=20",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", pipClip,
    ], { stdio: "ignore" });
    execFileSync("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "sine=frequency=700:duration=1.4:sample_rate=44100", a3Tone,
    ], { stdio: "ignore" });

    await page.goto("/?lang=es");
    await loadClip(page, bgClip);

    // Titles lane head is renamed to T (no clash with V2)
    await expect(page.locator("#track-heads .track-head-v2")).toHaveText("T");

    // Add video tracks up to V4 and audio tracks up to A4, check limits
    await page.click("#btn-add-video-track"); // V2
    await page.click("#btn-add-video-track"); // V3
    await page.click("#btn-add-video-track"); // V4
    await expect(page.locator("#btn-add-video-track")).toBeDisabled();
    await expect(page.locator("[data-video-track]")).toHaveCount(3); // V4, V3, V2

    await page.click("#btn-add-audio-track"); // A3
    await page.click("#btn-add-audio-track"); // A4
    await expect(page.locator("#btn-add-audio-track")).toBeDisabled();
    await expect(page.locator("[data-audio-track]")).toHaveCount(3); // A2, A3, A4
    await expect(page.locator("#track-a3-volume")).toBeVisible();
    await expect(page.locator("#track-a4-volume")).toBeVisible();

    // Remove V4 and A4, verify counts drop and undo restores
    await page.click("#btn-remove-video-track");
    await expect(page.locator("[data-video-track]")).toHaveCount(2);
    await page.click("#btn-remove-audio-track");
    await expect(page.locator("[data-audio-track]")).toHaveCount(2);

    // Import bright-green overlay video onto V2 (via track head + input)
    await page.click("[data-add-video-track='2']");
    await page.setInputFiles("#overlay-video-input", pipClip);
    await expect(page.locator("[data-overlay-video-id]")).toHaveCount(1);

    const rgbAt = (px, w, h, fx, fy) => {
      const i = (Math.floor(h * fy) * w + Math.floor(w * fx)) * 4;
      return [px[i], px[i + 1], px[i + 2]];
    };
    const prevDim = await page.evaluate(() => {
      const c = document.getElementById("preview-canvas");
      return { w: c.width, h: c.height };
    });
    await expect.poll(async () => {
      const px = await previewPixels(page);
      const [, g, bl] = rgbAt(px, prevDim.w, prevDim.h, 0.7, 0.7);
      return g - bl;
    }).toBeGreaterThan(80);
    const prevPx = await previewPixels(page);
    const [, gBg, bBg] = rgbAt(prevPx, prevDim.w, prevDim.h, 0.1, 0.1);
    expect(bBg).toBeGreaterThan(gBg + 80);

    // Move the overlay clip from V2 to V3 via Inspector
    await page.selectOption("#overlay-video-track-select", "3");
    await expect(page.locator("[data-video-track='3'] [data-overlay-video-id]")).toHaveCount(1);

    // Import 700 Hz audio clip onto A3 via track head + input
    await page.click("[data-add-audio-track='a3']");
    await page.setInputFiles("#audio-input", a3Tone);
    await expect(page.locator("[data-audio-track='a3'] .a2-clip")).toHaveCount(1);

    // Export both MP4 and AVI and verify PiP pixels AND A3 700 Hz tone
    const outMp4 = testInfo.outputPath("multi.mp4");
    const outAvi = testInfo.outputPath("multi.avi");
    await exportFile(page, "#btn-export", outMp4);
    await exportFile(page, "#btn-export-avi", outAvi);

    for (const out of [outMp4, outAvi]) {
      const st = frameStats(out);
      const [, bgG, bgB] = rgbAt(st, 320, 180, 0.1, 0.1);
      const [, pipG, pipB] = rgbAt(st, 320, 180, 0.7, 0.7);
      expect(bgB).toBeGreaterThan(bgG + 80);
      expect(pipG).toBeGreaterThan(pipB + 80);
      expect(toneLevel(audioPcm(out), 700, 0.2, 1.1)).toBeGreaterThan(0.05);
    }

    const unhandled = await page.evaluate(() => window.__unhandled || []);
    expect(unhandled, unhandled.join("\n")).toEqual([]);
    expect(errors.filter((e) => !e.includes("willReadFrequently")), errors.join("\n")).toEqual([]);
  });

  test("overlay preview playback, tail beyond V1, overlay-only timeline, exclusive selection and tail export", async ({ page }, testInfo) => {
    test.setTimeout(300000);
    const errors = attachErrorGuards(page);
    const bg = testInfo.outputPath("tail-bg.mp4");
    const ov = testInfo.outputPath("tail-ov.mp4");
    execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "color=c=0x1020d0:s=320x180:d=1.5:r=20", "-f", "lavfi", "-i", "sine=frequency=440:duration=1.5", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", bg], { stdio: "ignore" });
    execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "color=c=0x10e020:s=320x180:d=1.5:r=20", "-f", "lavfi", "-i", "color=c=0xe0d010:s=320x180:d=1.5:r=20", "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0", "-c:v", "libx264", "-pix_fmt", "yuv420p", ov], { stdio: "ignore" });
    const duration = (file) => parseFloat(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]).toString());
    const frameAt = (file, at) => {
      const raw = execFileSync("ffmpeg", ["-v", "error", "-ss", String(at), "-i", file, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 64 * 1024 * 1024 });
      const px = [];
      for (let i = 0; i < raw.length; i += 3) px.push(raw[i], raw[i + 1], raw[i + 2], 255);
      return px;
    };
    const rgbAt = (px, w, h, fx, fy) => { const i = (Math.floor(h * fy) * w + Math.floor(w * fx)) * 4; return [px[i], px[i + 1], px[i + 2]]; };
    const previewAt = async (fx, fy) => {
      const d = await page.evaluate(() => { const c = document.getElementById("preview-canvas"); return { w: c.width, h: c.height }; });
      return rgbAt(await previewPixels(page), d.w, d.h, fx, fy);
    };
    const seekTo = async (time) => {
      await page.evaluate((v) => { const s = document.getElementById("seek"); s.value = String(v); s.dispatchEvent(new Event("input", { bubbles: true })); s.dispatchEvent(new Event("change", { bubbles: true })); }, time);
      await page.waitForTimeout(250);
    };
    const seekValue = () => page.evaluate(() => parseFloat(document.getElementById("seek").value));
    const maxSeek = () => page.evaluate(() => window.__maxSeek || 0);
    const overlayPaused = () => page.evaluate(() => [...document.querySelectorAll("video")].filter((v) => v.muted).every((v) => v.paused));

    await page.goto("/?lang=es");
    await loadClip(page, bg);
    await page.click("#btn-add-video-track");
    await page.click("[data-add-video-track='2']");
    await page.setInputFiles("#overlay-video-input", ov);
    await expect(page.locator("[data-overlay-video-id]")).toHaveCount(1);
    await expect.poll(async () => parseFloat(await page.locator("#seek").getAttribute("max"))).toBeGreaterThan(2.9);

    // Scrub past the end of V1: black background, overlay still drawn.
    await seekTo(2.2);
    expect(await seekValue()).toBeGreaterThan(2.1);
    let [r, g, bl] = await previewAt(0.08, 0.08);
    expect(r + g + bl).toBeLessThan(40);
    [r, g, bl] = await previewAt(0.7, 0.7);
    expect(r).toBeGreaterThan(150);
    expect(g).toBeGreaterThan(bl + 80);

    // Exclusive selection: overlay selected, then V1 selected, Delete removes V1 only.
    await page.locator("[data-overlay-video-id]").click({ position: { x: 8, y: 8 } });
    await page.click("#clip-list .clip-row");
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press("Delete");
    await expect(page.locator("#clip-list .clip-row")).toHaveCount(0);
    await expect(page.locator("[data-overlay-video-id]")).toHaveCount(1);

    // Overlay-only timeline: play, pause, seek.
    await page.evaluate(() => document.getElementById("btn-play").click());
    await expect.poll(seekValue, { timeout: 5000 }).toBeGreaterThan(0.4);
    await page.evaluate(() => document.getElementById("btn-play").click());
    const pausedAt = await seekValue();
    await page.waitForTimeout(400);
    expect(Math.abs((await seekValue()) - pausedAt)).toBeLessThan(0.1);
    expect(await overlayPaused()).toBe(true);
    await seekTo(1.0);
    expect(await seekValue()).toBeGreaterThan(0.9);
    [, g, bl] = await previewAt(0.7, 0.7);
    expect(g).toBeGreaterThan(bl + 80);

    // Overlay-only export (MP4 + AVI) covers the overlay duration.
    const onlyMp4 = testInfo.outputPath("overlay-only.mp4");
    const onlyAvi = testInfo.outputPath("overlay-only.avi");
    await exportFile(page, "#btn-export", onlyMp4);
    await exportFile(page, "#btn-export-avi", onlyAvi);
    for (const out of [onlyMp4, onlyAvi]) {
      expect(duration(out)).toBeGreaterThan(2.7);
      const px = frameAt(out, 2.0);
      const [, gg, bb] = rgbAt(px, 320, 180, 0.7, 0.7);
      expect(gg).toBeGreaterThan(bb + 60);
      const [br, bgc, bbl] = rgbAt(px, 320, 180, 0.08, 0.08);
      expect(br + bgc + bbl).toBeLessThan(60);
    }

    // Move the overlay clip back to V1, then up to V2 again (reusing loaded media).
    await page.click("[data-overlay-video-id]");
    await page.click("#btn-overlay-to-v1");
    await expect(page.locator("#clip-list .clip-row")).toHaveCount(1);
    await expect(page.locator("[data-overlay-video-id]")).toHaveCount(0);
    await page.click("#clip-list .clip-row");
    await page.selectOption("#btn-move-to-overlay", "2");
    await expect(page.locator("[data-overlay-video-id]")).toHaveCount(1);
    await expect(page.locator("#clip-list .clip-row")).toHaveCount(0);

    // Undo three times reverts both moves and the V1 deletion.
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    await expect(page.locator("#clip-list .clip-row")).toHaveCount(1);
    await expect(page.locator("[data-overlay-video-id]")).toHaveCount(1);

    // Playback from the start runs through V1 and continues into the tail, then stops and rewinds.
    await seekTo(0);
    await page.evaluate(() => document.getElementById("btn-play").click());
    await page.evaluate(() => { window.__maxSeek = 0; const s = document.getElementById("seek"); setInterval(() => { window.__maxSeek = Math.max(window.__maxSeek, parseFloat(s.value) || 0); }, 50); });
    await expect.poll(maxSeek, { timeout: 8000 }).toBeGreaterThan(2.0);
    await page.evaluate(() => document.getElementById("btn-play").click());
    expect(await seekValue()).toBeGreaterThan(1.6);
    let rr;
    [rr, g, bl] = await previewAt(0.7, 0.7);
    expect(rr).toBeGreaterThan(150);
    expect(g).toBeGreaterThan(bl + 60);
    [r, g, bl] = await previewAt(0.08, 0.08);
    expect(r + g + bl).toBeLessThan(50);
    expect(await overlayPaused()).toBe(true);
    await page.evaluate(() => document.getElementById("btn-play").click());
    await expect.poll(seekValue, { timeout: 8000 }).toBeLessThan(0.1);
    expect(await overlayPaused()).toBe(true);

    // Tail export with V1 present: duration extends to the overlay end.
    const tailMp4 = testInfo.outputPath("tail.mp4");
    const tailAvi = testInfo.outputPath("tail.avi");
    await exportFile(page, "#btn-export", tailMp4);
    await exportFile(page, "#btn-export-avi", tailAvi);
    for (const out of [tailMp4, tailAvi]) {
      expect(duration(out)).toBeGreaterThan(2.7);
      const early = frameAt(out, 0.5);
      const [, , earlyB] = rgbAt(early, 320, 180, 0.08, 0.08);
      expect(earlyB).toBeGreaterThan(120);
      const late = frameAt(out, 2.3);
      const [lr, lg, lb] = rgbAt(late, 320, 180, 0.08, 0.08);
      expect(lr + lg + lb).toBeLessThan(60);
      const [, lateG, lateB] = rgbAt(late, 320, 180, 0.7, 0.7);
      expect(lateG).toBeGreaterThan(lateB + 60);
    }

    const unhandled = await page.evaluate(() => window.__unhandled || []);
    expect(unhandled, unhandled.join("\n")).toEqual([]);
    expect(errors.filter((e) => !e.includes("willReadFrequently")), errors.join("\n")).toEqual([]);
  });

  test("split leaves V1 alone while an overlay is selected, and the toolbar timecode stays visible at 1280px", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/?lang=es");
    await loadClip(page, sampleA);
    await page.click("#btn-add-video-track");
    await page.setInputFiles("#overlay-video-input", sampleB);
    await expect(page.locator("[data-overlay-video-id]")).toHaveCount(1);
    await page.evaluate(() => { const s = document.getElementById("seek"); s.value = "1"; s.dispatchEvent(new Event("input", { bubbles: true })); s.dispatchEvent(new Event("change", { bubbles: true })); });
    await page.locator("[data-overlay-video-id]").click({ position: { x: 8, y: 8 } });
    await page.keyboard.press("b");
    await expect(page.locator("#clip-list .clip-row")).toHaveCount(1);
    await page.locator("#clip-list .clip-row").click({ position: { x: 8, y: 8 } });
    await page.keyboard.press("b");
    await expect(page.locator("#clip-list .clip-row")).toHaveCount(2);

    const layout = await page.evaluate(() => {
      const tc = document.getElementById("timeline-tc");
      const total = document.querySelector(".timeline-toolbar .total-duration");
      const tb = document.querySelector(".timeline-toolbar").getBoundingClientRect();
      const a = tc.getBoundingClientRect();
      const b = total.getBoundingClientRect();
      return { text: tc.textContent, tcRight: a.right, totalRight: b.right, tbRight: tb.right, scroll: tc.scrollWidth, client: tc.clientWidth };
    });
    expect(layout.text).toMatch(/^\d{2}:\d{2}:\d{2}:\d{2}$/);
    expect(layout.tcRight).toBeLessThanOrEqual(layout.tbRight + 1);
    expect(layout.totalRight).toBeLessThanOrEqual(layout.tbRight + 1);
    expect(layout.scroll).toBeLessThanOrEqual(layout.client + 1);
  });

  test("export rounds odd source dimensions down to even", async ({ page }, testInfo) => {
    test.setTimeout(120000);
    const odd = testInfo.outputPath("odd.mp4");
    execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "testsrc=size=321x181:rate=20:duration=1", "-c:v", "libx264", "-pix_fmt", "yuv444p", odd], { stdio: "ignore" });
    await page.goto("/?lang=es");
    await loadClip(page, odd);
    const out = testInfo.outputPath("odd-export.mp4");
    await exportFile(page, "#btn-export", out);
    const dims = execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", out]).toString().trim();
    expect(dims).toBe("320,180");
  });

  test("AI chat assistant: mock tool calls apply title + contrast + remove silences and undo in one step", async ({ page }, testInfo) => {
    const errors = attachErrorGuards(page);
    const silenceClip = path.join(fixturesDir, "with-silences.mp4");
    if (!fs.existsSync(silenceClip)) {
      execFileSync("ffmpeg", [
        "-y", "-f", "lavfi", "-i", "color=c=0x1e293b:s=320x180:d=4.5:r=25",
        "-f", "lavfi", "-i", "sine=f=440:d=1.0:r=44100",
        "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono:d=1.5",
        "-f", "lavfi", "-i", "sine=f=660:d=1.0:r=44100",
        "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono:d=1.0",
        "-filter_complex", "[1:a][2:a][3:a][4:a]concat=n=4:v=0:a=1[a]",
        "-map", "0:v", "-map", "[a]", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "96k", "-shortest", silenceClip,
      ], { stdio: "ignore" });
    }

    await page.goto("/?lang=es");
    await loadClip(page, silenceClip);

    const initialDuration = await page.evaluate(() => parseFloat(document.getElementById("seek").max));
    expect(initialDuration).toBeGreaterThan(4.0);

    // Mock an OpenAI-compatible endpoint
    let callCount = 0;
    await page.route("https://mock-ai.local/v1/chat/completions", async (route) => {
      const req = route.request().postDataJSON();
      const msgs = req.messages || [];
      const lastMsg = msgs[msgs.length - 1];
      callCount++;

      // Second round after tool results -> final summary text
      if (lastMsg.role === "tool") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            choices: [{ message: { role: "assistant", content: "Listo, cambios aplicados." } }],
          }),
        });
      }

      const text = String(lastMsg.content || "").toLowerCase();
      if (text.includes("silencios")) {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            choices: [{
              message: {
                role: "assistant",
                content: "",
                tool_calls: [{
                  id: "tc_sil_" + callCount,
                  type: "function",
                  function: { name: "remove_silences", arguments: JSON.stringify({ thresholdDb: -35, minDuration: 0.4 }) },
                }],
              },
            }],
          }),
        });
      }

      if (text.includes("sin herramientas")) {
        return route.fulfill({
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({ error: { message: "Model does not support tools" } }),
        });
      }

      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          choices: [{
            message: {
              role: "assistant",
              content: "",
              tool_calls: [
                {
                  id: "tc_title_" + callCount,
                  type: "function",
                  function: { name: "add_title", arguments: JSON.stringify({ text: "Hola", start: 0, end: 2.5, position: "top" }) },
                },
                {
                  id: "tc_color_" + callCount,
                  type: "function",
                  function: { name: "adjust_color", arguments: JSON.stringify({ contrastDelta: 20 }) },
                },
              ],
            },
          }],
        }),
      });
    });

    // Open AI drawer and save mock settings
    await page.click("#btn-toggle-ai");
    await expect(page.locator("#ai-panel")).toBeVisible();
    await page.click("#ai-settings-toggle");
    await page.fill("#ai-base-url", "https://mock-ai.local/v1");
    await page.fill("#ai-model", "mock-model");
    await page.fill("#ai-api-key", "sk-mock-key");
    await page.click("#ai-save-settings");
    await expect(page.locator("#ai-settings-status")).toContainText("guardada");

    // Verify no horizontal overflow while panel is open (both desktop 1280x800 and mobile 390x844)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(2);

    // Turn 1: add title + boost contrast in one turn
    await page.fill("#ai-input", "Pon un título 'Hola' al principio y sube el contraste");
    await page.click("#ai-send");
    await expect(page.locator(".ai-msg-assistant .ai-action-ok")).toHaveCount(2);
    await expect(page.locator("#overlay-list .overlay-row")).toHaveCount(1);
    await expect(page.locator("#overlay-list .ov-text")).toHaveValue("Hola");
    await expect(page.locator("#filter-contrast")).toHaveValue("120");

    // The toolbar stays reachable while the AI panel is open
    await expect(page.locator("#ai-panel")).toBeVisible();
    if (testInfo.project.name === "mobile-chromium") {
      const toolbar = await page.locator(".timeline-toolbar").boundingBox();
      const panel = await page.locator("#ai-panel").boundingBox();
      expect(toolbar.y).toBeGreaterThanOrEqual(0);
      expect(toolbar.y + toolbar.height).toBeLessThanOrEqual(panel.y);
      const hit = await page.locator("#btn-undo").evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el === document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      });
      expect(hit).toBe(true);
      await page.screenshot({ path: testInfo.outputPath("mobile-undo-fixed.png") });
    }
    // Single undo reverts BOTH changes from the turn
    await page.click("#btn-undo");
    await expect(page.locator("#overlay-list .overlay-row")).toHaveCount(0);
    await expect(page.locator("#filter-contrast")).toHaveValue("100");

    // Turn 2: real silence removal on with-silences.mp4 (4.5s -> 2 clips, ~2.1s)
    await page.fill("#ai-input", "Corta los silencios");
    await page.click("#ai-send");
    await expect(page.locator("#clip-list .clip-row")).toHaveCount(2);
    const afterSilenceDuration = await page.evaluate(() => parseFloat(document.getElementById("seek").max));
    expect(afterSilenceDuration).toBeLessThan(2.8);
    expect(afterSilenceDuration).toBeGreaterThan(1.5);

    // Undo restores original single clip and duration
    await page.click("#btn-undo");
    await expect(page.locator("#clip-list .clip-row")).toHaveCount(1);
    const restoredDuration = await page.evaluate(() => parseFloat(document.getElementById("seek").max));
    expect(restoredDuration).toBeGreaterThan(4.0);

    // Turn 3: unsupported tools error is reported cleanly
    await page.fill("#ai-input", "Prueba sin herramientas");
    await page.click("#ai-send");
    await expect(page.locator(".ai-msg-assistant.is-error")).toContainText("tool/function calling");

    const unhandled = await page.evaluate(() => window.__unhandled || []);
    expect(unhandled, unhandled.join("\n")).toEqual([]);
    expect(errors.filter((e) => !e.includes("willReadFrequently") && !e.includes("status of 400")), errors.join("\n")).toEqual([]);
  });


  test("chroma key: green screen overlay reveals V1 in preview, MP4 and AVI, undo works", async ({ page }, testInfo) => {
    test.setTimeout(240000);
    const errors = attachErrorGuards(page);
    const bg = testInfo.outputPath("chroma-bg-blue.mp4");
    const fg = testInfo.outputPath("chroma-green.mp4");
    execFileSync("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "color=c=0x1030d0:s=320x180:d=2:r=20",
      "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo:d=2", "-shortest",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", bg,
    ], { stdio: "ignore" });
    execFileSync("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "color=c=0x00FF00:s=320x180:d=2:r=20,drawbox=x=120:y=60:w=80:h=60:color=red:t=fill",
      "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo:d=2", "-shortest",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", fg,
    ], { stdio: "ignore" });

    await page.goto("/?lang=es");
    await loadClip(page, bg);
    await page.click("#btn-add-video-track");
    await page.click("[data-add-video-track='2']");
    await page.setInputFiles("#overlay-video-input", fg);
    await expect(page.locator("[data-overlay-video-id]")).toHaveCount(1);
    await page.locator("[data-overlay-video-id]").click({ position: { x: 8, y: 8 } });

    const setRange = async (sel, value) => {
      await page.locator(sel).evaluate((el, v) => {
        el.value = String(v);
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }, value);
    };
    await setRange("#ov-vid-scale", 1);
    await setRange("#ov-vid-x", 0);
    await setRange("#ov-vid-y", 0);

    const dims = () => page.evaluate(() => {
      const c = document.getElementById("preview-canvas");
      return { w: c.width, h: c.height };
    });
    const rgbAt = (px, w, h, fx, fy, stride = 4) => {
      const i = (Math.floor(h * fy) * w + Math.floor(w * fx)) * stride;
      return [px[i], px[i + 1], px[i + 2]];
    };
    const isBlue = ([r, g, b]) => b > 120 && b > r + 60 && b > g + 60;
    const isGreen = ([r, g, b]) => g > 140 && g > r + 60 && g > b + 60;
    const isRed = ([r, g, b]) => r > 140 && r > g + 60 && r > b + 60;

    const d = await dims();
    await expect.poll(async () => isGreen(rgbAt(await previewPixels(page), d.w, d.h, 0.1, 0.1))).toBe(true);
    expect(isRed(rgbAt(await previewPixels(page), d.w, d.h, 0.5, 0.5))).toBe(true);

    const chromaBox = page.locator(".chroma-key-controls").last();
    await expect(chromaBox.locator(".chroma-enabled")).toBeVisible();
    await chromaBox.locator(".chroma-enabled").check();
    await expect(chromaBox.locator(".chroma-color")).toHaveValue("#00ff00");

    await expect.poll(async () => isBlue(rgbAt(await previewPixels(page), d.w, d.h, 0.1, 0.1))).toBe(true);
    const keyed = await previewPixels(page);
    expect(isBlue(rgbAt(keyed, d.w, d.h, 0.9, 0.9))).toBe(true);
    expect(isRed(rgbAt(keyed, d.w, d.h, 0.5, 0.5))).toBe(true);

    // Playing preview uses the same keyed composite.
    await page.click("#btn-play");
    await page.waitForTimeout(400);
    const playing = await previewPixels(page);
    expect(isBlue(rgbAt(playing, d.w, d.h, 0.1, 0.1))).toBe(true);
    expect(isRed(rgbAt(playing, d.w, d.h, 0.5, 0.5))).toBe(true);
    await page.click("#btn-play");

    // Undo disables the key; redo brings it back.
    await page.click("#btn-undo");
    await expect.poll(async () => isGreen(rgbAt(await previewPixels(page), d.w, d.h, 0.1, 0.1))).toBe(true);
    await page.click("#btn-redo");
    await expect.poll(async () => isBlue(rgbAt(await previewPixels(page), d.w, d.h, 0.1, 0.1))).toBe(true);

    const outMp4 = testInfo.outputPath("chroma.mp4");
    const outAvi = testInfo.outputPath("chroma.avi");
    await exportFile(page, "#btn-export", outMp4);
    await exportFile(page, "#btn-export-avi", outAvi);
    for (const out of [outMp4, outAvi]) {
      const raw = execFileSync("ffmpeg", ["-v", "error", "-ss", "0.5", "-i", out, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 64 * 1024 * 1024 });
      const w = 320, h = 180;
      expect(raw.length).toBe(w * h * 3);
      const corner = rgbAt(raw, w, h, 0.1, 0.1, 3);
      const other = rgbAt(raw, w, h, 0.9, 0.85, 3);
      const center = rgbAt(raw, w, h, 0.5, 0.5, 3);
      expect(isBlue(corner), out + " corner " + corner).toBe(true);
      expect(isBlue(other), out + " other " + other).toBe(true);
      expect(isRed(center), out + " center " + center).toBe(true);
    }

    const unhandled = await page.evaluate(() => window.__unhandled || []);
    expect(unhandled, unhandled.join("\n")).toEqual([]);
    expect(errors.filter((e) => !e.includes("willReadFrequently")), errors.join("\n")).toEqual([]);
  });

  test("chroma key on V1 turns keyed areas black", async ({ page }, testInfo) => {
    test.setTimeout(120000);
    const errors = attachErrorGuards(page);
    const fg = testInfo.outputPath("chroma-v1-green.mp4");
    execFileSync("ffmpeg", [
      "-y", "-f", "lavfi", "-i", "color=c=0x00FF00:s=320x180:d=1.5:r=20,drawbox=x=120:y=60:w=80:h=60:color=red:t=fill",
      "-f", "lavfi", "-i", "anullsrc=r=44100:cl=stereo:d=2", "-shortest",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", fg,
    ], { stdio: "ignore" });
    await page.goto("/?lang=es");
    await loadClip(page, fg);
    const d = await page.evaluate(() => {
      const c = document.getElementById("preview-canvas");
      return { w: c.width, h: c.height };
    });
    const rgbAt = (px, fx, fy) => {
      const i = (Math.floor(d.h * fy) * d.w + Math.floor(d.w * fx)) * 4;
      return [px[i], px[i + 1], px[i + 2]];
    };
    await page.locator("#clip-list .clip-row").first().click();
    const box = page.locator("#clip-inspector .chroma-key-controls, .chroma-key-controls").first();
    await box.locator(".chroma-enabled").check();
    await expect.poll(async () => {
      const p = rgbAt(await previewPixels(page), 0.1, 0.1);
      return p[0] + p[1] + p[2];
    }).toBeLessThan(40);
    const center = rgbAt(await previewPixels(page), 0.5, 0.5);
    expect(center[0]).toBeGreaterThan(140);
    const unhandled = await page.evaluate(() => window.__unhandled || []);
    expect(unhandled, unhandled.join("\n")).toEqual([]);
    expect(errors.filter((e) => !e.includes("willReadFrequently")), errors.join("\n")).toEqual([]);
  });

});
