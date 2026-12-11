# Decimen Optical Transfer: fountain-coded QR file transfer

## 窗口扫描与大文件版

本版本于 2026-12-09 基于 [Decimen Optical Transfer 上游项目](https://github.com/bashalarmistalt/decimen-optical-transfer) 修改，沿用 **AGPL-3.0-or-later**。感谢原作者 Evan Crawley（Bash Alarmist）和上游贡献者。[许可证](LICENSE) · [第三方声明](NOTICE)

| 端 | 支持环境 | 用法 |
|---|---|---|
| 发送 | Windows、Ubuntu | 用现代 Chrome、Chromium 或 Edge 直接打开离线发送页 `decimen-sender.html`，选取原文件并保持二维码窗口可见 |
| 接收 | Windows | 在 Edge 或 Chrome 打开接收页，选择「扫描窗口」，再选显示二维码的应用窗口，例如 Ubuntu 远程桌面客户端 |

单文件上限是 **2 GiB（2,147,483,648 字节）**，最多 256 个 8 MiB 分片。

- **64 MiB 及以下**沿用原来的单流，编码和播放节奏照旧。
- **超过 64 MiB 至 300 MiB**自动分片，首轮缩短每片的播放时间，后续用较长的轮播补收缺片。
- **超过 300 MiB 至 2 GiB**同样自动分片，首轮也保留完整的重传冗余。实际耗时取决于压缩效果和扫码速率。

每片使用喷泉码。接收端显示片内解码进度，将校验通过的分片和轮播时暂未收齐的已解码数据保存到当前浏览器。重开同一接收页可从已保存的数据继续补收。整文件通过 SHA‑256 校验后即可保存。大文件传输请在两端使用本版本。

选好文件后，点「铺满屏幕」或点击二维码进入全屏，按 Esc 退出。发送端会按屏幕比例排布二维码，保留扫码所需的白边。实际吞吐取决于每秒扫到的有效帧数。

大文件可以勾选「手动锁片」，选择要反复播放的分片。六码分别从该片的六段数据开始播，每轮轮换屏幕位置，持续生成新的喷泉补偿帧。接收端显示最近收到的分片进度、校验状态和待收片号。校验并保存当前片后，可点「下一片」或直接选片号。全屏时可用左右方向键切片。

每片最多显示 12 个小组。接收端标出各组已解码比例，发送端可在全屏顶部多选要补播的组号。比如选第 3、9 组，六码自动各用三格；只留第 9 组时，六码都补播第 9 组。切到下一片后会从全部小组开始。现有帧头足以让接收端推导片号和分组，接收时可直接从任意数据码开始。

### 遮挡窗与紧凑窗口

- 用 Windows 完整包的启动器打开接收页，在「接收设置」启用「Windows 遮挡窗」。选好浏览器共享窗口后，点击「显示遮挡窗」，在 Windows 对话框选同一个窗口。遮挡会贴合该窗口，收起后可以再次显示。停止扫描、结束传输或关闭接收页会清除遮挡。
- 发送页和接收页都可以点「在小窗口打开」。接收小窗默认收起画面，仍会显示进度和停止按钮。发送小窗保留原来的二维码和发送设置。
- 遮挡窗跟随目标尺寸。目标窗口最小化时遮挡会收起。打开其他应用时，遮挡窗留在目标窗口附近。

### 从源码构建

用 Node.js 24 或更新版本运行：

```bash
npm ci
npm test
npm run build:all
```

- 将 `dist-standalone/decimen-sender.html` 复制到 Windows 或 Ubuntu。发送页可直接离线打开，无需在发送机安装 Node.js。
- 在 Windows 上用 `npm run preview -- --host 127.0.0.1` 启动接收页。按终端显示的本机地址访问 `/receive/`。若浏览器提示开发服务器的自签名证书，Windows ZIP 还提供了可通过回环 HTTP 打开的启动器。
- 如需从源码启动 Windows 遮挡窗，构建网页后运行 `pwsh -File windows/build-cover.ps1`，再运行 `node windows/serve.mjs --open`。
- `dist/` 可部署到支持 HTTPS 的静态站点。构建时可设置 `VITE_SITE_URL` 为实际站点地址。

Send a file between two devices using nothing but a **screen and a camera**.
One page displays the file as an endless stream of animated QR codes; another
device points its camera at it and reconstructs the file. **No network path
between the devices, no app, no pairing, no permissions beyond the camera.**
The payload travels as light.

## Upstream demo

### **→ [decimen.app](https://decimen.app/)**

The upstream demo follows upstream releases. Use the build from this fork for
window capture and the 2 GiB file limit.

Open the upstream site on both devices. It works offline after the
first visit, and installs as an app on both iOS and Android if you want it on
a home screen.

This fork accepts files up to 2 GiB (or a pasted text snippet), with filename and media type
preserved, gzip only when it helps, SHA-256 verified before anything is
offered. Desktop receivers can scan a shared application window directly.
Transfers above 64 MiB resume from verified segments and partial checkpoints saved in the receiver's
browser. For smaller files, received video plays in the page and a stream can be
[exported as a looping animation](docs/user/sending.md#export-animation)
(APNG, or a PNG sequence for video editors): any camera pointed at the file
playing — in a page, a stream, a video lesson — receives it like the live
sender. The interface speaks
twelve languages (English, español, português, français, Deutsch, italiano,
русский, हिन्दी, 简体中文, 日本語, 한국어, العربية — with right-to-left
layout where it belongs); machine-drafted translations say so on the page
until a native speaker has [reviewed them](docs/technical/localization.md). Currently measured at
**<!-- speed:begin -->418.5 KB/s sustained<!-- speed:end -->** screen to
camera — [records with receipts](#measured-speed).

<p align="center">
  <img src="docs/receiving.jpg" width="420"
       alt="Phone receiving a file over light: 130.5 KB/s goodput, halfway through decoding the sender's animated QR stream" />
</p>
<p align="center"><em>Mid-transfer: a phone pulling a file out of the air at 130 KB/s.</em></p>

Neither mode is encrypted: whatever is on the sending screen is readable by
any camera pointed at it. The property this gives you is no network, not
confidentiality — see [privacy](docs/user/privacy.md).

## Measured speed

<!-- benchmarks:begin -->
![sustained record](https://img.shields.io/badge/dynamic/json?label=sustained&color=blue&query=%24.sustained.badge&url=https%3A%2F%2Fraw.githubusercontent.com%2Fbashalarmistalt%2Fdecimen-optical-transfer%2Fmain%2Fbenchmarks%2Frecords.json)

One record run per device pair. Sustained is whole-transfer goodput;
peak is the best ≥1 s window inside that same run. Every row links to
the full diagnostics run report that produced it
([how these are measured](docs/technical/diagnostics.md)).

| pair | sustained | peak | transfer | codes | devices | when | receipt |
|---|---|---|---|---|---|---|---|
| desktop → phone | **418.5 KB/s** | **601.5 KB/s** | 1.0 MB in 2.5 s | 4 | Odyssey G9 49″ → iPhone 17 Pro Max | 2026-08-09 (v0.4.0) | [run](benchmarks/runs/2026-08-09T04-12-41-run.json) |
| phone → phone | **199.2 KB/s** | **340.8 KB/s** | 1.0 MB in 5.1 s | 2 | iPhone 17 Pro Max → iPhone 17 Pro Max | 2026-08-09 (v0.4.0) | [run](benchmarks/runs/2026-08-09T04-49-39-run.json) |
<!-- benchmarks:end -->

## Documentation

**Using it** — [quick start](docs/user/quick-start.md) ·
[sending](docs/user/sending.md) · [receiving](docs/user/receiving.md) ·
[troubleshooting](docs/user/troubleshooting.md) ·
[install & offline](docs/user/install-and-offline.md) ·
[privacy](docs/user/privacy.md)

**How it's built** — [architecture](docs/technical/architecture.md) ·
[protocol](docs/technical/protocol.md) ·
[platform quirks](docs/technical/platform-quirks.md) ·
[build & release](docs/technical/build-and-release.md) ·
[localization](docs/technical/localization.md)

The short version of the protocol: a screen-to-camera link has no
back-channel, so the sender streams fountain-coded frames ([Luby
transform](https://en.wikipedia.org/wiki/Luby_transform_code)) — the receiver
collects *any* ~K·1.15 distinct frames in any order and peels the file out.
Dropped frames cost time, never correctness.

## Run it yourself

```bash
npm install
npm run dev               # https dev server with HMR
npm run serve             # build, then serve the production bundle
npm run demo              # demo mode: only the bundled payloads can be sent
npm run diagnostics       # dev server + per-transfer run reports in the terminal
npm run benchmark         # diagnostics + sender locked to the canonical 1 MB payload
npm run benchmark:promote # declare your best captured run a record (updates the table above)
npm test                  # golden wire-format vectors and unit tests
npm run build             # the hosted site → dist/
npm run build:standalone  # both self-contained pages → dist-standalone/
npm run build:all         # everything
```

Open `https://localhost:5173/send/` on the sending device and the printed
`Network` URL on the receiving phone (accept the self-signed certificate
once). Walkthrough: [quick start](docs/user/quick-start.md).

## Similar projects

The concept here was arrived at independently. It turns out several people
have had similar ideas, and their takes are all worth a look:

- [mohankumarelec/airgapped-qr-code-transfer](https://github.com/mohankumarelec/airgapped-qr-code-transfer):
  browser-based QR file transfer with compression and sequential chunking.
  Discovered after publicly demoing this project; convergent evolution in
  action.
- [divan/txqr](https://github.com/divan/txqr) (2018): animated QR plus
  fountain codes in Go, with two excellent write-ups on why fountain coding
  beats sequential looping.
- [sz3/libcimbar](https://github.com/sz3/libcimbar): goes past QR entirely
  with a custom high-density color code purpose-built for this channel.

## Project Creator/Maintainer

Built by [Evan Crawley (Bash Alarmist)](https://www.linkedin.com/in/evan-crawley), with
[node-qrcode](https://github.com/soldair/node-qrcode) and
[decimen-codec](https://github.com/bashalarmistalt/decimen-codec), a custom
[zxing-cpp](https://github.com/zxing-cpp/zxing-cpp) build.

## License

[AGPL-3.0-or-later](LICENSE), as of v0.4.0. Releases up to and including
v0.3.0 were MIT-licensed and remain available under those terms.

Portions were contributed under MIT, and the vendored
[decimen-codec](https://github.com/bashalarmistalt/decimen-codec) decoder
(AGPL-3.0-or-later) incorporates
[zxing-cpp](https://github.com/zxing-cpp/zxing-cpp) under Apache-2.0 — see
[NOTICE](NOTICE).
