import { initI18n } from "../shared/i18n";
import { transferCopy } from "../shared/transfer-copy";

await initI18n();

const { appName } = transferCopy();
document.title = appName;
document.getElementById("app-title")!.textContent = appName;
document.querySelector(".brand > :last-child")!.textContent = appName;
