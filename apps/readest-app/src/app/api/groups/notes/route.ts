import { getGroupNotes, handleGroupRequest } from '@/libs/readingGroupServer';

// GET /api/groups/notes?book=<hash> — what the caller's fellow members
// highlighted in the book, across the caller's groups that read it.
export async function GET(request: Request) {
  const bookHash = new URL(request.url).searchParams.get('book') ?? '';
  return handleGroupRequest(request, (db, caller) => getGroupNotes(db, caller.id, bookHash));
}
