import { NextResponse } from 'next/server';
import { getAICredits } from '@/libs/aiCalls';
import { WEEKLY_AI_CREDITS } from '@/services/constants';
import { getSubscriptionPlan, validateUserAndToken } from '@/utils/access';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

// This week's Readest Cloud AI credits: what the reader used of their plan's
// allowance, and when the week ends. A week begins at the first request after
// the last one ended, so between weeks nothing is used and nothing ends.
export async function GET(request: Request): Promise<Response> {
  const { user, token } = await validateUserAndToken(request.headers.get('authorization'));
  if (!user || !token) return NextResponse.json({ error: 'NOT_AUTHENTICATED' }, { status: 403 });
  const total = WEEKLY_AI_CREDITS[getSubscriptionPlan(token)] ?? WEEKLY_AI_CREDITS.free;
  const week = await getAICredits(user.id);
  const resetAt = week?.cycleStartedAt ? Date.parse(week.cycleStartedAt) + WEEK_MS : null;
  if (!week || resetAt === null || resetAt <= Date.now()) {
    return NextResponse.json({ used: 0, total, resetAt: null });
  }
  return NextResponse.json({ used: week.used, total, resetAt });
}
