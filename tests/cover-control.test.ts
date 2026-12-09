import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { PassThrough } from "node:stream";
import test from "node:test";
import { coverRoute } from "../windows/cover-control.mjs";

const owner = "48a7cb73-4ced-4665-a7a9-e8bd266bcc92";
const other = "fd12ca24-9f89-4c62-9ef3-68de43d942e1";

async function fixture(leaseMs = 5000) {
  let launches = 0;
  let stopped = 0;
  let commands = "";
  const stdout = new PassThrough();
  const stdin = new PassThrough();
  stdin.on("data", (data) => { commands += data.toString(); });
  const child = Object.assign(new EventEmitter(), {
    stdout, stdin, kill() { stopped++; stdout.end(); },
  });
  let handle: ReturnType<typeof coverRoute>;
  const server = createServer((req, res) => handle(req, res, new URL(req.url!, origin)));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  handle = coverRoute(origin, () => { launches++; return child; }, leaseMs);
  return {
    health: () => fetch(`${origin}/_decimen/cover`),
    post: (action: string, session = owner, from = origin) => fetch(
      `${origin}/_decimen/cover?action=${action}&session=${session}`,
      { method: "POST", headers: { Origin: from } },
    ),
    state: (value: string) => stdout.write(`${value}\n`),
    get launches() { return launches; },
    get stopped() { return stopped; },
    get commands() { return commands; },
    async dispose() { handle.close(); await new Promise<void>((resolve) => server.close(() => resolve())); },
  };
}

test("only the requesting loopback page can start and control an opt-in cover", async () => {
  const app = await fixture();
  try {
    assert.deepEqual(await (await app.health()).json(), { available: true });
    assert.equal(app.launches, 0);
    assert.equal((await app.post("show", owner, "https://unrelated.example")).status, 403);
    assert.equal(app.launches, 0);
    assert.deepEqual(await (await app.post("show")).json(), { state: "choosing" });
    app.state("shown");
    assert.equal((await app.post("close", other)).status, 409);
    assert.equal((await app.post("hide")).status, 200);
    assert.equal(app.commands, "hide\n");
    app.state("hidden");
    assert.equal((await app.post("show")).status, 200);
    assert.equal(app.commands, "hide\nshow\n");
    assert.equal(app.launches, 1);
    assert.equal((await app.post("close")).status, 200);
    assert.equal(app.stopped, 1);
  } finally {
    await app.dispose();
  }
});

test("an abandoned cover is released when the scanning page stops checking in", async () => {
  const app = await fixture(60);
  try {
    await app.post("show");
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(app.stopped, 1);
  } finally {
    await app.dispose();
  }
});
