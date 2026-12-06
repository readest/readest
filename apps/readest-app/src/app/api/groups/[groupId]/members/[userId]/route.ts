import { handleGroupRequest, removeMember } from '@/libs/readingGroupServer';

interface RouteParams {
  params: Promise<{ groupId: string; userId: string }>;
}

// DELETE /api/groups/[groupId]/members/[userId] — leave (own id) or, for the
// owner, remove a member.
export async function DELETE(request: Request, { params }: RouteParams) {
  const { groupId, userId } = await params;
  return handleGroupRequest(request, (db, caller) => removeMember(db, caller.id, groupId, userId));
}
