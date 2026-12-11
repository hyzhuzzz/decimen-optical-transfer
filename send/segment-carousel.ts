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

export function lockedSegmentSweepLength(blocks: number, codes: number): number {
  return Math.ceil(cycleLength(blocks) / codes) * codes;
}

export function lockedSegmentSequence(blocks: number, codes: number, position: number): number {
  const cycle = cycleLength(blocks);
  const length = lockedSegmentSweepLength(blocks, codes);
  const sweep = Math.floor(position / length) % Math.floor(0x100000000 / cycle);
  const offset = position % length;
  // Spread adjacent screen cells across contiguous ranges of source blocks.
  // A full sweep ends on a grid boundary, so each range visits every cell.
  const lane = (offset % codes + sweep) % codes;
  const row = Math.floor(offset / codes);
  const perLane = Math.floor(blocks / codes);
  const extra = blocks % codes;
  const laneSize = perLane + Number(lane < extra);
  const first = sweep * cycle;
  if (row < laneSize) {
    const laneStart = lane * perLane + Math.min(lane, extra);
    return first + laneStart + (row + Math.floor(sweep / codes)) % laneSize;
  }
  // Spare cells in the last source row carry repair frames. Padding at the
  // end of the sweep can reuse a repair frame when a segment is very short.
  const repair = row === perLane && extra ? lane - extra : offset - blocks;
  return first + blocks + repair % blocks;
}

export function groupPlayback(blocks: number, codes: number, ranges: readonly { start: number; end: number }[]) {
  const cycle = cycleLength(blocks);
  const largest = Math.max(...ranges.map(({ start, end }) => end - start));
  const length = Math.ceil(largest * ranges.length / codes) * codes;
  return {
    length,
    sequence(position: number): number {
      const sweep = Math.floor(position / length) % Math.floor(0x100000000 / cycle);
      // Interleave chosen groups and shift the start on each sweep. All six
      // cells can send different blocks even when just one group is selected.
      const slot = (position % length + sweep) % length;
      const { start, end } = ranges[slot % ranges.length]!;
      const index = start + Math.floor(slot / ranges.length) % (end - start);
      return sweep * cycle + index;
    },
  };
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
