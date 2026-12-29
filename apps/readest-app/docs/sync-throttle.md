# Sync API throttle

Every sync request the Worker serves costs Supabase egress (rows plus response
headers) and a log event. A client that re-downloads rows it already has, or
loops on requests, turns that into a steady bill. `src/libs/syncThrottle.ts`
throttles per account, in two tiers.

## Tiers

| Tier | Counts | Applies to | Limit | When exceeded |
| --- | --- | --- | --- | --- |
| Burst | requests | every `/api/sync*` route (sync, replicas, replica keys, vocabulary) and `/api/mcp` | `SYNC_RATE_LIMITER` in `wrangler.toml`: 600 per 60 s | `429`, `Retry-After: 60` |
| Volume | bytes of `GET /api/sync` response bodies | pulls only | `SYNC_PULL_DAILY_BUDGET_MB` per UTC day | pulls answer `429` until UTC midnight, `Retry-After` set to match; pushes keep working |

Every `429` also carries the wait as `retryAfter` (seconds) in its JSON body,
for clients that cannot read response headers.

Both are keyed by the authenticated user id, never by IP: many readers share
an IP, and one account's script can run anywhere.

**Burst** uses the Cloudflare rate-limit binding: no storage, no added latency,
counted per Cloudflare location. Its limit sits far above what any real client
sends, so it only stops floods.

**Volume** is what bounds egress. A pull whose body is at least 64 KB (UTF-8
bytes) adds its size in KB to the account's `sync_pull_kb` row in `usage_stats_daily`, through
the same `increment_daily_usage` RPC as the translation and TTS quotas. An
incremental sync stays under 64 KB and writes nothing; a re-download of the
library does not. When the returned daily total passes the budget, the
account's pulls are refused until UTC midnight before any Supabase query. The
block is stored with the Cache API, whose entries every isolate in a Cloudflare
location reads, and expires at midnight; each isolate also keeps the blocks it
has seen in memory. A block kept only in memory is not enough: a busy Worker
runs many isolates, and each would serve the account one more pull before
learning of it. Pulls already in flight when the total passes the budget still
finish, and another Cloudflare location learns of the block at the account's
next large response there, so the budget can be passed by those few responses.

The budget is set well above the heaviest real accounts, so it only stops a
client that keeps re-downloading data, such as a script whose cursor never
advances.

## Clients

- The app treats `429` like any failed sync and tries again at the next sync. It
  signs out only on `Not authenticated`, which the `429` body never contains.
  The body's `code: 'RATE_LIMITED'` keeps the replica client (shipped versions
  too) from reading a refused push as a row rejection: the rows stay queued.
- The KOReader plugin signs out only on `401` or `Not authenticated`; a `429` is
  an ordinary sync error.
- The Calibre plugin sends the rows of up to 100 books in one request, and at
  most every 3 seconds unless 100 are ready. Versions up to 0.12.26 send one
  request per book, several hundred a minute when only metadata changed.
- The Calibre plugin from #8365 on stops the job and says when to try again.
  Earlier versions stop the job with "Could not reach Readest" when the first
  pull is refused; when a per-book push is refused, they mark that book failed
  and go on to the next.

## Configuration and monitoring

- Turning the volume tier off: unset `SYNC_PULL_DAILY_BUDGET_MB`. Blocks
  already stored stop counting at once. Blocks are stored per budget value, so
  raising or lowering it also sets aside today's blocks.
- Self-hosted installs run outside Cloudflare, so they have neither the binding
  nor the variable and both tiers are off (their schema has no
  `increment_daily_usage` either). `pnpm dev-web` gets both from `wrangler.toml`.
- `SYNC_THROTTLE_AE` (dataset `sync_throttle`) gets one point per refused
  request (`blobs[0]` = `burst` or `budget`) and one per account that passes its
  budget (`blobs[0]` = `over_budget`, `doubles[0]` = the day's KB);
  `indexes[0]` is the user id. A steady stream of `over_budget` points for
  ordinary accounts means the budget is too low.
- An account's day so far: `select usage_count from usage_stats_daily where
  user_id = ... and usage_type = 'sync_pull_kb' and usage_date = current_date`.
