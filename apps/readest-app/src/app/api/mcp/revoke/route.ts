import { createSupabaseAdminClient } from '@/utils/supabase';
import { authenticateClient, oauthError, revokeToken } from '@/libs/mcpOAuth';

// POST /api/mcp/revoke: the user disconnected Readest in the AI app (RFC 7009).
export async function POST(request: Request) {
  const supabase = createSupabaseAdminClient();
  const form = new URLSearchParams(await request.text());
  const client = await authenticateClient(request, form, supabase);
  if (!client) return oauthError('invalid_client', 401, { 'WWW-Authenticate': 'Basic' });
  await revokeToken(supabase, client, form.get('token') ?? '');
  return new Response(null, { status: 200 });
}
