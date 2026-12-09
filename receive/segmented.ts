import { bytesToHex } from "@noble/hashes/utils.js";
import { LTDecoder } from "../shared/fountain";
import { fnv1a, streamIdentity, unpackFile, verifyFile, type FrameHeader } from "../shared/protocol";
import { assembleSegments, segmentCount, segmentLength, type Segment } from "../shared/segments";
import { SegmentStore, type SavedSegment } from "./segment-store";

interface Transfer {
  digest: string;
  size: number;
  count: number;
  saved: Set<number>;
  saving: Set<number>;
  decoders: Map<number, { key: string; decoder: LTDecoder }>;
  ready: boolean;
  finishing: boolean;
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
        ready: false, finishing: false,
      };
      this.transfer = transfer;
      void this.restore(transfer);
      return;
    }
    const transfer = this.transfer;
    const { index } = segment;
    if (!transfer.ready || transfer.finishing || transfer.saved.has(index) || transfer.saving.has(index)) return;

    const key = streamIdentity(header);
    let entry = transfer.decoders.get(index);
    if (entry?.key !== key) {
      entry = { key, decoder: new LTDecoder(header.k, header.blockLen, header.sessionId, header.totalLen) };
    }
    transfer.decoders.delete(index);
    transfer.decoders.set(index, entry);
    // Keep the current and previous segment for staggered grids and late
    // workers, while bounding RAM independently of the original file size.
    if (transfer.decoders.size > 2) {
      transfer.decoders.delete(transfer.decoders.keys().next().value!);
    }
    entry.decoder.addFrame(header.seq, block);
    if (entry.decoder.isComplete) {
      transfer.decoders.delete(index);
      transfer.saving.add(index);
      void this.save(transfer, segment, entry.decoder.assemble()!, header.payloadFnv);
    }
  }

  private async restore(transfer: Transfer): Promise<void> {
    try {
      for (const record of await this.store.read(transfer.digest)) {
        if (record.fileSize === transfer.size && record.index >= 0 && record.index < transfer.count &&
            record.data.size === segmentLength(transfer.size, record.index)) {
          transfer.saved.add(record.index);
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
      if (fnv1a(payload) !== checksum) return;
      const size = segmentLength(segment.fileSize, segment.index);
      const file = await unpackFile(payload, size);
      if (file.bytes.length !== size || !await verifyFile(file)) return;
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
