---
name: wordlens-pack-pr-verify-recipe
description: "How to verify a community Word Lens pack PR (a one-line JSON blob) — rebuild it byte-identical, then see it in dev-web with the CDN routed to local data"
metadata:
  node_type: memory
  type: reference
  originSessionId: 3f24386a-3c2f-4a2f-8441-6d9eea1f85de
  modified: 2026-12-07T04:45:05.076Z
---

Used for #8415 (en-it, merged 2026-12-07). A new pack is a 1 MB single-line JSON, which counts as an "encoded blob" under the community harm checks until it's reproduced:

- **Rebuild in a scratch copy**, so the worktree stays clean: copy `data/wordlens/` to `<scratch>/build/data/`, `cd <scratch>/build`, then run `node <worktree>/scripts/build-wordlens-data.mjs build-wikdict en <tgt> en_50k.txt en-<tgt>.sqlite3 20000`. The script writes to `./data/wordlens` relative to cwd. Get the sources from the README's URLs and note the `last-modified` header of WikDict's sqlite3. `cmp` the pack and `diff` the manifest. The run takes under 1 s.
- **dev-web real use:** the app fetches `https://cdn.readest.com/wordlens/{manifest.json,<pair>.json}` (and `en-en.json`). In a temp Playwright spec, use `page.route('https://cdn.readest.com/wordlens/**')` to serve the files from `data/wordlens` with `access-control-allow-origin: *`. Settings → `[data-tab="Language"]`, then `getByRole('button', { name: /^Word Lens Show a short/ })`; the heading "Word Lens" isn't clickable. Then the checkbox `/Enable Word Lens/` and the combobox `Language` (`selectOption('<tgt>')`). Hints are `ruby.wl-gloss > rt` inside the section iframes.
- `curl localhost:<port>` needs `--noproxy '*'`; the shell proxy makes it return an empty reply (exit 52).
- Users get a new pack only after the owner runs `pnpm wordlens:sync`. The live CDN manifest is the gate, so native apps can't show it before that.
- Generator-wide gloss faults (acronym-first, `illegal→legal` prefix peel in the shared en-en table, rare-sense plural headwords) are tracked in #8426. They aren't a reason to block a new pack.

Related: [[rsvp-playwright-dev-web-recipe]], [[vocabulary-builder-789-6613]].
