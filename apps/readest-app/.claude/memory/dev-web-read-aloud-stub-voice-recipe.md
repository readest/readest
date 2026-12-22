---
name: dev-web-read-aloud-stub-voice-recipe
description: "Check Read Aloud's sentence steps on dev-web from this Mac, where the Edge voice socket gets 403; stub the voice WebSocket with silence; dev-web must be opened at localhost"
metadata:
  node_type: memory
  type: reference
  originSessionId: 2ba9369d-42aa-479a-8cb4-4efa7c16f912
  modified: 2026-12-22T02:27:44.975Z
---

Used on 2026-12-21 for #9142 (PDF sentences split after "Dr.", initials): it showed the sentence steps on main's foliate-js pin and on the PR's.

- **Open dev-web at `http://localhost:<port>`, not 127.0.0.1.** At 127.0.0.1 the Next dev server rejects the HMR socket and the page stays blank. Shell `curl` needs `--noproxy '*'`. A second dev server runs fine with `pnpm dev-web --port 3142` from a worktree.
- **The Edge voice handshake (`wss://api.msedgeservices.com/...`) returns 403 from this machine**, with or without a normal user agent. Headless Chromium has no Web Speech voices.
- **Stub the voice.** In `context.addInitScript`, wrap `window.WebSocket` in a Proxy. For msedgeservices URLs return a fake socket: open at once, and when a frame containing `Path:ssml` is sent, reply with one binary frame and then a text frame `Path:turn.end`. The binary frame is an Int16 header length, the header `Path:audio\r\n`, then the bytes of a 0.4 s silent MP3 (`ffmpeg -f lavfi -i anullsrc=r=24000:cl=mono -t 0.4 -c:a libmp3lame`). Playback then runs, highlights each sentence and steps on.
- **Drive it.** Library → `button[aria-label="Import Books"]` → "From Local File" through `waitForEvent('filechooser')`. Open the book by clicking its visible title (`getByText(title, {exact:true}).locator('visible=true')`): the grid re-sorts after an import, so a position click opens the wrong book. Hover near the bottom edge to show `button[aria-label="Speak"]:visible`. Next Sentence is `Control+BracketRight`. Screenshot the highlight after each step.
- **Generate a test PDF** from HTML with Playwright `page.pdf()`. To compare against main, check out the old foliate-js sha in the worktree's submodule (dev-web hot reloads it), then check the PR's sha out again.

Related: [[foliate-js-tests-headless-recipe]].
