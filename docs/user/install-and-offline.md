# Install & offline

Three shapes, all built from the same source. Built artifacts for all three are attached to every [release](../../../../releases).

| | what it is | needs a server? | offline |
|---|---|---|---|
| **Hosted site** | three pages plus a service worker — live at [decimen.app](https://decimen.app/) | yes, any static host | after the first visit |
| **`decimen-sender.html`** | self-contained sender page | no | always |
| **`decimen-receiver.html`** | one file, ~1.3 MB | see the caveat | always |

## Hosted site: install and offline

The site precaches everything, decoder wasm included — load it once and it works with the network off. Any page does it; landing straight on `/receive/` from a shared link caches the whole app.

Install it for the full-screen app experience:

- **Android** — Chrome offers *Install app* from the menu (real manifest, proper icons).
- **iOS** — Share → **Add to Home Screen**.

This is the shape to use on a phone: it keeps a real `https://` origin, which is what the camera wants.

## Standalone files

`npm run build:standalone` produces two self-contained pages. Open the sender directly in a modern desktop browser to send files offline. The sender uses the file picker and screen, so it runs without a local server or camera access. On phones and tablets, use the hosted site or install it from a supported browser.

Use the hosted or localhost receiver for reliable storage of resumable transfers. On a phone, use an HTTPS receiver page for camera access.

## Demo mode

```bash
npm run demo    # sender locked to the two bundled images
```

No file picker, no text box — for a sending machine sitting unattended in front of people. This is the dev server with `VITE_DEMO=1`, not a hardened kiosk: anyone with the keyboard has devtools.

## Why the dev server is https-only

The receiver uses `getUserMedia`, and browsers remove that API entirely on insecure origins — a phone reaching your dev server over plain http has no camera, full stop (`localhost` is exempt; your phone isn't localhost). The dev server ships a self-signed certificate: tap through the warning once ("Show Details → visit this website" on iOS, "Advanced → Proceed" elsewhere) and the page is a secure context, so the camera works.
