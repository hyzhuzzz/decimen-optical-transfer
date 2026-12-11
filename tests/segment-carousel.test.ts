import assert from "node:assert/strict";
import test from "node:test";
import { groupPlayback, lockedSegmentSequence, lockedSegmentSweepLength, segmentFrameRange, segmentSequence } from "../send/segment-carousel";
import { LTDecoder, LTEncoder, cycleLength } from "../shared/fountain";
import { segmentGroupProgress, segmentGroupRanges } from "../shared/segments";

test("a personal-size transfer plays fewer initial frames and reserves a full retry", () => {
  const size = 314_572_800;
  assert.deepEqual(segmentFrameRange(size, 3000, 60, 4, 0), { first: 0, end: 6000 });
  assert.deepEqual(segmentFrameRange(size, 3000, 60, 4, 1), { first: 12000, end: 24000 });
});

test("larger transfers keep both fountain cycles in the first pass", () => {
  assert.deepEqual(segmentFrameRange(314_572_801, 3000, 60, 4, 0), { first: 0, end: 12000 });
});

test("a heavily compressed segment still stays on screen for at least one second", () => {
  assert.deepEqual(segmentFrameRange(314_572_800, 2, 30, 2, 0), { first: 0, end: 60 });
});

test("sampling every other frame can see both halves of the payload across sweeps", () => {
  const blocks = 10;
  const acquired = new Set<number>();
  for (let offset = 0; offset < blocks; offset += 2) {
    acquired.add(segmentSequence(blocks, offset) % (2 * blocks));
    acquired.add(segmentSequence(blocks, 2 * blocks + offset) % (2 * blocks));
  }
  assert.equal(acquired.size, blocks);
  assert.equal(segmentSequence(blocks, 32), 32);
});

test("the six locked QR cells begin at different positions in the same segment", () => {
  const stream = Array.from({ length: 12 }, (_, position) => lockedSegmentSequence(12, 6, position));
  assert.deepEqual(stream, [0, 2, 4, 6, 8, 10, 1, 3, 5, 7, 9, 11]);
});

test("even one readable cell can see every source block as the locked grid rotates", () => {
  for (const codes of [1, 2, 4, 6]) {
    for (const blocks of [1, 5, 6, 7, 12, 25, 37]) {
      const length = lockedSegmentSweepLength(blocks, codes);
      for (let cell = 0; cell < codes; cell++) {
        const seen = new Set<number>();
        for (let position = cell; position < length * codes; position += codes) {
          const seq = lockedSegmentSequence(blocks, codes, position);
          assert.ok(seq >= 0 && seq < 2 * blocks * codes);
          const block = seq % (2 * blocks);
          if (block < blocks) seen.add(block);
        }
        assert.equal(seen.size, blocks, `${codes} codes, ${blocks} blocks, cell ${cell}`);
      }
    }
  }
});

test("two selected groups split the six QR cells and complete a partial segment", () => {
  const payload = Uint8Array.from({ length: 120 * 4 }, (_, i) => i % 251);
  const encoder = new LTEncoder(payload, 4, 17);
  const decoder = new LTDecoder(encoder.k, 4, 17, payload.length);
  const ranges = segmentGroupRanges(encoder.k);
  const selected = [ranges[2]!, ranges[8]!];
  const schedule = groupPlayback(encoder.k, 6, selected);

  for (let i = 0; i < encoder.k; i++) {
    if (!selected.some(({ start, end }) => i >= start && i < end)) decoder.addFrame(i, encoder.encode(i));
  }
  assert.deepEqual(segmentGroupProgress(encoder.k, decoder.solvedBlockIndices()), [1, 1, 0, 1, 1, 1, 1, 1, 0, 1, 1, 1]);

  const first = Array.from({ length: 6 }, (_, i) => schedule.sequence(i));
  assert.deepEqual(first, [20, 80, 21, 81, 22, 82]);
  // Simulate only the first of the six QR positions being readable.
  for (let i = 0; i < 6 * schedule.length; i += 6) {
    const seq = schedule.sequence(i);
    const index = seq % cycleLength(encoder.k);
    assert.ok(selected.some(({ start, end }) => index >= start && index < end));
    decoder.addFrame(seq, encoder.encode(seq));
  }
  assert.deepEqual(decoder.assemble(), payload);
});

test("group boundaries cover an uneven segment without empty groups", () => {
  const ranges = segmentGroupRanges(25);
  assert.equal(ranges.length, 12);
  for (const { start, end } of ranges) {
    const progress = segmentGroupProgress(25, Array.from({ length: end - start }, (_, i) => start + i));
    assert.equal(progress[ranges.findIndex((range) => range.start === start)], 1);
    assert.equal(progress.reduce((total, fraction) => total + fraction, 0), 1);
  }
  assert.deepEqual(segmentGroupRanges(2), [{ start: 0, end: 1 }, { start: 1, end: 2 }]);
});
