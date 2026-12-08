// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  user: { id: 'user-1' } as { id: string } | undefined,
  plan: 'free',
  week: null as { cycleStartedAt: string | null; used: number } | null,
}));

vi.mock('@/utils/access', () => ({
  validateUserAndToken: vi.fn(async () => (h.user ? { user: h.user, token: 'session' } : {})),
  getSubscriptionPlan: vi.fn(() => h.plan),
}));
vi.mock('@/libs/aiCalls', () => ({ getAICredits: vi.fn(async () => h.week) }));

import { GET } from '@/app/api/ai/credits/route';

const NOW = Date.parse('2026-12-08T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const get = () =>
  GET(
    new Request('https://web.readest.com/api/ai/credits', {
      headers: { authorization: 'Bearer session' },
    }),
  );

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  h.user = { id: 'user-1' };
  h.plan = 'free';
  h.week = null;
});
afterEach(() => vi.useRealTimers());

describe("Readest Cloud AI: this week's credits", () => {
  it('answers only a signed-in reader', async () => {
    h.user = undefined;
    const res = await get();
    expect(res.status).toBe(403);
  });

  it('has nothing used and no end before the first request', async () => {
    expect(await (await get()).json()).toEqual({ used: 0, total: 10, resetIn: null });
  });

  // How long, not when: the device's clock may differ from the server's.
  it('reports the credits used and how long the week has left, of the 7 days', async () => {
    h.week = { cycleStartedAt: new Date(NOW - 2 * DAY).toISOString(), used: 6.4321 };
    expect(await (await get()).json()).toEqual({ used: 6.4321, total: 10, resetIn: 5 * DAY });
  });

  it('starts again once the week is over, until the next request begins one', async () => {
    h.week = { cycleStartedAt: new Date(NOW - 8 * DAY).toISOString(), used: 10.0377 };
    expect(await (await get()).json()).toEqual({ used: 0, total: 10, resetIn: null });
  });

  it.each([
    ['plus', 100],
    ['pro', 500],
    ['purchase', 10],
  ])("gives a %s reader their plan's %i credits", async (plan, total) => {
    h.plan = plan;
    expect((await (await get()).json()).total).toBe(total);
  });
});
