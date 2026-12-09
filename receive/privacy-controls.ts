import { transferCopy } from "../shared/transfer-copy";

type CoverState = "idle" | "choosing" | "shown" | "hidden" | "paused" | "busy" | "unavailable";
type Action = "show" | "hide" | "close" | "status";

const COVER_PATH = "/_decimen/cover";
const COVER_PREFERENCE = "decimen:windows-cover";
const COVER_ORIGIN = "http://127.0.0.1:4818";

export function wirePrivacyCover() {
  const copy = transferCopy();
  const availableSetting = document.getElementById("privacy-cover-setting")!;
  const enabled = document.querySelector<HTMLInputElement>("#cfg-privacy-cover")!;
  const button = document.querySelector<HTMLButtonElement>("#privacy-cover")!;
  const status = document.getElementById("privacy-cover-status")!;
  let available = false;
  let scanning = false;
  let session: string | undefined;
  let state: CoverState = "idle";
  let pending = false;
  let pollTimer: ReturnType<typeof setInterval> | undefined;

  document.getElementById("privacy-cover-label")!.textContent = copy.enableCover;
  try { enabled.checked = localStorage.getItem(COVER_PREFERENCE) === "on"; } catch { /* optional preference */ }

  function render() {
    availableSetting.hidden = !available;
    button.hidden = !available || !enabled.checked || !scanning;
    button.disabled = pending || state === "choosing";
    const covering = state === "shown" || state === "paused";
    button.textContent = covering ? copy.hideCover : copy.showCover;
    button.setAttribute("aria-pressed", String(covering));
    const feedback = {
      choosing: copy.coverChoosing, paused: copy.coverPaused,
      busy: copy.coverBusy, unavailable: copy.coverUnavailable,
    };
    status.textContent = state in feedback ? feedback[state as keyof typeof feedback] : "";
    status.hidden = button.hidden || !status.textContent;
  }

  async function request(action: Action, id: string): Promise<CoverState> {
    const query = new URLSearchParams({
      action, session: id, lang: document.documentElement.lang.startsWith("zh") ? "zh" : "en",
    });
    try {
      const response = await fetch(`${COVER_PATH}?${query}`, { method: "POST", keepalive: action === "close" });
      if (response.status === 409) return "busy";
      if (!response.ok) return "unavailable";
      return (await response.json()).state as CoverState;
    } catch {
      return "unavailable";
    }
  }

  let actionVersion = 0;
  let polling = false;

  async function refresh() {
    const id = session;
    if (!id || pending || polling) return;
    const version = actionVersion;
    polling = true;
    const result = await request("status", id);
    polling = false;
    if (session === id && version === actionVersion) {
      state = result;
      render();
    }
  }

  async function update(action: "show" | "hide") {
    const id = session;
    if (!id || pending) return;
    actionVersion++;
    pending = true;
    render();
    const result = await request(action, id);
    if (session !== id) {
      if (action === "show") void request("close", id);
      return;
    }
    pending = false;
    state = result;
    render();
  }

  function close() {
    const id = session;
    session = undefined;
    pending = false;
    state = "idle";
    clearInterval(pollTimer);
    pollTimer = undefined;
    if (id) void request("close", id);
  }

  enabled.onchange = () => {
    try { localStorage.setItem(COVER_PREFERENCE, enabled.checked ? "on" : "off"); } catch { /* optional preference */ }
    if (!enabled.checked) close();
    render();
  };
  button.onclick = () => {
    if (!scanning || !enabled.checked || !available) return;
    session ??= crypto.randomUUID();
    pollTimer ??= setInterval(() => void refresh(), 1200);
    void update(state === "shown" || state === "paused" ? "hide" : "show");
  };
  window.addEventListener("pagehide", close);
  if (location.origin === COVER_ORIGIN) {
    void fetch(COVER_PATH, { cache: "no-store" }).then(async (response) => {
      available = response.ok && (await response.json()).available === true;
      render();
    }).catch(() => undefined);
  }

  return (active: boolean) => {
    scanning = active;
    if (!scanning) close();
    render();
  };
}
