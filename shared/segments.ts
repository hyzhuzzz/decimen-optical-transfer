import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

export const SEGMENT_BYTES = 8 * 1024 * 1024;
const MAX_SEGMENT_COUNT = 0x100; // The v4 segment index is one unsigned byte.
export const MAX_TRANSFER_FILE_BYTES = MAX_SEGMENT_COUNT * SEGMENT_BYTES;
export const MAX_TRANSFER_FILE_LABEL = `${MAX_TRANSFER_FILE_BYTES / 1024 ** 3} GiB`;

export interface Segment {
  digest: Uint8Array;
  fileSize: number;
  index: number;
}

export function segmentCount(size: number): number {
  if (!Number.isInteger(size) || size < 1 || size > MAX_TRANSFER_FILE_BYTES) {
    throw new RangeError("Invalid segmented file size");
  }
  return Math.ceil(size / SEGMENT_BYTES);
}

export function segmentLength(size: number, index: number): number {
  if (!Number.isInteger(index) || index < 0 || index >= segmentCount(size)) {
    throw new RangeError("Invalid segment index");
  }
  return Math.min(SEGMENT_BYTES, size - index * SEGMENT_BYTES);
}

export function segmentGroupRanges(blocks: number): { start: number; end: number }[] {
  const groups = Math.min(12, blocks);
  return Array.from({ length: groups }, (_, i) => ({
    start: Math.floor(i * blocks / groups),
    end: Math.floor((i + 1) * blocks / groups),
  }));
}

export function segmentGroupProgress(blocks: number, indices: Iterable<number>): number[] {
  const ranges = segmentGroupRanges(blocks);
  const counts = new Uint16Array(ranges.length);
  for (const index of indices) {
    if (index >= blocks) continue;
    const group = Math.ceil((index + 1) * ranges.length / blocks) - 1;
    counts[group] = counts[group]! + 1;
  }
  return ranges.map(({ start, end }, i) => counts[i]! / (end - start));
}

export async function hashBlob(blob: Blob, signal?: AbortSignal): Promise<string> {
  const hash = sha256.create();
  for (let offset = 0; offset < blob.size; offset += SEGMENT_BYTES) {
    signal?.throwIfAborted();
    const bytes = await blob.slice(offset, offset + SEGMENT_BYTES).arrayBuffer();
    hash.update(new Uint8Array(bytes));
  }
  signal?.throwIfAborted();
  return bytesToHex(hash.digest());
}

export async function assembleSegments(
  fileSize: number,
  digest: string,
  parts: ReadonlyMap<number, Blob>,
  type = "application/octet-stream",
): Promise<Blob> {
  const ordered: Blob[] = [];
  for (let index = 0; index < segmentCount(fileSize); index++) {
    const part = parts.get(index);
    if (part?.size !== segmentLength(fileSize, index)) {
      throw new Error("A file segment is missing or has the wrong length");
    }
    ordered.push(part);
  }
  const file = new Blob(ordered, { type });
  if (await hashBlob(file) !== digest) throw new Error("SHA-256 verification failed");
  return file;
}
