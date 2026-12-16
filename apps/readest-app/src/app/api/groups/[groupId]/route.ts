import { deleteGroup, handleGroupRequest, readJson, renameGroup } from '@/libs/readingGroupServer';

interface RouteParams {
  params: Promise<{ groupId: string }>;
}

// PATCH /api/groups/[groupId] { name } — owner-only rename.
export async function PATCH(request: Request, { params }: RouteParams) {
  const { groupId } = await params;
  return handleGroupRequest(request, async (db, caller) =>
    renameGroup(db, caller.id, groupId, (await readJson(request))['name']),
  );
}

// DELETE /api/groups/[groupId] — owner-only; members, books and invites go with it.
export async function DELETE(request: Request, { params }: RouteParams) {
  const { groupId } = await params;
  return handleGroupRequest(request, (db, caller) => deleteGroup(db, caller.id, groupId));
}
