import { createSupabaseAdminClient } from '@/utils/supabase';
import { authenticateClient, oauthError, refreshTokens, tradeCode } from '@/libs/mcpOAuth';

// POST /api/mcp/token: an AI app trades the code from /authorize, or later its
// refresh token, for an access token to /api/mcp.
export async function POST(request: Request) {
  const supabase = createSupabaseAdminClient();
  const form = new URLSearchParams(await request.text());
  const client = await authenticateClient(request, form, supabase);
  if (!client) return oauthError('invalid_client', 401, { 'WWW-Authenticate': 'Basic' });

  const grants = { authorization_code: tradeCode, refresh_token: refreshTokens };
  const grantType = form.get('grant_type') ?? '';
  if (!Object.hasOwn(grants, grantType)) return oauthError('unsupported_grant_type');
  const tokens = await grants[grantType as keyof typeof grants](supabase, client, form);
  if (!tokens) return oauthError('invalid_grant');
  return Response.json(tokens, { headers: { 'Cache-Control': 'no-store' } });
}
