import { NextResponse } from 'next/server';
import { validateUserAndToken } from '@/utils/access';
import { createSupabaseAdminClient } from '@/utils/supabase';
import { isUuid } from '@/libs/crosspoint';

// DELETE /api/mcp/apps/:id: cuts off an AI app the user connected.
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { user, token } = await validateUserAndToken(request.headers.get('authorization'));
  if (!user || !token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: 'Invalid app id' }, { status: 400 });
  const { error } = await createSupabaseAdminClient()
    .from('mcp_grants')
    .delete()
    .eq('id', id)
    .eq('user_id', user.id);
  if (error) throw error;
  return NextResponse.json({ disconnected: true });
}
