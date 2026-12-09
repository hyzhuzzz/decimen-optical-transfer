const chinese = {
  scanWindow: "扫描窗口",
  stopWindow: "停止扫描",
  choosingWindow: "请选择播放二维码的窗口",
  windowSearching: "正在扫描窗口中的二维码",
  windowStopped: "窗口扫描已停止。可重新选择窗口继续接收。",
  windowRequired: "请在共享选择器中选择「窗口」。",
  windowError: "无法扫描窗口",
  clearSaved: "清除已保存的分片",
  savedCleared: "已清除本地分片",
  segmentError: "无法保存或验证分片",
  sending: (part: string, total: string) => `发送分片 ${part}/${total}`,
  receiving: (percent: string, parts: string, total: string) => `${percent}% · 已保存 ${parts}/${total} 片`,
  verifying: "正在校验整文件的 SHA-256",
};

const english: typeof chinese = {
  scanWindow: "Scan window",
  stopWindow: "Stop scanning",
  choosingWindow: "Choose the window showing the QR codes",
  windowSearching: "Looking for QR codes in the shared window",
  windowStopped: "Window scanning stopped. Choose a window again to resume.",
  windowRequired: "Choose a window in the share picker.",
  windowError: "Could not scan the window",
  clearSaved: "Clear saved file segments",
  savedCleared: "Saved segments cleared",
  segmentError: "Could not save or verify file segments",
  sending: (part, total) => `Sending segment ${part}/${total}`,
  receiving: (percent, parts, total) => `${percent}% · ${parts}/${total} segments saved`,
  verifying: "Verifying the SHA-256 of the entire file",
};

export function transferCopy(): typeof chinese {
  return document.documentElement.lang.toLowerCase().startsWith("zh") ? chinese : english;
}
