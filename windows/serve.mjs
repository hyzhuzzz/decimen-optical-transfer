import { spawn } from "node:child_process";
import { createReadStream, existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { coverRoute } from "./cover-control.mjs";

const args = process.argv.slice(2);
const folder = dirname(fileURLToPath(import.meta.url));
const site = resolve(folder, args.find((arg) => arg !== "--open") ?? "../dist");
const origin = "http://127.0.0.1:4818";
const executable = resolve(folder, "PrivacyCover.exe");
const launch = process.platform === "win32" && existsSync(executable)
  ? (chinese) => spawn(executable, chinese ? ["--zh"] : [])
  : undefined;
const cover = coverRoute(origin, launch);
const mime = {
  ".css": "text/css",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".js": "text/javascript",
  ".json": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
  ".webmanifest": "application/manifest+json",
};

createServer(async (request, response) => {
  try {
    const url = new URL(request.url, origin);
    if (url.pathname === "/_decimen/cover") return cover(request, response, url);
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }
    const path = decodeURIComponent(url.pathname);
    const file = resolve(site, `.${path.endsWith("/") ? `${path}index.html` : path}`);
    if (!file.startsWith(`${site}${sep}`)) {
      response.writeHead(404).end();
      return;
    }
    const info = await stat(file);
    if (!info.isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      "Content-Type": mime[extname(file)] ?? "application/octet-stream",
      "Content-Length": info.size,
      "Cache-Control": "no-cache",
    });
    if (request.method === "HEAD") response.end();
    else createReadStream(file).on("error", () => response.destroy()).pipe(response);
  } catch {
    if (response.headersSent) response.destroy();
    else response.writeHead(404).end();
  }
}).on("error", (error) => {
  console.error(error.code === "EADDRINUSE" ? `Already in use: ${origin}` : error.message);
  process.exitCode = 1;
}).listen(4818, "127.0.0.1", () => {
  console.log(`Screen Transfer is ready. Open ${origin}/ in Edge or Chrome.`);
  console.log("Keep this window open. Press Ctrl+C to stop.");
  if (process.platform === "win32" && args.includes("--open")) {
    const browser = spawn("explorer.exe", [`${origin}/`], { detached: true, windowsHide: true, stdio: "ignore" });
    browser.on("error", (error) => console.error(error.message));
    browser.unref();
  }
});
process.once("exit", cover.close);
