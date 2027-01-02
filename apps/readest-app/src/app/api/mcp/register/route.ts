import { z } from 'zod';
import { createSupabaseAdminClient } from '@/utils/supabase';
import { newSecret, sha256Hex } from '@/libs/crosspoint';
import { isRedirectAllowed, MCP_SCOPE, oauthError } from '@/libs/mcpOAuth';

const UNUSED_MS = 7 * 24 * 60 * 60 * 1000;

const metadataSchema = z.object({
  redirect_uris: z.array(z.string().max(1000).refine(isRedirectAllowed)).min(1).max(10),
  client_name: z.string().trim().min(1).max(100).optional(),
  token_endpoint_auth_method: z
    .enum(['none', 'client_secret_post', 'client_secret_basic'])
    .default('client_secret_basic'),
});

// POST /api/mcp/register: an AI app introduces itself before it sends its first
// user to sign in (RFC 7591). Anyone can, under any name: what protects a user
// is the consent page, which shows where the app's answers go.
export async function POST(request: Request) {
  const metadata = metadataSchema.safeParse(await request.json().catch(() => null));
  if (!metadata.success) {
    const isRedirect = metadata.error.issues.some(({ path }) => path[0] === 'redirect_uris');
    return oauthError(isRedirect ? 'invalid_redirect_uri' : 'invalid_client_metadata');
  }
  const { redirect_uris, token_endpoint_auth_method } = metadata.data;
  const client_name = metadata.data.client_name ?? new URL(redirect_uris[0]!).host;

  const supabase = createSupabaseAdminClient();
  const now = Date.now();
  await supabase
    .from('mcp_clients')
    .delete()
    .eq('used', false)
    .lt('created_at', new Date(now - UNUSED_MS).toISOString());

  const client_id = crypto.randomUUID();
  const client_secret = token_endpoint_auth_method === 'none' ? null : newSecret();
  const { error } = await supabase.from('mcp_clients').insert({
    id: client_id,
    secret_hash: client_secret && (await sha256Hex(client_secret)),
    name: client_name,
    redirect_uris,
    used: false,
  });
  if (error) throw error;

  return Response.json(
    {
      client_id,
      client_id_issued_at: Math.floor(now / 1000),
      ...(client_secret ? { client_secret, client_secret_expires_at: 0 } : {}),
      client_name,
      redirect_uris,
      token_endpoint_auth_method,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      scope: MCP_SCOPE,
    },
    { status: 201, headers: { 'Cache-Control': 'no-store' } },
  );
}
