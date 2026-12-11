import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, open, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [playwrightFile, executablePath] = process.argv.slice(2);
assert.ok(playwrightFile && executablePath, "Pass the Playwright module and Chromium executable paths");
const { chromium } = await import(pathToFileURL(resolve(playwrightFile)).href);
const browser = await chromium.launch({ executablePath, headless: true });
const dir = await mkdtemp(join(tmpdir(), "decimen-offline-send-"));
const largeFile = join(dir, "segmented.txt");
try {
  const context = await browser.newContext({ locale: "en-US", viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  const errors = [];
  let requests = 0;
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route(/^https?:/, (route) => { requests++; return route.abort(); });
  const sender = pathToFileURL(resolve("dist-standalone/Screen-Transfer-Send.html")).href;
  await page.goto(sender, { waitUntil: "networkidle" });
  assert.equal(await page.locator("#cfg-grid").inputValue(), "6");
  assert.equal(await page.locator("#cfg-fps").inputValue(), "60");
  assert.equal(await page.locator("#cfg-bytes").inputValue(), "2953");
  assert.equal(await page.locator("#lock-segment").isChecked(), true);
  assert.equal(await page.locator("#mode-picker, #pane-demo, #export-panel").count(), 0);

  const input = page.locator("#cfg-file");
  const stage = page.locator("#stage");
  const normalFile = { name: "small.txt", mimeType: "text/plain", buffer: Buffer.from("Decimen smoke test") };
  await page.locator("#cfg-grid").selectOption({ value: "1" }, { force: true });
  await input.setInputFiles(normalFile);
  await stage.waitFor({ state: "visible" });
  await page.waitForFunction(() => document.querySelector("#qr").width > 16);
  assert.match(await page.locator("#specs").textContent(), /Sending segment 1\/1/);
  await page.locator("#qr-fullscreen").click();
  await page.waitForFunction(() => document.body.classList.contains("qr-full"));
  const fit = await page.locator("#qr").evaluate((canvas) => ({
    width: canvas.getBoundingClientRect().width, height: canvas.getBoundingClientRect().height,
    available: Math.min(innerWidth, innerHeight),
  }));
  assert.ok(Math.min(fit.width, fit.height) >= fit.available * 0.95);

  const frame = await page.locator("#qr").screenshot();
  const receiver = await context.newPage();
  receiver.on("pageerror", (error) => errors.push(error.message));
  await receiver.route(/^https?:/, (route) => { requests++; return route.abort(); });
  await receiver.addInitScript((base64) => {
    navigator.mediaDevices.getDisplayMedia = async ({ audio, video }) => {
      if (audio !== false || video.displaySurface !== "window") throw new Error("Expected silent window sharing");
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const stream = canvas.captureStream(30);
      const ctx = canvas.getContext("2d");
      const tick = setInterval(() => {
        if (stream.getVideoTracks()[0].readyState === "ended") clearInterval(tick);
        else ctx.drawImage(image, 0, 0);
      }, 34);
      return stream;
    };
  }, frame.toString("base64"));
  const receiverPage = pathToFileURL(resolve("dist-standalone/Screen-Transfer-Receive.html")).href;
  await receiver.goto(receiverPage, { waitUntil: "networkidle" });
  assert.equal(await receiver.locator("#start, #cfg-camera").count(), 0);
  await receiver.locator("#start-window").click();
  const received = receiver.locator('a[download="small.txt"]');
  await received.waitFor({ state: "visible" });
  const contents = await received.evaluate(async ({ href }) => (await fetch(href)).text());
  assert.equal(contents, normalFile.buffer.toString("utf8"));
  await receiver.close();

  const compact = await context.newPage();
  await compact.setViewportSize({ width: 1920, height: 960 });
  compact.on("pageerror", (error) => errors.push(error.message));
  await compact.route(/^https?:/, (route) => { requests++; return route.abort(); });
  await compact.goto(`${sender}#compact`, { waitUntil: "networkidle" });
  assert.equal(await compact.locator("body").evaluate((body) => body.classList.contains("compact-mode")), true);
  const logo = await compact.locator(".brand-logo").boundingBox();
  assert.ok(logo && logo.width <= 40, "The original logo stays inside the compact header");
  const file = await open(largeFile, "w");
  await file.truncate(104 * 1024 ** 2);
  await file.write(randomBytes(48 * 1024), 0, 48 * 1024, 6 * 8 * 1024 ** 2);
  await file.close();
  await compact.locator("#cfg-file").setInputFiles(largeFile);
  await compact.waitForFunction(() => document.querySelector("#specs").textContent.includes("Sending segment"));
  await compact.waitForFunction(() => document.querySelector("#qr").width > 16);
  await compact.locator("#segment-picker").selectOption({ value: "6" });
  await compact.waitForFunction(() => document.querySelector("#specs").textContent.includes("Sending segment 7/13"));
  await compact.locator("#qr-fullscreen").click();
  await compact.waitForFunction(() => {
    const { width, height } = document.querySelector("#qr").getBoundingClientRect();
    return document.body.classList.contains("qr-full") && Math.abs(width / height - 1.5) < 0.01
      && height >= innerHeight - 1;
  });
  const toolbar = compact.locator("#group-controls");
  assert.ok(await toolbar.isVisible());
  assert.equal(await toolbar.getByRole("switch").count(), 12);
  const group3 = toolbar.getByRole("switch", { name: "Group 3", exact: true });
  const group9 = toolbar.getByRole("switch", { name: "Group 9", exact: true });
  const sidebar = await toolbar.boundingBox();
  const grid = await compact.locator("#qr").boundingBox();
  assert.ok(sidebar && grid && sidebar.x + sidebar.width <= grid.x && grid.height >= 959);
  assert.ok((await group3.boundingBox()).height >= 44);
  await group3.click();
  await group9.click();
  assert.equal(await toolbar.getByRole("switch", { checked: true }).count(), 2);
  await group3.click();
  assert.equal(await group9.getAttribute("aria-checked"), "true");
  assert.equal(await toolbar.getByRole("switch", { checked: true }).count(), 1);
  console.log(`1920×960 fullscreen: ${Math.round(sidebar.width)} px controls and a ${Math.round(grid.width)}×${Math.round(grid.height)} QR grid.`);

  await compact.setViewportSize({ width: 900, height: 520 });
  await compact.waitForFunction(() => {
    const canvas = document.querySelector("#qr").getBoundingClientRect();
    const stage = document.querySelector("#stage").getBoundingClientRect();
    return canvas.left >= stage.left - 1 && canvas.right <= stage.right + 1
      && canvas.top >= stage.top - 1 && canvas.bottom <= stage.bottom + 1;
  });
  const lastGroup = toolbar.getByRole("switch", { name: "Group 12", exact: true });
  await lastGroup.click();
  assert.equal(await lastGroup.getAttribute("aria-checked"), "true");
  assert.ok(await toolbar.evaluate((panel) => panel.scrollTop > 0));
  await new Promise((resolve) => setTimeout(resolve, 1800));
  assert.match(await compact.locator("#specs").textContent(), /Sending segment 7\/13/);
  await compact.keyboard.press("ArrowRight");
  await compact.waitForFunction(() => document.querySelector("#specs").textContent.includes("Sending segment 8/13"));
  assert.equal(await toolbar.getByRole("button", { name: "All", exact: true }).getAttribute("aria-pressed"), "true");
  assert.deepEqual(errors, []);
  assert.equal(requests, 0);
  console.log("Offline sender used the same segmented workflow for small and large files.");
} finally {
  await browser.close();
  await rm(largeFile, { force: true });
  await rmdir(dir);
}
