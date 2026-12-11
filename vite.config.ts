import { defineConfig } from "vite";
import basicSsl from "@vitejs/plugin-basic-ssl";
import { viteSingleFile } from "vite-plugin-singlefile";
import { VitePWA } from "vite-plugin-pwa";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MAX_TRANSFER_FILE_LABEL } from "./shared/segments";
import {
  DEFAULT_FRAME_BYTES,
  DEFAULT_TX_FPS,
  FRAME_BYTES_OPTIONS,
  TX_FPS_OPTIONS,
} from "./shared/send-settings";
import { htmlTokens } from "./build/html-tokens";
import { inlineCodecWasm } from "./build/inline-codec-wasm";
import { useInlineVariants } from "./build/use-inline-variants";
import { rewriteStandaloneLinks } from "./build/rewrite-standalone-links";
import { standaloneCsp } from "./build/standalone-csp";
import { emitAs } from "./build/emit-as";
import { rootPwaHead } from "./build/root-pwa-head";
import { licenseBanner } from "./build/license-banner";
import { diagnosticsEndpoint } from "./build/diagnostics-endpoint";
import { i18nPages } from "./build/i18n-pages";

// Where the site is published, used only to make the social-card URLs absolute
// — scrapers are inconsistent about resolving relative ones. Override with
// VITE_SITE_URL when deploying somewhere else; nothing else depends on it, and
// the build still works under any subpath.
const SITE_URL = process.env.VITE_SITE_URL ?? "https://hyzhuzzz.github.io/decimen-optical-transfer/";
const SOURCE_REPO_URL = "https://github.com/hyzhuzzz/decimen-optical-transfer";
const NOBLE_HASHES_NOTICE = readFileSync(resolve(__dirname, "licenses/noble-hashes.txt"), "utf8").trim();

// Shared-window capture uses a secure context. The Windows launcher serves
// the same pages from the local loopback address.
//
// Modes:
//   (default)           the site — three pages, PWA, offline after first visit
//   standalone-send     one self-contained Screen-Transfer-Send.html
//   standalone-receive  one self-contained Screen-Transfer-Receive.html
//
// The plugins live in build/, one file each.

const pkg = JSON.parse(readFileSync(resolve(__dirname, "package.json"), "utf8")) as {
  version: string;
};

// Shared between the root PWA manifest and the per-locale manifests emitted
// by i18nPages() — one identity, translated descriptions.
const MANIFEST_BASE = {
  name: "Screen Transfer",
  short_name: "Screen Transfer",
  description:
    "Transfer files through a shared application window.",
  theme_color: "#070a11",
  background_color: "#070a11",
  display: "standalone" as const,
  icons: [
    { src: "screen-transfer.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
  ],
};

/**
 * Short commit hash for the footer, "-dirty" appended when the build includes
 * uncommitted work. A standalone file found on a USB stick months later can
 * then say exactly what it was built from. "unknown" outside a git checkout
 * (a source tarball still has to build).
 */
function buildId(): string {
  const git = (cmd: string) =>
    execSync(cmd, { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  try {
    const hash = git("git rev-parse --short HEAD");
    return git("git status --porcelain").length > 0 ? `${hash}-dirty` : hash;
  } catch {
    return "unknown";
  }
}

/** Render a <select>'s options from the canonical lists in send-settings.ts. */
const selectOptions = (values: readonly number[], selected: number) =>
  values
    .map((v) => (v === selected ? `<option selected>${v}</option>` : `<option>${v}</option>`))
    .join("");

// One token set for every mode — the standalone pages carry these tokens too.
const TOKENS = {
  MAX_FILE_LABEL: MAX_TRANSFER_FILE_LABEL,
  SITE_URL,
  SOURCE_REPO_URL,
  TX_FPS_OPTIONS: selectOptions(TX_FPS_OPTIONS, DEFAULT_TX_FPS),
  FRAME_BYTES_OPTIONS: selectOptions(FRAME_BYTES_OPTIONS, DEFAULT_FRAME_BYTES),
  APP_VERSION: pkg.version,
  BUILD_ID: buildId(),
};

export default defineConfig(({ mode }) => {
  const standalone = mode === "standalone-send" || mode === "standalone-receive";
  const page = mode === "standalone-send" ? "send" : "receive";
  const outDir = "dist-standalone";

  if (standalone) {
    return {
      base: "./",
      publicDir: false,
      plugins: [
        htmlTokens(TOKENS),
        useInlineVariants(__dirname),
        inlineCodecWasm(),
        rewriteStandaloneLinks(page),
        standaloneCsp(page),
        viteSingleFile(),
        licenseBanner(pkg.version, SOURCE_REPO_URL, NOBLE_HASHES_NOTICE),
        emitAs(outDir, `${page}/index.html`, `Screen-Transfer-${page === "send" ? "Send" : "Receive"}.html`),
      ],
      // Workers are bundled in their own Rollup pass and do not inherit the
      // plugin list, so both plugins have to be registered again here.
      worker: { format: "iife", plugins: () => [useInlineVariants(__dirname), inlineCodecWasm()] },
      build: {
        // The entries await initI18n() before touching the DOM.
        target: "es2022",
        outDir,
        emptyOutDir: false,
        assetsInlineLimit: Number.MAX_SAFE_INTEGER,
        rollupOptions: { input: resolve(__dirname, `${page}/index.html`) },
      },
    };
  }

  return {
    base: "./",
    publicDir: "public-screen",
    plugins: [
      htmlTokens(TOKENS),
      basicSsl(),
      VitePWA({
        registerType: "autoUpdate",
        // We inject our own registration — see rootPwaHead().
        injectRegister: false,
        manifest: {
          ...MANIFEST_BASE,
          start_url: "./",
        },
        workbox: {
          // Without this a rebuilt site serves stale pages indefinitely.
          // `registerType: "autoUpdate"` gives the new worker skipWaiting(), so
          // it activates at once — but activating is not the same as taking
          // over: an already-open tab stays bound to the OLD worker, which goes
          // on serving the previous precache. The visible symptom is that a
          // hard reload shows your changes and an ordinary one undoes them,
          // because only the hard reload bypasses the service worker.
          // clientsClaim() makes the new worker adopt open clients immediately.
          clientsClaim: true,
          // webmanifest included so the per-locale manifests emitted by
          // i18nPages() are served offline alongside their page trees.
          globPatterns: ["**/*.{js,css,html,wasm,png,svg,webmanifest}"],
          // Received media plays from the Cache API at a real URL: iOS Safari
          // will not reliably play a blob: URL handed to <video>/<audio>, but
          // WebKit's media loader is happy with ranged HTTP responses. The
          // receiver fills this cache (see servableMediaUrl in receive/main.ts)
          // and workbox's rangeRequests plugin answers AVFoundation's Range
          // probes from it.
          runtimeCaching: [
            {
              urlPattern: /\/received-media\//,
              handler: "CacheOnly" as const,
              options: {
                cacheName: "received-media",
                rangeRequests: true,
                matchOptions: { ignoreSearch: true },
              },
            },
          ],
        },
      }),
      rootPwaHead(),
      // After rootPwaHead so the locale copies see the final SW registration
      // and manifest link; emits in writeBundle, before the SW precache glob.
      i18nPages({ siteUrl: SITE_URL, tokens: TOKENS, manifest: MANIFEST_BASE }),
      licenseBanner(pkg.version, SOURCE_REPO_URL, NOBLE_HASHES_NOTICE),
      diagnosticsEndpoint(pkg.version),
    ],
    build: {
      // Same ES2022/top-level-await floor as the standalone build above.
      target: "es2022",
      rollupOptions: {
        input: {
          index: resolve(__dirname, "index.html"),
          send: resolve(__dirname, "send/index.html"),
          receive: resolve(__dirname, "receive/index.html"),
        },
      },
    },
    server: { host: true },
    preview: { host: true },
  };
});
