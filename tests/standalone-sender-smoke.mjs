import assert from "node:assert/strict";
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
  const page = await browser.newPage({ locale: "en-US" });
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

  const file = await open(largeFile, "w");
  await file.truncate(65 * 1024 ** 2);
  await file.close();
  await input.setInputFiles(largeFile);
  await page.waitForFunction(() => document.querySelector("#specs").textContent.includes("Sending segment"));
  assert.deepEqual(errors, []);
  assert.equal(requests, 0);
  console.log("Offline sender generated QR frames for single-stream and segmented files.");
} finally {
  await browser.close();
  await rm(largeFile, { force: true });
  await rmdir(dir);
}
