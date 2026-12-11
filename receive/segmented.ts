import { bytesToHex } from "@noble/hashes/utils.js";
import { LTDecoder } from "../shared/fountain";
import { fnv1a, streamIdentity, unpackFile, verifyFile, type FrameHeader } from "../shared/protocol";
import { assembleSegments, segmentCount, segmentGroupProgress, segmentLength, type Segment } from "../shared/segments";
import { SegmentStore, type SavedSegment } from "./segment-store";

interface Transfer {
  digest: string;
  size: number;
  count: number;
  saved: Set<number>;
  saving: Set<number>;
  decoders: Map<number, ActiveSegment>;
  checkpoints: Map<number, Checkpoint>;
  usefulFrames: number;
  usefulBytes: number;
  activeIndex: number;
  activeBlocks: number;
  ready: boolean;
  finishing: boolean;
}

interface ActiveSegment {
  key: string;
  decoder: LTDecoder;
  queued?: { header: FrameHeader; block: Uint8Array }[];
}

interface Checkpoint {
  key: string;
  blocks: number;
  totalBlocks: number;
  groups: number[];
  write?: Promise<void>;
}

export interface SegmentProgress {
  saved: number;
  total: number;
  recoveredBytes: number;
  fileSize: number;
  usefulFrames: number;
  usefulBytes: number;
  activeIndex: number;
  activeFraction: number;
  activeSaved: boolean;
  groups: number[];
  missing: number[];
}

interface ReceiveEvents {
  progress(saved: number, total: number, restored: boolean): void;
  complete(file: Blob, name: string): void;
  error(error: unknown): void;
}

export class SegmentedReceiver {
  private transfer?: Transfer;

  constructor(private readonly store: SegmentStore, private readonly events: ReceiveEvents) {}

  accept(header: FrameHeader, block: Uint8Array): void {
    const segment = header.segment;
    if (!segment) return;
    const digest = bytesToHex(segment.digest);
    if (this.transfer?.digest !== digest || this.transfer.size !== segment.fileSize) {
      const transfer: Transfer = {
        digest, size: segment.fileSize, count: segmentCount(segment.fileSize),
        saved: new Set(), saving: new Set(), decoders: new Map(),
        checkpoints: new Map(), usefulFrames: 0, usefulBytes: 0, activeIndex: segment.index, activeBlocks: header.k,
        ready: false, finishing: false,
      };
      this.transfer = transfer;
      void this.restore(transfer);
      return;
    }
    const transfer = this.transfer;
    const { index } = segment;
    transfer.activeIndex = index;
    transfer.activeBlocks = header.k;
    if (!transfer.ready || transfer.finishing || transfer.saved.has(index) || transfer.saving.has(index)) return;

    const key = streamIdentity(header);
    let entry = transfer.decoders.get(index);
    if (entry?.key !== key) {
      entry = { key, decoder: new LTDecoder(header.k, header.blockLen, header.sessionId, header.totalLen) };
      const checkpoint = transfer.checkpoints.get(index);
      if (checkpoint?.key === key) {
        entry.queued = [];
        void this.loadCheckpoint(transfer, index, entry, checkpoint);
      } else if (checkpoint) {
        transfer.checkpoints.delete(index);
      }
    }
    transfer.decoders.delete(index);
    transfer.decoders.set(index, entry);
    if (transfer.decoders.size > 2) {
      const [oldIndex, oldEntry] = transfer.decoders.entries().next().value!;
      transfer.decoders.delete(oldIndex);
      this.checkpoint(transfer, oldIndex, oldEntry);
    }
    if (entry.queued) {
      // Frames arriving during IndexedDB readback must not be lost, and this
      // queue remains bounded even if storage stalls.
      if (entry.queued.length < 128) entry.queued.push({ header, block: block.slice() });
      return;
    }
    this.add(transfer, index, entry, header, block);
  }

  snapshot(): SegmentProgress | undefined {
    const transfer = this.transfer;
    if (!transfer?.ready) return;
    let recoveredBytes = 0;
    let activeFraction = 0;
    const missing: number[] = [];
    for (let index = 0; index < transfer.count; index++) {
      const saved = transfer.saved.has(index);
      const entry = transfer.decoders.get(index);
      const cached = transfer.checkpoints.get(index);
      let fraction = 0;
      if (saved || transfer.saving.has(index)) fraction = 1;
      else if (entry && !entry.queued) fraction = entry.decoder.solvedCount / entry.decoder.k;
      else if (cached) fraction = cached.blocks / cached.totalBlocks;
      if (!saved) missing.push(index);
      if (index === transfer.activeIndex) activeFraction = fraction;
      recoveredBytes += segmentLength(transfer.size, index) * fraction;
    }
    const active = transfer.decoders.get(transfer.activeIndex);
    const cached = transfer.checkpoints.get(transfer.activeIndex);
    const groups = activeFraction === 1 ? segmentGroupProgress(transfer.activeBlocks, []).fill(1)
      : active && !active.queued ? segmentGroupProgress(active.decoder.k, active.decoder.solvedBlockIndices())
      : cached?.groups ?? segmentGroupProgress(transfer.activeBlocks, []);
    return {
      saved: transfer.saved.size, total: transfer.count, recoveredBytes, fileSize: transfer.size,
      usefulFrames: transfer.usefulFrames, usefulBytes: transfer.usefulBytes,
      activeIndex: transfer.activeIndex, activeFraction, activeSaved: transfer.saved.has(transfer.activeIndex), groups, missing,
    };
  }

  private add(transfer: Transfer, index: number, entry: ActiveSegment, header: FrameHeader, block: Uint8Array) {
    if (transfer.saving.has(index)) return;
    const useful = entry.decoder.framesNew - entry.decoder.framesRedundant;
    entry.decoder.addFrame(header.seq, block);
    if (entry.decoder.framesNew - entry.decoder.framesRedundant > useful) {
      transfer.usefulFrames++;
      transfer.usefulBytes += header.blockLen;
    }
    if (entry.decoder.isComplete) {
      transfer.decoders.delete(index);
      transfer.saving.add(index);
      void this.save(transfer, header.segment!, entry.decoder.assemble()!, header.payloadFnv);
    }
  }

  private checkpoint(transfer: Transfer, index: number, entry: ActiveSegment) {
    if (entry.queued || entry.decoder.solvedCount === 0) return;
    const indices: number[] = [];
    const parts: BlobPart[] = [];
    for (const [position, data] of entry.decoder.solvedBlocks()) {
      indices.push(position);
      parts.push(data as BlobPart);
    }
    const { key, decoder } = entry;
    const cached: Checkpoint = { key, blocks: indices.length, totalBlocks: decoder.k, groups: segmentGroupProgress(decoder.k, indices) };
    transfer.checkpoints.set(index, cached);
    cached.write = this.store.putPartial({
      digest: transfer.digest, index, key, indices: Uint16Array.from(indices),
      totalBlocks: decoder.k, data: new Blob(parts),
    }).catch((error) => this.fail(transfer, error));
  }

  private async loadCheckpoint(transfer: Transfer, index: number, entry: ActiveSegment, cached: Checkpoint) {
    try {
      await cached.write;
      const record = await this.store.readPartial(transfer.digest, index);
      if (record?.key === entry.key && record.totalBlocks === entry.decoder.k &&
          record.data.size === record.indices.length * entry.decoder.blockLen) {
        const bytes = new Uint8Array(await record.data.arrayBuffer());
        if (transfer.decoders.get(index) !== entry || transfer !== this.transfer) return;
        const size = entry.decoder.blockLen;
        for (const [offset, position] of record.indices.entries()) {
          if (position < entry.decoder.k) entry.decoder.addFrame(position, bytes.subarray(offset * size, (offset + 1) * size));
        }
      }
      if (transfer.decoders.get(index) !== entry || transfer !== this.transfer) return;
      const frames = entry.queued!;
      entry.queued = undefined;
      for (const { header, block } of frames) this.add(transfer, index, entry, header, block);
    } catch (error) {
      this.fail(transfer, error);
    }
  }

  private async restore(transfer: Transfer): Promise<void> {
    try {
      const [saved, partials] = await Promise.all([
        this.store.read(transfer.digest), this.store.readPartials(transfer.digest),
      ]);
      for (const record of saved) {
        if (record.fileSize === transfer.size && record.index >= 0 && record.index < transfer.count &&
            record.data.size === segmentLength(transfer.size, record.index)) {
          transfer.saved.add(record.index);
        }
      }
      for (const partial of partials) {
        if (partial.index >= 0 && partial.index < transfer.count && !transfer.saved.has(partial.index) &&
            partial.totalBlocks > partial.indices.length && partial.indices.length > 0) {
          transfer.checkpoints.set(partial.index, {
            key: partial.key, blocks: partial.indices.length, totalBlocks: partial.totalBlocks,
            groups: segmentGroupProgress(partial.totalBlocks, partial.indices),
          });
        }
      }
      if (transfer !== this.transfer) return;
      transfer.ready = true;
      await this.report(transfer, true);
    } catch (error) {
      this.fail(transfer, error);
    }
  }

  private async save(transfer: Transfer, segment: Segment, payload: Uint8Array, checksum: number): Promise<void> {
    try {
      transfer.checkpoints.delete(segment.index);
      if (fnv1a(payload) !== checksum) {
        await this.store.discardPartial(transfer.digest, segment.index);
        return;
      }
      const size = segmentLength(segment.fileSize, segment.index);
      const file = await unpackFile(payload, size);
      if (file.bytes.length !== size || !await verifyFile(file)) {
        await this.store.discardPartial(transfer.digest, segment.index);
        return;
      }
      const saved: SavedSegment = {
        digest: transfer.digest, fileSize: transfer.size, index: segment.index,
        name: file.name, type: file.type, data: new Blob([file.bytes as BlobPart]),
      };
      await this.store.put(saved);
      transfer.saved.add(segment.index);
      if (transfer === this.transfer) await this.report(transfer, false);
    } catch (error) {
      this.fail(transfer, error);
    } finally {
      transfer.saving.delete(segment.index);
    }
  }

  private async report(transfer: Transfer, restored: boolean): Promise<void> {
    this.events.progress(transfer.saved.size, transfer.count, restored);
    if (transfer.saved.size !== transfer.count || transfer.finishing) return;
    transfer.finishing = true;
    let name: string;
    let file: Blob;
    try {
      const records = await this.store.read(transfer.digest);
      const first = records.find((record) => record.index === 0);
      if (!first) throw new Error("The first file segment is missing");
      name = first.name;
      const parts = new Map(records.map(({ index, data }) => [index, data]));
      file = await assembleSegments(transfer.size, transfer.digest, parts, first.type);
    } catch (error) {
      await this.store.discard(transfer.digest);
      throw error;
    }
    if (transfer === this.transfer) this.events.complete(file, name);
  }

  private fail(transfer: Transfer, error: unknown): void {
    if (transfer !== this.transfer) return;
    transfer.finishing = true;
    this.events.error(error);
  }
}
