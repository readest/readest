import { NextResponse } from 'next/server';
import { getAICredits } from '@/libs/aiCalls';
import { WEEKLY_AI_CREDITS } from '@/services/constants';
import { getSubscriptionPlan, validateUserAndToken } from '@/utils/access';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

// This week's Readest Cloud AI credits: what the reader used of their plan's
// allowance, and how long the week has left (how long, not when: the device's
// clock may differ from the server's). A week begins at the first request
// after the last one ended, so between weeks nothing is used and nothing ends.
export async function GET(request: Request): Promise<Response> {
  const { user, token } = await validateUserAndToken(request.headers.get('authorization'));
  if (!user || !token) return NextResponse.json({ error: 'NOT_AUTHENTICATED' }, { status: 403 });
  const total = WEEKLY_AI_CREDITS[getSubscriptionPlan(token)] ?? WEEKLY_AI_CREDITS.free;
  const week = await getAICredits(user.id);
  const resetIn = week?.cycleStartedAt ? Date.parse(week.cycleStartedAt) + WEEK_MS - Date.now() : 0;
  if (!week || resetIn <= 0) return NextResponse.json({ used: 0, total, resetIn: null });
  return NextResponse.json({ used: week.used, total, resetIn });
}
