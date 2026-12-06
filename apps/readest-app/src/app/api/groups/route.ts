import {
  createGroup,
  handleGroupRequest,
  listGroups,
  listPendingInvites,
  readJson,
} from '@/libs/readingGroupServer';

// GET /api/groups — the caller's groups and the invites addressed to them.
export async function GET(request: Request) {
  return handleGroupRequest(request, async (db, caller) => {
    const [groups, pendingInvites] = await Promise.all([
      listGroups(db, caller.id),
      listPendingInvites(db, caller),
    ]);
    return { groups, pendingInvites };
  });
}

// POST /api/groups { name } — creates a group owned by the caller.
export async function POST(request: Request) {
  return handleGroupRequest(request, async (db, caller) =>
    createGroup(db, caller, (await readJson(request))['name']),
  );
}
