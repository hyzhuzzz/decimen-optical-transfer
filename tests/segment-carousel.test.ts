import assert from "node:assert/strict";
import test from "node:test";
import { segmentFrameRange, segmentSequence } from "../send/segment-carousel";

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
