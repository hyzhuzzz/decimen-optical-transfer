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
  const sender = pathToFileURL(resolve("dist-standalone/decimen-sender.html")).href;
  await page.goto(sender, { waitUntil: "networkidle" });

  const input = page.locator("#cfg-file");
  const stage = page.locator("#stage");
  const normalFile = { name: "small.txt", mimeType: "text/plain", buffer: Buffer.from("Decimen smoke test") };
  await input.setInputFiles(normalFile);
  await stage.waitFor({ state: "visible" });
  await page.waitForFunction(() => document.querySelector("#qr").width > 16);
  await page.locator("#qr-fullscreen").click();
  await page.waitForFunction(() => document.body.classList.contains("qr-full"));
  const fit = await page.locator("#qr").evaluate((canvas) => ({
    width: canvas.getBoundingClientRect().width, height: canvas.getBoundingClientRect().height,
    available: Math.min(innerWidth, innerHeight),
  }));
  assert.ok(Math.min(fit.width, fit.height) >= fit.available * 0.95);

  const compact = await context.newPage();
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
  await compact.locator("#cfg-grid").selectOption("6", { force: true });
  await compact.locator("#cfg-file").setInputFiles(largeFile);
  await compact.waitForFunction(() => document.querySelector("#specs").textContent.includes("Sending segment"));
  await compact.waitForFunction(() => document.querySelector("#qr").width > 16);
  await compact.locator("#lock-segment").check();
  await compact.locator("#segment-picker").selectOption({ value: "6" });
  await compact.waitForFunction(() => document.querySelector("#specs").textContent.includes("Sending segment 7/13"));
  await compact.locator("#qr-fullscreen").click();
  await compact.waitForFunction(() => {
    const { width, height } = document.querySelector("#qr").getBoundingClientRect();
    return document.body.classList.contains("qr-full") && Math.abs(width / height - 1.5) < 0.01
      && height >= (innerHeight - document.querySelector("#group-controls").offsetHeight) * 0.95;
  });
  const toolbar = compact.locator("#group-controls");
  assert.ok(await toolbar.isVisible());
  assert.equal(await toolbar.getByRole("button").count(), 13);
  const group3 = toolbar.getByRole("button", { name: "Group 3", exact: true });
  const group9 = toolbar.getByRole("button", { name: "Group 9", exact: true });
  await group3.click();
  await group9.click();
  assert.equal(await toolbar.locator('button[aria-pressed="true"]').count(), 2);
  await group3.click();
  assert.equal(await group9.getAttribute("aria-pressed"), "true");
  assert.equal(await toolbar.locator('button[aria-pressed="true"]').count(), 1);
  await new Promise((resolve) => setTimeout(resolve, 1800));
  assert.match(await compact.locator("#specs").textContent(), /Sending segment 7\/13/);
  await compact.keyboard.press("ArrowRight");
  await compact.waitForFunction(() => document.querySelector("#specs").textContent.includes("Sending segment 8/13"));
  assert.equal(await toolbar.getByRole("button", { name: "All", exact: true }).getAttribute("aria-pressed"), "true");
  assert.deepEqual(errors, []);
  assert.equal(requests, 0);
  console.log("Offline sender generated QR frames for single-stream and segmented files.");
} finally {
  await browser.close();
  await rm(largeFile, { force: true });
  await rmdir(dir);
}
