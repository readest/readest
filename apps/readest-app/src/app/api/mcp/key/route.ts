import { NextResponse } from 'next/server';
import { validateUserAndToken } from '@/utils/access';
import { createSupabaseAdminClient } from '@/utils/supabase';
import { createMCPKey, hashMCPKey } from '@/libs/mcp';

// The account's MCP key, managed from Settings with the user's own sign-in. A
// key opens /api/mcp only: it is not a session, so it can't manage keys.

const getUserId = async (request: Request) => {
  const { user, token } = await validateUserAndToken(request.headers.get('authorization'));
  return user && token ? user.id : null;
};

const unauthenticated = () => NextResponse.json({ error: 'Not authenticated' }, { status: 401 });

const failed = (error: unknown) => {
  console.error('MCP key request failed:', error);
  return NextResponse.json({ error: 'Something went wrong' }, { status: 500 });
};

// GET /api/mcp/key: when the key was made, or null without one.
export async function GET(request: Request) {
  const userId = await getUserId(request);
  if (!userId) return unauthenticated();
  const { data, error } = await createSupabaseAdminClient()
    .from('mcp_keys')
    .select('created_at')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) return failed(error);
  return NextResponse.json({ created_at: data?.created_at ?? null });
}

// POST /api/mcp/key: makes a key, which stops the previous one. Only this
// answer carries it.
export async function POST(request: Request) {
  const userId = await getUserId(request);
  if (!userId) return unauthenticated();
  const key = createMCPKey();
  const created_at = new Date().toISOString();
  const { error } = await createSupabaseAdminClient()
    .from('mcp_keys')
    .upsert({ user_id: userId, key_hash: await hashMCPKey(key), created_at });
  if (error) return failed(error);
  return NextResponse.json({ key, created_at });
}

// DELETE /api/mcp/key: cuts off every app that uses the key.
export async function DELETE(request: Request) {
  const userId = await getUserId(request);
  if (!userId) return unauthenticated();
  const { error } = await createSupabaseAdminClient()
    .from('mcp_keys')
    .delete()
    .eq('user_id', userId);
  if (error) return failed(error);
  return NextResponse.json({ created_at: null });
}
