import assert from "node:assert/strict";
import test from "node:test";
import { acquireWindow } from "../receive/window-capture";

test("window capture uses the user picker, avoids audio and closes a non-window selection", async () => {
  let stopped = false;
  const stream = {
    getVideoTracks: () => [{ getSettings: () => ({ displaySurface: "monitor" }) }],
    getTracks: () => [{ stop: () => { stopped = true; } }],
  } as unknown as MediaStream;
  await assert.rejects(acquireWindow({
    async getDisplayMedia(options) {
      assert.equal(options?.audio, false);
      assert.deepEqual(options?.video, { displaySurface: "window", frameRate: { ideal: 60 } });
      return stream;
    },
  }, 60), { name: "WindowSelectionRequired" });
  assert.equal(stopped, true);
});
