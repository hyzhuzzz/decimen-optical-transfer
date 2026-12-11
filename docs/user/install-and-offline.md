# 安装与离线使用

- **发送端**使用 Windows 或 Ubuntu 的 Chromium 浏览器直接打开 `Screen-Transfer-Send.html`。
- **Windows 接收端**解压完整 ZIP，在安装 Node.js 的电脑上双击 `Start-Windows.cmd`。保持启动窗口运行，并通过 Edge 或 Chrome 打开 `http://127.0.0.1:4818/`。
- 如果从源码运行，使用 Node.js 24 或更新版本执行 `npm ci` 和 `npm run build:all`。在 Windows 下执行 `node windows/serve.mjs --open`。
