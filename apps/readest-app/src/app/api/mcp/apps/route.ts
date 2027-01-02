import { NextResponse } from 'next/server';
import { validateUserAndToken } from '@/utils/access';
import { createSupabaseAdminClient } from '@/utils/supabase';

// GET /api/mcp/apps: the AI apps the user connected by signing in.
export async function GET(request: Request) {
  const { user, token } = await validateUserAndToken(request.headers.get('authorization'));
  if (!user || !token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  const { data, error } = await createSupabaseAdminClient()
    .from('mcp_grants')
    .select('id, redirect_uri, created_at, mcp_clients(name)')
    .eq('user_id', user.id)
    // Not the ones still signing in.
    .not('refresh_hash', 'is', null)
    .gt('expires_at', new Date().toISOString())
    .order('created_at', { ascending: false });
  if (error) throw error;
  return NextResponse.json({
    apps: data.map(({ id, redirect_uri, created_at, mcp_clients }) => ({
      id,
      name: (mcp_clients as unknown as { name: string }).name,
      host: new URL(redirect_uri).hostname,
      created_at,
    })),
  });
}
