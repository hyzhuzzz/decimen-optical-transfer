import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { IDBFactory } from "fake-indexeddb";
import { LTEncoder, cycleLength } from "../shared/fountain";
import { SEGMENT_HEADER_LEN, fnv1a, packFile, packFrame, parseFrame } from "../shared/protocol";
import { hashBlob } from "../shared/segments";
import { SegmentedReceiver } from "../receive/segmented";
import { SegmentStore } from "../receive/segment-store";

const fileSize = 314_572_800;
const inputHash = createHash("sha256");
const parts: Blob[] = [];
for (let index = 0; index < 38; index++) {
  const bytes = randomBytes(index === 37 ? 4_194_304 : 8_388_608);
  inputHash.update(bytes);
  parts.push(new Blob([bytes]));
}
const digest = new Uint8Array(inputHash.digest());
const expectedHash = Buffer.from(digest).toString("hex");
const factory = new IDBFactory();
let receiver: SegmentedReceiver;
let notify: () => void;
let fail: (error: unknown) => void;
let downloaded: Blob | undefined;
let savedCount = 0;
let dropped = 0;

function event(action: () => void): Promise<void> {
  return new Promise((resolve, reject) => {
    notify = resolve;
    fail = reject;
    action();
  });
}

for (const [index, blob] of parts.entries()) {
  const { container } = await packFile("300MiB-test.zip", "application/zip", new Uint8Array(await blob.arrayBuffer()));
  const blockLen = 2953 - SEGMENT_HEADER_LEN;
  const encoder = new LTEncoder(container, blockLen, index + 1);
  const payloadFnv = fnv1a(container);
  const send = (seq: number) => {
    const packet = packFrame({
      seq, k: encoder.k, totalLen: container.length, sessionId: index + 1,
      payloadFnv, blockLen, flags: 0, segment: { digest, fileSize, index },
    }, encoder.encode(seq));
    const frame = parseFrame(packet);
    assert.ok(frame);
    receiver.accept(frame.header, frame.block);
  };
  if (index === 0 || index === 19) {
    receiver = new SegmentedReceiver(new SegmentStore(factory), {
      progress(saved, _, restored) {
        savedCount = saved;
        if (restored || saved < 38) notify();
      },
      complete(file, name) {
        assert.equal(name, "300MiB-test.zip");
        downloaded = file;
        notify();
      },
      error(error) { fail(error); },
    });
    await event(() => send(0));
    assert.equal(savedCount, index);
  }
  await event(() => {
    for (let seq = 0; seq < cycleLength(encoder.k) * 2; seq++) {
      if ((seq + index) % 11 === 0) dropped++;
      else send(seq);
    }
  });
  assert.equal(savedCount, index + 1);
}
assert.ok(downloaded);
assert.equal(downloaded.size, fileSize);
assert.equal(await hashBlob(downloaded), expectedHash);
console.log(`Verified ${fileSize} bytes, 38 segments, receiver restarted at segment 19, ${dropped} frames dropped.`);
