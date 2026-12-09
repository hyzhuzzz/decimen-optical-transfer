import { transferCopy } from "./transfer-copy";

export function compactWindow(kind: "send" | "receive"): boolean {
  const button = document.querySelector<HTMLButtonElement>("#open-compact")!;
  const url = new URL(location.href);
  const compact = url.hash === "#compact";
  document.body.classList.toggle("compact-mode", compact);
  button.textContent = transferCopy().compactWindow;
  button.hidden = compact;
  button.onclick = () => {
    // The fragment keeps the normal service-worker cache key for each page.
    url.hash = "compact";
    const size = kind === "send" ? "width=560,height=560" : "width=480,height=460";
    window.open(url.href, "_blank", `popup,noopener,${size}`);
  };
  return compact;
}
