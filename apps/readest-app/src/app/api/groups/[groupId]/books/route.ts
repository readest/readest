import {
  addGroupBook,
  handleGroupRequest,
  readJson,
  removeGroupBook,
} from '@/libs/readingGroupServer';

interface RouteParams {
  params: Promise<{ groupId: string }>;
}

// POST /api/groups/[groupId]/books { bookHash, title, author } — any member.
export async function POST(request: Request, { params }: RouteParams) {
  const { groupId } = await params;
  return handleGroupRequest(request, async (db, caller) =>
    addGroupBook(db, caller.id, groupId, await readJson(request)),
  );
}

// DELETE /api/groups/[groupId]/books?book=<hash> — the owner or whoever added it.
export async function DELETE(request: Request, { params }: RouteParams) {
  const { groupId } = await params;
  const bookHash = new URL(request.url).searchParams.get('book') ?? '';
  return handleGroupRequest(request, (db, caller) =>
    removeGroupBook(db, caller.id, groupId, bookHash),
  );
}
