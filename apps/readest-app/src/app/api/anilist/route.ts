import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * Whether Readest may use AniList. Every version of the app asks before it
 * sends AniList anything, so setting `ANILIST_DISABLED` to "true" stops it
 * everywhere within the hour. As a secret (`wrangler secret put
 * ANILIST_DISABLED`) it works at once and survives deploys.
 */
export const GET = () => NextResponse.json({ enabled: process.env['ANILIST_DISABLED'] !== 'true' });
