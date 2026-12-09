---
name: postgres-nul-unicode-escape-stats-push-8095
description: "\"HTTP 500: unsupported Unicode escape sequence\" on /api/sync = a \\u0000 in a pushed string; stat_books title/authors weren't sanitized (#8095)"
metadata:
  node_type: memory
  type: project
  originSessionId: 759c3b7d-020f-4925-9d55-f9c8435a8e89
  modified: 2026-11-29T02:18:44.733Z
---

KOReader plugin "Failed to push reading statistics / server temporarily unavailable" on a Kobo (#8095, 2026-11-29). The plugin hides 5xx bodies from the toast, but its WARN line in KOReader's crash.log has the real error: `ReadestSyncClient:pushChanges failed: HTTP 500: unsupported Unicode escape sequence`.

- Postgres can't store U+0000 in text/jsonb, so one `\u0000` fails the whole PostgREST statement. KOReader's statistics `book.title`/`authors` can hold a NUL byte, and Spore's dkjson encodes it as `\u0000`.
- Books and notes already strip NUL via `sanitizeString` in `src/utils/transform.ts`. The `stat_books` upsert in `POST /api/sync` didn't. Fix: reuse `sanitizeString` there. MERGED #8097 (866944d2b) on 2026-11-29; closed out 2026-11-30.
- Because `stats_push_cursor` only advances on success, one bad title wedges every later stats push. A server fix unblocks old plugins once web is deployed.
- Repro without the app: Homebrew postgresql@15 `initdb` in the scratchpad (TCP on 127.0.0.1, because the scratchpad socket path is over 103 bytes), then `json_populate_recordset` with `"A\u0000B"`.

**How to apply:** for any new route that writes client strings through PostgREST, run them through `sanitizeString`. When a KOReader user reports a sync 5xx, ask for crash.log and grep `failed: HTTP`. Related: [[koplugin-slow-tls-push-and-open-race]], [[koplugin-bookdrop-kobo-free-port]].

**Same gap in `/api/sync/vocabulary` (2026-12-07):** found while monitoring the sync throttle deploy, as single devices sending bursts of `POST /api/sync/vocabulary` 500s (Supabase edge log: `POST /rest/v1/vocabulary` 400; Postgres log: "unsupported Unicode escape sequence"). Fix #8436: `stripNul` (deep) on accepted rows in `services/vocabulary/wire.ts`, rows with NUL in the key rejected (`bad id`), and `occurrenceKey` ignores NUL so the device doesn't keep the local and server copies of a sentence side by side. Also skips ids too long for the btree index (54000) by saving rows one at a time on that error. MERGED 2026-12-07 at c258e060a. Find this class fast: Supabase logs `source='postgres_logs' and event_message like '%unsupported Unicode escape%'` per hour, then REST 400s on writes by path.
