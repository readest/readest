import { getCloudflareContext } from '@opennextjs/cloudflare';
import { NextResponse } from 'next/server';
import { UsageStatsManager } from '@/utils/usage';

// Per-account throttle for the sync API, in two tiers. See docs/sync-throttle.md.
//
// Burst: every sync route counts against one Cloudflare rate-limit binding
// keyed by user id (requests per minute, for all the account's devices). It
// stops request floods; the counter is per Cloudflare location, which is fine
// for that.
//
// AI apps (/api/mcp) count against a lower one of their own, so they can't use
// up the account's sync requests.
//
// Volume: GET /api/sync charges the bytes it serves to the account's daily
// usage. Only responses of SYNC_PULL_CHARGE_MIN_BYTES or more are charged, so
// the database write is rare: an incremental sync stays below it, a
// re-download of the library does not. Once the day's total passes the budget,
// the account's pulls answer 429 until UTC midnight without querying Supabase.
// The block goes in the Cache API, which every isolate in the Cloudflare
// location reads: a busy Worker runs many isolates, and a block kept only in
// one isolate's memory let each of the others serve one more pull. Pushes are
// never blocked by the budget.

interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

interface SyncThrottleEnv {
  SYNC_RATE_LIMITER?: RateLimiter;
  MCP_RATE_LIMITER?: RateLimiter;
  SYNC_THROTTLE_AE?: {
    writeDataPoint(point: { indexes?: string[]; blobs?: string[]; doubles?: number[] }): void;
  };
  // Unset (dev, self-host) turns the volume tier off.
  SYNC_PULL_DAILY_BUDGET_MB?: string;
}

export const SYNC_PULL_CHARGE_MIN_BYTES = 64 * 1024;
const USAGE_TYPE = 'sync_pull_kb';
const BURST_RETRY_AFTER_S = 60;

// This isolate's copy of the blocks it has seen, to skip the cache lookup.
const blockedUntil = new Map<string, number>();

// Keyed by the budget too, so changing the budget sets aside blocks made under
// the old one.
const blockKey = (userId: string, budgetMb: number) =>
  `https://sync-throttle.readest.internal/blocked/${budgetMb}/${encodeURIComponent(userId)}`;

// Cloudflare's per-location cache; absent outside Workers (dev, self-host).
const sharedCache = () => (globalThis as { caches?: { default?: Cache } }).caches?.default;

// The block end the cache holds for this key. A cache error counts as no
// block, letting the pull through rather than failing it.
const sharedBlockUntil = async (key: string): Promise<number | undefined> => {
  try {
    const hit = await sharedCache()?.match(key);
    return hit ? Number(await hit.text()) : undefined;
  } catch {
    return undefined;
  }
};

const getEnv = (): SyncThrottleEnv => {
  try {
    return (getCloudflareContext().env ?? {}) as SyncThrottleEnv;
  } catch {
    return {};
  }
};

const nextUtcMidnight = (now: number) => {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
};

const refuse = (env: SyncThrottleEnv, userId: string, tier: string, retryAfterS: number) => {
  env.SYNC_THROTTLE_AE?.writeDataPoint({ indexes: [userId], blobs: [tier] });
  return NextResponse.json(
    // `code` tells the replica client (shipped versions included) this is not a
    // row rejection, so it keeps the rows queued instead of dropping them.
    {
      error: 'Too many sync requests, try again later',
      code: 'RATE_LIMITED',
      retryAfter: retryAfterS,
    },
    { status: 429, headers: { 'Retry-After': String(retryAfterS) } },
  );
};

/** A 429 response when the account is throttled, otherwise null. */
export const throttleSync = async (
  userId: string,
  kind: 'pull' | 'other' | 'mcp',
): Promise<NextResponse | null> => {
  const env = getEnv();
  const budgetMb = Number(env.SYNC_PULL_DAILY_BUDGET_MB);
  // Blocks count only while a budget is set, so unsetting it lifts them at once.
  if (kind === 'pull' && budgetMb > 0) {
    let until = blockedUntil.get(userId);
    if (until === undefined || until <= Date.now()) {
      blockedUntil.delete(userId);
      // Absent or expired here, the account may still be blocked by another isolate.
      until = await sharedBlockUntil(blockKey(userId, budgetMb));
    }
    // Read after the lookup, which can end past the block's midnight.
    const now = Date.now();
    if (until !== undefined && until > now) {
      blockedUntil.set(userId, until);
      return refuse(env, userId, 'budget', Math.ceil((until - now) / 1000));
    }
  }
  const limiter = kind === 'mcp' ? env.MCP_RATE_LIMITER : env.SYNC_RATE_LIMITER;
  if (limiter) {
    const { success } = await limiter.limit({ key: userId });
    if (!success) {
      return refuse(env, userId, kind === 'mcp' ? 'mcp' : 'burst', BURST_RETRY_AFTER_S);
    }
  }
  return null;
};

/** Charges a served pull body (its UTF-8 bytes) to the account's daily budget. */
export const chargeSyncPull = async (userId: string, bytes: number): Promise<void> => {
  if (bytes < SYNC_PULL_CHARGE_MIN_BYTES) return;
  const env = getEnv();
  const budgetMb = Number(env.SYNC_PULL_DAILY_BUDGET_MB);
  if (!(budgetMb > 0)) return;
  // The total is for the day the charge started, so the block ends with that day.
  const chargedAt = Date.now();
  const totalKb = await UsageStatsManager.trackUsage(userId, USAGE_TYPE, Math.ceil(bytes / 1024));
  if (totalKb > budgetMb * 1024) {
    // A late answer from the previous day never shortens a newer day's block.
    const until = nextUtcMidnight(chargedAt);
    if ((blockedUntil.get(userId) ?? 0) < until) {
      blockedUntil.set(userId, until);
      const ttlS = Math.ceil((until - Date.now()) / 1000);
      if (ttlS > 0) {
        await sharedCache()
          ?.put(
            blockKey(userId, budgetMb),
            new Response(String(until), { headers: { 'Cache-Control': `max-age=${ttlS}` } }),
          )
          .catch(() => undefined);
      }
    }
    env.SYNC_THROTTLE_AE?.writeDataPoint({
      indexes: [userId],
      blobs: ['over_budget'],
      doubles: [totalKb],
    });
  }
};
