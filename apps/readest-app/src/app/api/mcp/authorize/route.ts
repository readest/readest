import { NextResponse } from 'next/server';
import { validateUserAndToken } from '@/utils/access';
import { createSupabaseAdminClient } from '@/utils/supabase';
import { createGrant, readAuthorizationRequest } from '@/libs/mcpOAuth';

// What the /authorize page asks about the authorization request in its URL,
// which it passes on as it is.

const unknownApp = () => NextResponse.json({ error: 'Unknown app' }, { status: 400 });

// GET /api/mcp/authorize: who is asking, for the user to decide. A `problem`
// also waits for the user: anyone can register an address, and a link to
// Readest must not lead there by itself.
export async function GET(request: Request) {
  const asked = await readAuthorizationRequest(request, createSupabaseAdminClient());
  if (!asked) return unknownApp();
  const { name, host, path, local, problem, redirect } = asked;
  const cancel = redirect({ error: problem ?? 'access_denied' });
  return NextResponse.json({ name, host, path, local, problem, cancel });
}

// POST /api/mcp/authorize: the signed-in user allows it. The page goes on to `redirect`.
export async function POST(request: Request) {
  const { user, token } = await validateUserAndToken(request.headers.get('authorization'));
  if (!user || !token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  const supabase = createSupabaseAdminClient();
  const asked = await readAuthorizationRequest(request, supabase);
  if (!asked) return unknownApp();
  const { problem, redirect } = asked;
  return NextResponse.json({
    redirect: redirect(
      problem ? { error: problem } : { code: await createGrant(supabase, user.id, asked) },
    ),
  });
}
