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
});
