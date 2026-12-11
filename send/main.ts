// Sender: turn a file into an endless fountain-coded QR stream.
//
// Tuning notes from the experiments this PoC is distilled from:
// - Frame payload sets the QR version; denser wins on goodput as long as the
//   receiver can still decode it. 1465 bytes ≈ V27 is a safe middle ground
//   for arbitrary monitors; 2953 (V40) is the ceiling and works phone-to-
//   phone at close range.
// - The mask pattern is pinned (any declared mask is valid to a decoder);
//   this skips the spec's 8-way mask evaluation and speeds generation ~4×.
// - Displays need each frame shown for ≥2 refresh cycles or captures catch
//   the transition; 24 fps on a 60 Hz screen is comfortable.
// - Error correction stays at L by default: the fountain layer already
//   handles erasures, and a frame is either decoded whole or discarded.

import { fitQrDisplaySize } from "../shared/display";
import { gridDims, rasterizeQr } from "../shared/qr-raster";
import {
  fillRuntimeTokens,
  fmtInt,
  fmtNumber,
  formatBytesL,
  initI18n,
  localizeError,
  msg,
} from "../shared/i18n";
import { QUIET_ZONE_MODULES as MARGIN, createFrameQr, type EccLevel, type FrameQr } from "./qr-frame";
import { hexToBytes } from "@noble/hashes/utils.js";
import { LTEncoder } from "../shared/fountain";
import { groupPlayback, lockedSegmentSequence, lockedSegmentSweepLength, segmentFrameRange, segmentSequence } from "./segment-carousel";
import {
  MAX_TRANSFER_FILE_BYTES,
  MAX_TRANSFER_FILE_LABEL,
  SEGMENT_BYTES,
  hashBlob,
  segmentCount,
  segmentGroupRanges,
  type Segment,
} from "../shared/segments";
import { transferCopy } from "../shared/transfer-copy";
import { compactWindow } from "../shared/compact-window";
import {
  SEGMENT_HEADER_LEN,
  fnv1a,
  packFile,
  packFrame,
  type FrameHeader,
  type PackedOpticalFile,
} from "../shared/protocol";
import { statusLine } from "../shared/status-line";
import { requestScreenWakeLock } from "../shared/wake-lock";

await initI18n();
compactWindow("send");

const LOOKAHEAD = 3;

const canvas = document.getElementById("qr") as HTMLCanvasElement;
const stage = document.getElementById("stage") as HTMLDivElement;
const fillScreen = document.querySelector<HTMLButtonElement>("#qr-fullscreen")!;
const groupControls = document.getElementById("group-controls")!;
const groupControlsLabel = document.getElementById("group-controls-label")!;
const groupPicks = document.getElementById("group-picks")!;
const segmentControls = document.getElementById("segment-controls")!;
const lockSegment = document.querySelector<HTMLInputElement>("#lock-segment")!;
const segmentPicker = document.querySelector<HTMLSelectElement>("#segment-picker")!;
const nextSegment = document.querySelector<HTMLButtonElement>("#next-segment")!;
const copy = transferCopy();
fillScreen.textContent = copy.qrFullscreen;
document.getElementById("lock-segment-label")!.textContent = copy.lockSegment;
document.getElementById("segment-picker-label")!.textContent = copy.chooseSegment;
nextSegment.textContent = copy.nextSegment;
const specs = document.getElementById("specs")!;
const cfgFile = document.getElementById("cfg-file") as HTMLInputElement;
const filePickerLabel = document.getElementById("file-picker-label")!;
const filePickerButton = document.getElementById("file-picker-button")!;
const paneFile = document.getElementById("pane-file")!;
const streamSpecs = document.getElementById("stream-specs")!;
const spec = (id: string) => document.getElementById(id)!;

function showStreamPanels(visible: boolean): void {
  streamSpecs.hidden = !visible;
}

const cfgFps = document.getElementById("cfg-fps") as HTMLSelectElement;
const cfgBytes = document.getElementById("cfg-bytes") as HTMLSelectElement;
const cfgEcc = document.getElementById("cfg-ecc") as HTMLSelectElement;
const cfgGrid = document.getElementById("cfg-grid") as HTMLSelectElement;
const cfgSize = document.getElementById("cfg-size") as HTMLInputElement;

type Selection = { file: File; digest: Uint8Array };
let selectedFile: Selection | null = null;
let currentSegment = 0;
let carouselRound = 0;
const lockedSweeps = new Map<number, number>();
let selectionController: AbortController | undefined;
let generation = 0; // bumped on every restart; stale loops see it and die
let resizeDisplay: (() => void) | null = null;
const specsLine = statusLine(specs);
const setStatus = specsLine.setStatus;

/**
 * Errors also hide the stage — a stale QR stream pulsing away under a
 * rejection message reads as "still working".
 *
 * Callers decide whether the pick survives. A file rejected on size is gone;
 * a stream that can't start at the current bytes/frame is not, because turning
 * that setting back up is the fix.
 */
function showError(message: string): void {
  setStageFullscreen(false);
  stage.hidden = true;
  groupControls.hidden = true;
  fillScreen.hidden = true;
  showStreamPanels(false);
  specsLine.showError(message);
}

function updateSegmentControls(count: number): void {
  segmentControls.hidden = count <= 1;
  if (count <= 1) groupControls.hidden = true;
  if (segmentPicker.options.length !== count) {
    segmentPicker.replaceChildren(...Array.from({ length: count }, (_, i) => new Option(fmtInt(i + 1), String(i))));
  }
  segmentPicker.value = String(currentSegment);
  segmentPicker.disabled = !lockSegment.checked;
  nextSegment.disabled = !lockSegment.checked || currentSegment >= count - 1;
}

function selectSegment(index: number): void {
  if (segmentControls.hidden || !lockSegment.checked || index < 0 || index >= segmentPicker.options.length) return;
  void startStream(false, index, carouselRound);
}

lockSegment.onchange = () => {
  if (!segmentControls.hidden) void startStream(false, currentSegment, carouselRound);
};
segmentPicker.onchange = () => selectSegment(Number(segmentPicker.value));
nextSegment.onclick = () => selectSegment(currentSegment + 1);

/** The picker reads as state — which file is armed — and the button offers
 *  the next action: pick when idle, stop when streaming. A rejected pick
 *  keeps the idle wording: the status line already names what went wrong,
 *  and nothing is streaming. */
function updateFilePicker(): void {
  const armed = selectedFile !== null;
  paneFile.classList.toggle("has-file", armed);
  filePickerButton.textContent = armed ? msg.send.stopTransfer : msg.send.selectFile;
  filePickerLabel.textContent =
    armed && selectedFile
      ? msg.send.selectedFile(selectedFile.file.name)
      : fillRuntimeTokens(msg.send.anyFileUpTo);
}

/** Tear the stream down and disarm the picker. The input is cleared so the
 *  same file can be picked again (change would not fire otherwise) and so a
 *  mode switch does not silently resurrect the stopped stream. */
function stopTransfer(): void {
  generation++;
  selectionController?.abort();
  selectedFile = null;
  updateSegmentControls(0);
  setStageFullscreen(false);
  stage.hidden = true;
  fillScreen.hidden = true;
  showStreamPanels(false);
  cfgFile.value = "";
  updateFilePicker();
  setStatus(msg.send.statusChooseFile);
}

/** Tap the code to fill the screen with it — a bigger physical code lets the
 *  receiver sit farther back or decode denser frames.
 *
 *  Fullscreen is a page STATE (body.qr-full — see style.css), never a fixed
 *  overlay and never a separate element: Safari 26 latches its chrome tint
 *  onto fixed layers, and an overlay element that merely loses a class is
 *  still there for the heuristic to track. A flow layout that reflows on
 *  exit leaves nothing behind. Tap again (or Esc) to shrink back. */
let scrollBeforeFullscreen = 0;
function setStageFullscreen(on: boolean): void {
  if (on === document.body.classList.contains("qr-full")) return;
  if (on) scrollBeforeFullscreen = window.scrollY;
  document.body.classList.toggle("qr-full", on);
  if (!on && document.fullscreenElement === document.documentElement) {
    void document.exitFullscreen().catch(() => undefined);
  }
  resizeDisplay?.();
  // Entering: the stage IS the page now, start at its top. Leaving: put the
  // user back on the exact spot they expanded from.
  window.scrollTo(0, on ? 0 : scrollBeforeFullscreen);
}

function enterFullStage() {
  setStageFullscreen(true);
  void document.documentElement.requestFullscreen?.().catch(() => undefined);
}

fillScreen.onclick = enterFullStage;
stage.addEventListener("click", () => {
  if (document.body.classList.contains("qr-full")) setStageFullscreen(false);
  else enterFullStage();
});
document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement) setStageFullscreen(false);
  else if (!document.body.classList.contains("qr-full")) void document.exitFullscreen().catch(() => undefined);
});
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") setStageFullscreen(false);
  if (!event.repeat && document.body.classList.contains("qr-full")) {
    if (event.key === "ArrowRight") selectSegment(currentSegment + 1);
    if (event.key === "ArrowLeft") selectSegment(currentSegment - 1);
  }
});

/**
 * The one path from "user picked something" to a running stream.
 *
 * Kills any stream in flight, then packs the payload; a selection that lands
 * mid-pack (the generation guard) or fails to pack (throw → showError) leaves
 * the page idle rather than streaming something stale. Every way of choosing a
 * payload goes through here so the guard can't be subtly wrong in one copy.
 */
async function startSelection(
  status: string,
  prepare: (signal: AbortSignal) => Promise<Selection>,
): Promise<void> {
  selectionController?.abort();
  const controller = new AbortController();
  selectionController = controller;
  const selectionGeneration = ++generation;
  selectedFile = null;
  updateSegmentControls(0);
  lockedSweeps.clear();
  setStageFullscreen(false);
  stage.hidden = true;
  fillScreen.hidden = true;
  showStreamPanels(false);
  setStatus(status);
  try {
    const selection = await prepare(controller.signal);
    if (selectionGeneration !== generation) return;
    selectedFile = selection;
    updateFilePicker();
    await startStream(true);
  } catch (error) {
    if (selectionGeneration === generation) showError(localizeError(error));
  } finally {
    if (selectionController === controller) selectionController = undefined;
  }
}

async function selectFile(): Promise<void> {
  const file = cfgFile.files?.[0];
  if (!file) return;
  await startSelection(msg.send.preparingFile(file.name), async (signal) => {
    // Checked here, off File.size, rather than after reading the bytes: a file
    // well past the limit should be refused instantly instead of after the
    // browser has spent time and memory materialising it. Name the actual size —
    // "too large" without a number leaves you guessing by how much.
    if (file.size === 0) {
      throw new Error(msg.send.fileEmpty(file.name));
    }
    if (file.size > MAX_TRANSFER_FILE_BYTES) {
      throw new Error(msg.send.fileOverLimit(file.name, formatBytesL(file.size), MAX_TRANSFER_FILE_LABEL));
    }
    return { file, digest: hexToBytes(await hashBlob(file, signal)) };
  });
  updateFilePicker();
}

async function main() {
  document.title = copy.sendTitle;
  document.getElementById("tool-title")!.textContent = copy.sendFile;
  document.querySelector(".brand > :last-child")!.textContent = copy.appName;
  document.querySelector('.mode-nav a[href="../send/"]')?.setAttribute("aria-current", "page");
  cfgFile.addEventListener("change", () => void selectFile());
  paneFile.addEventListener("click", (event) => {
    if (!paneFile.classList.contains("has-file")) return;
    event.preventDefault();
    const target = event.target instanceof Element ? event.target : null;
    if (target && (target.closest(".file-picker-button") || target === cfgFile)) stopTransfer();
  });
  updateFilePicker();
  window.addEventListener("resize", () => resizeDisplay?.());
  for (const el of [cfgFps, cfgBytes, cfgEcc, cfgGrid, cfgSize]) {
    el.addEventListener("change", () => {
      if (selectedFile) void startStream(false, currentSegment, carouselRound);
    });
  }
  await requestScreenWakeLock();
}

/** Only on a fresh pick — a settings change restarts the stream too, and
 *  yanking the page down every time you nudge tx fps is worse than useless. */
function scrollStageIntoView() {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  requestAnimationFrame(() => {
    stage.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
  });
}

async function startStream(revealStage = false, segmentIndex = 0, round = 0) {
  const gen = ++generation;
  resizeDisplay = null;
  // Stale until this stream's first frame locks its version and refills them.
  showStreamPanels(false);
  if (!selectedFile) {
    setStatus(msg.send.statusChooseFile);
    return;
  }
  const { file, digest } = selectedFile;
  const { name, size: fileSize } = file;
  const count = segmentCount(fileSize);
  currentSegment = segmentIndex;
  carouselRound = round;
  updateSegmentControls(count);
  const segment: Segment = { digest, fileSize, index: segmentIndex };
  const offset = segmentIndex * SEGMENT_BYTES;
  let packed: PackedOpticalFile;
  try {
    const bytes = new Uint8Array(await file.slice(offset, offset + SEGMENT_BYTES).arrayBuffer());
    if (gen !== generation) return;
    packed = await packFile(name, file.type, bytes);
  } catch (error) {
    if (gen === generation) showError(localizeError(error));
    return;
  }
  const { container: payload, compression, transmittedSize } = packed;
  if (gen !== generation) return; // superseded while fetching
  const txFps = Number(cfgFps.value);
  const frameBytes = Number(cfgBytes.value);
  const ecc = cfgEcc.value as EccLevel;
  // Grid layouts: 2, 4 or 6 independent fountain frames on screen at once,
  // tiled as same-version QRs. Same header, same capacity math — each code is
  // an ordinary frame, so the receiver's fountain needs no notion of "layout".
  // Cells flip on staggered phases rather than all at once — see tick().
  const gridCodes = Number(cfgGrid.value) || 1;
  const baseGrid = gridDims(gridCodes);
  let gridCols = baseGrid.cols;
  let gridRows = baseGrid.rows;
  const displayPx = Number(cfgSize.value);

  const sessionId = 1 + ((((digest[0]! << 8) | digest[1]!) + segmentIndex) % 0xffff);
  const blockLen = frameBytes - SEGMENT_HEADER_LEN;
  const encoder = new LTEncoder(payload, blockLen, sessionId);
  const header: FrameHeader = {
    sessionId,
    seq: 0,
    k: encoder.k,
    blockLen,
    totalLen: payload.length,
    payloadFnv: fnv1a(payload),
    flags: 0,
    segment,
  };

  let version: number | undefined; // locked after the first frame
  let modules = 0;
  let scale = 1;
  const staging = document.createElement("canvas");
  const queue: ImageData[] = [];
  // Last painted code per grid position: resizing a canvas clears it (even to
  // the same dimensions), so a mid-stream resize repaints from here instead of
  // leaving blank cells until the stagger rotation reaches them again.
  const cells: (ImageData | null)[] = new Array<ImageData | null>(gridCodes).fill(null);
  const locked = count === 1 || lockSegment.checked;
  const range = locked ? undefined : segmentFrameRange(encoder.k, txFps, gridCodes, round);
  const fullSweep = locked ? lockedSegmentSweepLength(encoder.k, gridCodes) : 0;
  let sweepLength = fullSweep;
  let focus: ReturnType<typeof groupPlayback> | undefined;
  let nextSeq = locked ? (lockedSweeps.get(segmentIndex) ?? 0) * sweepLength : range?.first ?? 0;
  let presented = nextSeq;
  groupControls.hidden = !locked || encoder.k === 1;
  stage.hidden = false;
  fillScreen.hidden = false;

  const sizeCanvas = () => {
    const dpr = window.devicePixelRatio || 1;
    const cell = modules + 2 * MARGIN;
    const inFullStage = document.body.classList.contains("qr-full");
    const fullHeight = Math.max(1, innerHeight - groupControls.offsetHeight);
    const rotated = inFullStage && Math.min(innerWidth / baseGrid.rows, fullHeight / baseGrid.cols)
      > Math.min(innerWidth / baseGrid.cols, fullHeight / baseGrid.rows);
    gridCols = rotated ? baseGrid.rows : baseGrid.cols;
    gridRows = rotated ? baseGrid.cols : baseGrid.rows;
    const totalW = cell * gridCols;
    const totalH = cell * gridRows;
    let budgetW: number;
    let budgetH: number;
    if (inFullStage) {
      // Tap-to-fullscreen: the whole viewport. The display-size slider and
      // page chrome are deliberately ignored — the point of the mode is "as
      // big as this device goes" — and a non-square grid gets both edges,
      // so a 1×2 stack can run the full height of a portrait phone screen.
      budgetW = window.innerWidth;
      budgetH = fullHeight;
    } else {
      const containerWidth =
        stage.parentElement?.getBoundingClientRect().width ?? window.innerWidth;
      const stageStyle = getComputedStyle(stage);
      const horizontalChrome =
        Number.parseFloat(stageStyle.paddingLeft) +
        Number.parseFloat(stageStyle.paddingRight) +
        Number.parseFloat(stageStyle.borderLeftWidth) +
        Number.parseFloat(stageStyle.borderRightWidth);
      budgetW = budgetH = fitQrDisplaySize(
        window.innerWidth,
        window.innerHeight,
        containerWidth,
        displayPx,
        horizontalChrome,
      );
    }
    scale = Math.max(1, Math.floor(Math.min((budgetW * dpr) / totalW, (budgetH * dpr) / totalH)));
    staging.width = totalW;
    staging.height = totalH;
    canvas.width = totalW * scale;
    canvas.height = totalH * scale;
    // Fill the whole budget: the canvas raster stays at an integer module
    // scale and CSS stretches the remainder SMOOTHLY — never `pixelated`.
    // Nearest-neighbor makes adjacent modules differ by a whole device pixel,
    // and at grid densities (scale 2, ~2 camera px/module) that jitter is the
    // difference between 4/4 codes decoding and 0/4, measured with zxing on
    // simulated captures. Uniform slight blur beats jagged module widths.
    // Stretched by one factor on both axes so the modules stay square.
    const cssNativeW = (totalW * scale) / dpr;
    const cssNativeH = (totalH * scale) / dpr;
    const stretch = Math.max(1, Math.min(budgetW / cssNativeW, budgetH / cssNativeH));
    canvas.style.width = `${cssNativeW * stretch}px`;
    canvas.style.height = `${cssNativeH * stretch}px`;
    canvas.style.imageRendering = "auto";
    // Both canvases were just cleared by the dimension writes — repaint every
    // cell the stream has shown so far, so a resize never blanks the grid.
    const stagingCtx = staging.getContext("2d")!;
    cells.forEach((img, i) => {
      if (img) stagingCtx.putImageData(img, (i % gridCols) * cell, Math.floor(i / gridCols) * cell);
    });
    const ctx = canvas.getContext("2d")!;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(staging, 0, 0, canvas.width, canvas.height);
  };

  const makeCode = (): FrameQr => {
    const position = nextSeq++;
    const seq = focus ? focus.sequence(position)
      : locked ? lockedSegmentSequence(encoder.k, gridCodes, position)
      : segmentSequence(encoder.k, position);
    const bytes = packFrame({ ...header, seq }, encoder.encode(seq));
    // Keep the mask and version stable across the live stream.
    return createFrameQr(bytes, ecc, version);
  };

  const makeCell = (): ImageData => {
    const qr = makeCode();
    if (version === undefined) {
      version = qr.version;
      modules = qr.modules.size;
      sizeCanvas();
      resizeDisplay = sizeCanvas;
      // Scroll only now: before sizeCanvas() the canvas is still 16×16, so the
      // scroll target would be the wrong height.
      if (revealStage) scrollStageIntoView();
      // The stream's parameters live at the bottom of Transfer settings, next
      // to the knobs that produced them; the status line stays for prose.
      spec("spec-fps").textContent = msg.send.fpsValue(String(txFps), gridCodes);
      spec("spec-frame").textContent = msg.send.frameBytesValue(String(frameBytes), gridCodes);
      spec("spec-qr").textContent =
        `V${version}${gridCodes > 1 ? ` ×${gridCodes}` : ""} · ECC ${ecc}`;
      const part = copy.sending(fmtInt(segmentIndex + 1), fmtInt(count));
      spec("spec-payload").textContent = `${name} · ${formatBytesL(fileSize)} · ${part}`;
      spec("spec-compression").textContent =
        compression === "gzip" ? msg.send.gzipTo(formatBytesL(transmittedSize)) : msg.send.compressionNone;
      spec("spec-k").textContent = `K = ${encoder.k}`;
      showStreamPanels(true);
      // The status line is built by hand: setStatus is textContent-only, and
      // the next setStatus wiping these children out is exactly right.
      //
      // The file name gets its own element so it can be styled apart from the
      // sentence around it, but WHERE it sits is the locale's business —
      // Japanese, Korean and Hindi all put it first. So render the message
      // with a sentinel in the name's place and split on that, rather than
      // assuming the name is preceded by a prefix. NUL cannot occur in a
      // translation, so the split is unambiguous.
      const NAME_SLOT = "\u0000";
      const [before = "", after = ""] = msg.send.streaming(NAME_SLOT).split(NAME_SLOT);
      setStatus(before);
      const streamName = document.createElement("span");
      streamName.className = "stream-file";
      streamName.textContent = name;
      specs.append(streamName, after);
      specs.append(` · ${part}`);
      // npm run diagnostics: announce this stream's settings so the server
      // log can pair them with the receiver's end-of-run report — the
      // receiver only ever learns k and blockLen from the wire, never the
      // knobs that produced them. Correlate the two by sessionId. The DEV
      // guard is load-bearing: import.meta.env.DEV is statically false in
      // every build, so no static site or standalone file ships this.
      if (import.meta.env.DEV && import.meta.env.VITE_DIAGNOSTICS === "1") {
        void fetch("/__diagnostics", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            role: "sender",
            when: new Date().toISOString(),
            sessionId,
            payload: {
              name,
              fileBytes: fileSize,
              containerBytes: payload.length,
              transmittedBytes: transmittedSize,
              compression,
            },
            settings: {
              txFps,
              frameBytes,
              ecc,
              gridCodes,
              layout: `${gridCols}×${gridRows}`,
              displayPx,
            },
            qr: { version, modules },
            fountain: { k: encoder.k, blockLen },
            ua: navigator.userAgent,
          }),
        }).catch(() => undefined);
      }
    }
    const raster = rasterizeQr(qr.modules.size, qr.modules.data, MARGIN);
    return new ImageData(new Uint8ClampedArray(raster.pixels.buffer), raster.size, raster.size);
  };

  /**
   * Refill the lookahead, generating at most `max` frames per call.
   *
   * Called once up front to fill the queue, then once per tick() — the only
   * thing that drains it. Self-scheduling on `setTimeout(pump, 0)` instead cost
   * ~250 wake-ups a second doing nothing once the queue was full. Capping at
   * one frame per tick keeps the amortisation that gave us: a rAF callback
   * never pays for more than the single frame it just consumed.
   */
  let generatorFailed = false;
  const lookahead = LOOKAHEAD * gridCodes;
  const pump = (max = lookahead) => {
    if (generatorFailed || gen !== generation) return;
    try {
      for (let n = 0; n < max && queue.length < lookahead; n++) {
        if (range && nextSeq >= range.end) break;
        queue.push(makeCell());
      }
    } catch (err) {
      // e.g. frame bytes over capacity for the chosen ECC level
      generatorFailed = true;
      showError(err instanceof Error ? err.message : String(err));
    }
  };
  // Staggered flips: every cell refreshes at txFps, but cell j flips at phase
  // j/N of the frame interval instead of all N flipping together. A camera
  // exposure that straddles a flip therefore catches at most ONE code mid-
  // transition — the other N−1 sit stable under it. With simultaneous flips
  // that same exposure lost all N at once. Each flip repaints only its own
  // cell rectangle; cells align to cell×scale boundaries, so the partial blit
  // is pixel-exact. (Sub-ticks land on rAF frames, so at high fps × codes
  // several cells can still flip in one refresh — the stagger degrades toward
  // the old behavior, never below it. A grid of one IS the old behavior.)
  const interval = 1000 / txFps;
  const subInterval = interval / gridCodes;
  let cellCursor = 0;
  let nextAt = performance.now();
  let lastTickAt = performance.now();
  if (!groupControls.hidden) {
    const ranges = segmentGroupRanges(encoder.k);
    const selected = new Set<number>();
    const choose = (group: number) => {
      if (gen !== generation) return;
      if (group === -1) selected.clear();
      else if (selected.has(group)) selected.delete(group);
      else selected.add(group);
      const chosen = ranges.filter((_, index) => selected.has(index));
      focus = chosen.length ? groupPlayback(encoder.k, gridCodes, chosen) : undefined;
      sweepLength = focus?.length ?? fullSweep;
      presented = nextSeq = (lockedSweeps.get(segmentIndex) ?? 0) * sweepLength;
      cellCursor = 0;
      nextAt = performance.now();
      queue.length = 0;
      all.setAttribute("aria-pressed", String(!chosen.length));
      buttons.forEach((button, index) => button.setAttribute("aria-pressed", String(selected.has(index))));
      pump();
    };
    const button = (label: string, group: number) => {
      const pick = document.createElement("button");
      pick.type = "button";
      pick.textContent = label;
      pick.setAttribute("aria-pressed", String(group === -1));
      if (group >= 0) pick.setAttribute("aria-label", copy.groupName(label));
      pick.onclick = () => choose(group);
      return pick;
    };
    const all = button(copy.allGroups, -1);
    const buttons = ranges.map((_, index) => button(fmtInt(index + 1), index));
    groupControlsLabel.textContent = `${copy.chooseSegment} ${fmtInt(segmentIndex + 1)} · ${copy.groupPicker}`;
    groupPicks.replaceChildren(all, ...buttons);
  }
  pump();
  const tick = (now: number) => {
    // generatorFailed means no frame will ever be produced again, so stop the
    // rAF loop rather than spinning on an empty queue until a settings change.
    if (gen !== generation || generatorFailed) return;
    requestAnimationFrame(tick);
    // Stall watchdog. Browsers throttle rAF hard in occluded or unfocused
    // windows (Firefox especially) — the stream freezes on whatever frame was
    // up, usually mid-flip and unreadable, and the receiver burns seconds in
    // full-scan reacquisition that LOOKS like a receiver failure. Diagnosed
    // from a field run: 6 s of decodeFps 0 at captureFps 60, then instant
    // recovery when the sender window came back. Nothing can un-throttle the
    // window; what we can do is tell the user exactly what happened.
    const sinceLastTick = now - lastTickAt;
    lastTickAt = now;
    if (sinceLastTick > 1000) {
      setStatus(msg.send.stallWarning(fmtNumber(sinceLastTick / 1000, 1, 1)));
      if (import.meta.env.DEV && import.meta.env.VITE_DIAGNOSTICS === "1") {
        void fetch("/__diagnostics", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            role: "sender",
            event: "stall",
            when: new Date().toISOString(),
            sessionId,
            stallSeconds: Number((sinceLastTick / 1000).toFixed(1)),
          }),
        }).catch(() => undefined);
      }
    }
    if (now < nextAt) return;
    // A long stall (hidden tab, GC pause) leaves a backlog no camera ever saw
    // — restart the cadence instead of bursting it out.
    if (now - nextAt > interval) nextAt = now;
    // Flip EVERY cell that has come due, not one per callback: txFps × codes
    // can exceed the display's refresh rate, so a single vsync may owe
    // several flips. Cells that land on the same vsync paint together — that
    // is the display's floor, not a scheduling choice — but deferring them
    // (one flip per rAF) silently capped per-code fps at refresh ÷ codes and
    // slowed every multi-code grid down. Bounded: the reset above keeps the
    // debt under one frame interval, so this bursts at most gridCodes flips.
    while (now >= nextAt) {
      const img = queue.shift();
      pump(1);
      if (!img) {
        if (range && nextSeq >= range.end) {
          const next = (segmentIndex + 1) % count;
          void startStream(false, next, round + Number(next === 0));
          return;
        }
        nextAt = now + subInterval;
        break;
      }
      const cell = modules + 2 * MARGIN;
      const cx = (cellCursor % gridCols) * cell;
      const cy = Math.floor(cellCursor / gridCols) * cell;
      cells[cellCursor] = img;
      staging.getContext("2d")!.putImageData(img, cx, cy);
      const ctx = canvas.getContext("2d")!;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(staging, cx, cy, cell, cell, cx * scale, cy * scale, cell * scale, cell * scale);
      if (locked && presented++ % sweepLength === 0) {
        lockedSweeps.set(segmentIndex, Math.ceil(presented / sweepLength));
      }
      cellCursor = (cellCursor + 1) % gridCodes;
      nextAt += subInterval;
    }
  };
  requestAnimationFrame(tick);
}

void main();
