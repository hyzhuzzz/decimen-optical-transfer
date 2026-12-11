import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { IDBFactory } from 'fake-indexeddb';
import { LTDecoder, LTEncoder, cycleLength } from '../shared/fountain';
import { packFrame, parseFrame } from '../shared/protocol';
import { segmentCount, segmentLength, hashBlob, assembleSegments } from '../shared/segments';
import { SegmentStore } from '../receive/segment-store';
import { SegmentedReceiver } from '../receive/segmented';
import { fnv1a, packFile, type FrameHeader } from '../shared/protocol';

test('300 MiB is accepted as 38 slices, with a 4 MiB tail', () => {
  const size = 314_572_800;
  assert.equal(segmentCount(size), 38);
  assert.equal(segmentLength(size, 37), 4_194_304);
  assert.throws(() => segmentLength(size, 38));
});

test('2 GiB fits in 256 slices and the final index survives the wire header', () => {
  const fileSize = 2_147_483_648;
  assert.equal(segmentCount(fileSize), 256);
  assert.equal(segmentLength(fileSize, 255), 8_388_608);
  assert.throws(() => segmentCount(fileSize + 1));
  const segment = { digest: new Uint8Array(32).fill(91), fileSize, index: 255 };
  const frame = packFrame({
    sessionId: 1, seq: 0, k: 1, blockLen: 256, totalLen: 256,
    payloadFnv: 0, flags: 0, segment,
  }, new Uint8Array(256));
  assert.deepEqual(parseFrame(frame)?.header.segment, segment);
  frame[57] = 128;
  frame[54] = 1;
  assert.equal(parseFrame(frame), null);
});

test('a segmented stream recovers after skipping QR frames', () => {
  const payload = Uint8Array.from({ length: 32_001 }, (_, index) => index % 251);
  const encoder = new LTEncoder(payload, 441, 43);
  const digest = new Uint8Array(32).fill(123);
  const decoder = new LTDecoder(encoder.k, 441, 43, payload.length);
  for (let seq = 0; seq < cycleLength(encoder.k) * 5 && !decoder.isComplete; seq++) {
    if ((seq + Math.floor(seq / cycleLength(encoder.k))) % 9 === 0) continue;
    const wire = packFrame({
      sessionId: 43, seq, k: encoder.k, blockLen: 441, totalLen: payload.length,
      payloadFnv: 123, flags: 0, segment: { digest, fileSize: 314_572_800, index: 37 },
    }, encoder.encode(seq));
    assert.equal(wire.length, 500);
    const frame = parseFrame(wire);
    assert.deepEqual(frame?.header.segment, { digest, fileSize: 314_572_800, index: 37 });
    decoder.addFrame(seq, frame!.block);
  }
  assert.deepEqual(decoder.assemble(), payload);
});

test('whole-file verification assembles persisted slices in order and rejects corruption', async () => {
  const first = new Blob([new Uint8Array(8_388_608).fill(184)]);
  const last = new Blob(['tail']);
  const size = first.size + last.size;
  const digest = createHash('sha256').update(new Uint8Array(await first.arrayBuffer())).update('tail').digest('hex');
  const parts = new Map([[1, last], [0, first]]);
  const file = await assembleSegments(size, digest, parts);
  assert.equal(file.size, size);
  assert.equal(await file.slice(-4).text(), 'tail');
  assert.equal(await hashBlob(file), digest);
  parts.set(1, new Blob(['fail']));
  await assert.rejects(assembleSegments(size, digest, parts));
});

test('a reopened receiver can see a committed slice and clear its saved data', async () => {
  const factory = new IDBFactory();
  const first = new SegmentStore(factory);
  const entry = { digest: 'test-file', index: 0, fileSize: 4, name: 'test.bin', type: '', data: new Blob(['test']) };
  await first.put(entry);
  const reopened = new SegmentStore(factory);
  const saved = await reopened.read(entry.digest);
  assert.equal(await saved[0]?.data.text(), 'test');
  await reopened.clear();
  assert.deepEqual(await first.read(entry.digest), []);
});

test('a restarted receiver finishes the original file after receiving only the missing slice', async () => {
  const parts = [new Uint8Array(8_388_608).fill(42), new Uint8Array([19, 20, 21, 22])];
  const digest = new Uint8Array(createHash('sha256').update(parts[0]!).update(parts[1]!).digest());
  const fileSize = 8_388_612;
  const factory = new IDBFactory();
  const frames = await Promise.all(parts.map(async (part, index) => {
    const { container } = await packFile('source.bin', 'application/octet-stream', part);
    const encoder = new LTEncoder(container, 441, index + 1);
    const header: FrameHeader = {
      seq: 0, k: encoder.k, blockLen: 441, sessionId: index + 1,
      flags: 0, totalLen: container.length, payloadFnv: fnv1a(container),
      segment: { digest, fileSize, index },
    };
    return { header, encoder };
  }));

  const feed = (receiver: SegmentedReceiver, index: number) => {
    const { header, encoder } = frames[index]!;
    for (let seq = 0; seq < encoder.k; seq++) {
      receiver.accept({ ...header, seq }, encoder.encode(seq));
    }
  };

  await new Promise<void>((resolve, reject) => {
    const receiver = new SegmentedReceiver(new SegmentStore(factory), {
      progress(saved, _total, restored) {
        if (restored) feed(receiver, 0);
        if (saved === 1) resolve();
      },
      complete: () => reject(new Error('Completed before receiving the tail')),
      error: reject,
    });
    feed(receiver, 0);
  });

  const file = await new Promise<Blob>((resolve, reject) => {
    const receiver = new SegmentedReceiver(new SegmentStore(factory), {
      progress(saved, _total, restored) {
        if (restored) {
          assert.equal(saved, 1);
          feed(receiver, 1);
        }
      },
      complete: (file) => resolve(file),
      error: reject,
    });
    feed(receiver, 1);
  });
  assert.equal(file.size, fileSize);
  assert.deepEqual(new Uint8Array(await file.slice(-4).arrayBuffer()), parts[1]);
});

test('partial progress survives a lossy carousel with more than two slices', { timeout: 8000 }, async () => {
  const parts = [new Uint8Array(8_388_608).fill(7), new Uint8Array(8_388_608).fill(19), new Uint8Array(8_388_608).fill(37)];
  const digest = new Uint8Array(createHash('sha256').update(parts[0]!).update(parts[1]!).update(parts[2]!).digest());
  const fileSize = 25_165_824;
  const store = new SegmentStore(new IDBFactory());
  const frames = await Promise.all(parts.map(async (part, index) => {
    const { container } = await packFile('lossy.bin', 'application/octet-stream', part);
    const encoder = new LTEncoder(container, 441, index + 1);
    const header: FrameHeader = {
      seq: 0, k: encoder.k, blockLen: 441, sessionId: index + 1, flags: 0,
      totalLen: container.length, payloadFnv: fnv1a(container), segment: { digest, fileSize, index },
    };
    return { header, encoder };
  }));
  let announceRestored!: () => void;
  const restored = new Promise<void>((resolve) => { announceRestored = resolve; });
  let complete!: (file: Blob) => void;
  let failure!: (error: unknown) => void;
  const output = new Promise<Blob>((resolve, reject) => { complete = resolve; failure = reject; });
  const receiver = new SegmentedReceiver(store, {
    progress(_saved, _total, fromDisk) { if (fromDisk) announceRestored(); },
    complete, error: failure,
  });
  receiver.accept(frames[0]!.header, frames[0]!.encoder.encode(0));
  await restored;
  const finishPart = (index: number, pass: number) => {
    const { header, encoder } = frames[index]!;
    for (let i = pass; i < encoder.k; i += 2) {
      const seq = pass * cycleLength(encoder.k) + i;
      receiver.accept({ ...header, seq }, encoder.encode(seq));
    }
  };
  for (let index = 0; index < 3; index++) finishPart(index, 0);
  assert.equal(receiver.snapshot()?.saved, 0);
  assert.equal(receiver.snapshot()?.activeIndex, 2);
  assert.ok(receiver.snapshot()!.activeFraction >= 0.5);
  assert.deepEqual(receiver.snapshot()?.missing, [0, 1, 2]);
  assert.ok(receiver.snapshot()!.recoveredBytes > fileSize / 3);

  for (let index = 0; index < 3; index++) {
    finishPart(index, 1);
    const until = Date.now() + 1000;
    while ((receiver.snapshot()?.saved ?? 0) < index + 1 && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(receiver.snapshot()?.saved, index + 1);
    assert.equal(receiver.snapshot()?.activeSaved, true);
    assert.deepEqual(receiver.snapshot()?.missing, [0, 1, 2].slice(index + 1));
  }
  assert.equal(await hashBlob(await output), Buffer.from(digest).toString('hex'));
});
