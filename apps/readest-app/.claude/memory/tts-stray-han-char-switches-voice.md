---
name: tts-stray-han-char-switches-voice
description: "One Han char (U+4E00 一 typed as a dash) in an English paragraph sends the whole paragraph to a Chinese TTS voice; reproduced 2026-11-28 on dev-web, UNFIXED; Finnish half not reproduced"
metadata:
  node_type: memory
  type: project
  originSessionId: 2243fbcd-8cde-4928-872e-da5778e62a26
  modified: 2026-11-28T09:31:25.562Z
---

Email report 2026-11-28 (Windows app): Read Aloud on an English AO3 fanfic EPUB switches to Chinese (and Finnish) voices "at random". The book uses `一` (U+4E00) as an em dash: 41 times in 33 paragraphs, the first in paragraph 5.

Cause: `parseSSMLLang` (src/utils/ssml.ts) → `inferLangFromScript(text, 'en')` (src/utils/lang.ts) returns `zh` if the block holds any Han char. The block's default lang becomes `zh`, so every mark in that paragraph goes to the Chinese voice, including plain English sentences ("What…?"). `getSpeakingLang` then flips the player's `ttsLang`, so its voice list shows only Chinese voices.

Evidence on dev-web: hooking `window.fetch` for `POST /api/tts/edge` (body `{input, voice, rate, lang}`) showed 67 sentences as `en | en-US-BrianNeural` and the paragraph "Tilda was wailing again…" as `zh | zh-CN-YunxiNeural`. The book was imported with the synthetic-drop recipe in [[kosync-dev-web-mock-server-recipe]].

**Not reproduced:** the Finnish voice. Nothing per-mark runs `franc`. Candidates to ask the reporter about: inline translation on with "read translated text" (target = system locale, likely Finnish), or a Windows Web Speech voice fallback. Not tried on Windows.

**Fix (MERGED 2026-11-28 as f1d4068ff, PR #8048, at reviewed head 08c63a29b):** `inferLangFromScript` switches only when the script carries most of the words (a Latin/Hebrew letter run = 1 word, each CJK char = 1). `parseSSMLLang` strips SSML tags first, because `speak`/`xmlns`/`mark` would otherwise outvote a short CJK heading. Words, not letters: by letters, "这是一个关于 TypeScript 和 React 的教程" flips to en.

**Why not franc:** on this book, franc is wrong on 19% of sentences and 7% of paragraphs (fra/deu/swe/ind…) and ~220× slower (84 µs vs 0.4 µs per sentence). Related: [[tts-word-body-lang-en-us-6248]], [[tts-fixes]].
