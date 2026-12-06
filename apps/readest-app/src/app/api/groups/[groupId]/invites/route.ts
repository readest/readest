import {
  createInvite,
  handleGroupRequest,
  readJson,
  revokeInvite,
} from '@/libs/readingGroupServer';

interface RouteParams {
  params: Promise<{ groupId: string }>;
}

// POST /api/groups/[groupId]/invites { email? } — owner-only. Without an email
// the invite is a link anyone signed in can open until it expires.
export async function POST(request: Request, { params }: RouteParams) {
  const { groupId } = await params;
  return handleGroupRequest(request, async (db, caller) =>
    createInvite(db, caller.id, groupId, (await readJson(request))['email']),
  );
}

// DELETE /api/groups/[groupId]/invites?id=<inviteId> — owner-only revoke.
export async function DELETE(request: Request, { params }: RouteParams) {
  const { groupId } = await params;
  const inviteId = new URL(request.url).searchParams.get('id') ?? '';
  return handleGroupRequest(request, (db, caller) =>
    revokeInvite(db, caller.id, groupId, inviteId),
  );
}
