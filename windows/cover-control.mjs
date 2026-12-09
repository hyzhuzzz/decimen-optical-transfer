import { createInterface } from "node:readline";

const SESSION = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

export function coverRoute(origin, launch, leaseMs = 95_000) {
  let active;

  function close() {
    if (!active) return;
    const previous = active;
    active = undefined;
    clearTimeout(previous.timer);
    previous.child.kill();
  }

  function refresh() {
    clearTimeout(active.timer);
    active.timer = setTimeout(close, leaseMs);
    active.timer.unref();
  }

  const handle = (request, response, url) => {
    const send = (status, data) => response.writeHead(status, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    }).end(JSON.stringify(data));
    if (request.method === "GET") return send(200, { available: !!launch });
    if (request.method !== "POST") return send(405, { state: "unavailable" });
    if (request.headers.origin !== origin) return send(403, { state: "unavailable" });
    if (!launch) return send(404, { state: "unavailable" });

    const session = url.searchParams.get("session");
    const action = url.searchParams.get("action");
    if (!session || !SESSION.test(session) ||
        !["show", "hide", "status", "close"].includes(action)) {
      return send(400, { state: "unavailable" });
    }
    if (active && active.session !== session) return send(409, { state: "busy" });
    if (action === "close") {
      close();
      return send(200, { state: "idle" });
    }
    if (action === "show" && !active) {
      try {
        const child = launch(url.searchParams.get("lang") === "zh");
        const entry = { child, session, state: "choosing", timer: undefined };
        active = entry;
        const reports = createInterface({ input: child.stdout });
        reports.on("line", (line) => {
          if (["choosing", "shown", "hidden", "paused"].includes(line)) entry.state = line;
        });
        const ended = () => {
          if (active !== entry) return;
          clearTimeout(entry.timer);
          active = undefined;
        };
        child.on("exit", ended);
        child.on("error", ended);
        child.stdin.on("error", () => { if (active === entry) close(); });
      } catch {
        return send(503, { state: "unavailable" });
      }
    } else if (active && active.state !== "choosing" && (action === "show" || action === "hide")) {
      active.child.stdin.write(`${action}\n`);
    }
    if (active) refresh();
    return send(200, { state: active?.state ?? "idle" });
  };
  handle.close = close;
  return handle;
}
