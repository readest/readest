---
name: opds-cover-hotlink-referer-8058
description: "OPDS covers from hotlink-protected CDNs (opds.wol.moe) 403 on Android/Windows because the webview sends Referer http://tauri.localhost/; fixed with referrerPolicy no-referrer in CachedImage, MERGED #8058 (65afb7805)"
metadata:
  type: project
---

Discord report 2026-11-28: covers from the Wenku8 catalog `https://opds.wol.moe/zh_CN` never load in Readest but do in other OPDS apps.

Cause: Cloudflare hotlink protection on the cover host returns 403 (with `vary: referer`) for any foreign Referer and 200 with none. Unauthenticated `https:` covers go straight into an `<img>` via `CachedImage`, and the Android/Windows webview (`http://tauri.localhost`) sends its origin as the Referer. Web is unaffected: `/api/opds/proxy` sends no Referer. macOS/iOS (`tauri://`) were not checked.

Fix: `referrerPolicy='no-referrer'` on both `<Image>` renders in `src/components/CachedImage.tsx` (only OPDS uses it). MERGED #8058 (65afb7805) on 2026-11-28, verified on the Xiaomi release build (9/9 covers before broken, after loaded) and dev-web.

**How to apply:** for "image loads in other apps but not Readest", curl it with `-H 'Referer: http://tauri.localhost/'` first. Quick in-webview probe: `new Image()` with and without `referrerPolicy = 'no-referrer'` over CDP. Precedent: `UserAvatar` already used no-referrer.

Xiaomi CDP gotchas seen here: every WebView fetch fails for a few seconds after a cold launch (wait before probing), and if the phone dozes during a page load the OPDS page shows "Cannot Load Page". Send `KEYCODE_WAKEUP` before each step. See [[feedback-always-verify-on-xiaomi]], [[opds-http-cover-mixed-content-6637]].
