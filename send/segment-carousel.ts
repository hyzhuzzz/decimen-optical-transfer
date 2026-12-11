import { cycleLength } from "../shared/fountain";

const FAST_FIRST_PASS_BYTES = 300 * 1024 ** 2;

export function segmentSequence(blocks: number, position: number): number {
  const cycle = cycleLength(blocks);
  const offset = position % cycle;
  if (offset >= blocks) return position;
  // Shift each systematic sweep so periodic capture drops different blocks.
  const sweep = Math.floor(position / cycle);
  return position - offset + (offset + sweep) % blocks;
}

export function segmentFrameRange(
  fileSize: number,
  blocks: number,
  fps: number,
  gridCodes: number,
  round: number,
): { first: number; end: number } {
  const cycle = cycleLength(blocks);
  // Highly compressed slices still need time for the scanner to acquire them.
  const acquisitionCycles = Math.ceil(fps * gridCodes / cycle);
  const retryFrames = Math.max(2, acquisitionCycles) * cycle;
  // Reserve a full retry range even for the shorter first pass. Later passes
  // then always use new sequence numbers and generate fresh repair frames.
  const first = (round % Math.floor(0x100000000 / retryFrames)) * retryFrames;
  const frames = round === 0 && fileSize <= FAST_FIRST_PASS_BYTES
    ? Math.max(1, acquisitionCycles) * cycle
    : retryFrames;
  return { first, end: first + frames };
}
