# 屏幕传输 · Screen Transfer

在发送端打开文件，让 Windows 接收端扫描显示二维码的共享应用窗口。发送页可离线使用。单文件上限为 **2 GiB（2,147,483,648 字节）**。

| 端 | 环境 | 入口 |
|---|---|---|
| 发送 | Windows、Ubuntu | 在 Edge 或 Chrome 等 Chromium 浏览器中打开 `Screen-Transfer-Send.html` |
| 接收 | Windows | 解压 Windows 包并双击 `Start-Windows.cmd`，在打开的页面选择「接收」 |

## 传输

1. 发送端选文件。默认 **6 码、60 fps、2953 字节/帧**，可在传输设置里调整。
2. 发送端可点「铺满屏幕」。接收端点「扫描窗口」，选择显示发送端的应用窗口。同一台电脑上请把发送和接收放在两个浏览器窗口。
3. 文件按 8 MiB 分片，小于等于 8 MiB 的文件只有一片。默认锁定当前片。接收端显示片内最多 12 个小组的进度。缺少部分小组时，在发送端勾选组号，二维码自动分配给选中的组。点「全部」恢复整片播放。
4. 当前片校验并保存后，在发送端点「下一片」或直接选片号。全屏时可以用左右方向键切片。全部分片收齐后，接收端校验原文件的 SHA-256 并提供保存链接。

接收端在本地保存校验通过的分片和已写入的部分进度。请使用同一个浏览器配置和本机地址续收。发送端和接收端都可以打开小窗口。

[快速入门](docs/user/quick-start.md) · [发送](docs/user/sending.md) · [接收](docs/user/receiving.md) · [安装与离线使用](docs/user/install-and-offline.md) · [隐私](docs/user/privacy.md) · [排查](docs/user/troubleshooting.md)

## 从源码构建

使用 Node.js 24 或更新版本，运行 `npm ci`、`npm test` 和 `npm run build:all`。

把 `dist-standalone/Screen-Transfer-Send.html` 复制到发送端即可。要在 Windows 运行接收端，运行 `node windows/serve.mjs --open`。可选遮挡窗需要先运行 `pwsh -File windows/build-cover.ps1`。

## 来源与许可

基于 Evan Crawley（Bash Alarmist）及贡献者的 [Decimen Optical Transfer](https://github.com/bashalarmistalt/decimen-optical-transfer) 修改，沿用 **AGPL-3.0-or-later**。[许可证](LICENSE) · [第三方声明](NOTICE) · [协议](docs/technical/protocol.md)
