import {
  acceptInvite,
  declineInvite,
  handleGroupRequest,
  previewInvite,
} from '@/libs/readingGroupServer';

interface RouteParams {
  params: Promise<{ token: string }>;
}

// GET /api/groups/invites/[token] — what the invite is for, before joining.
export async function GET(request: Request, { params }: RouteParams) {
  const { token } = await params;
  return handleGroupRequest(request, (db, caller) => previewInvite(db, caller, token));
}

// POST /api/groups/invites/[token] — join the group.
export async function POST(request: Request, { params }: RouteParams) {
  const { token } = await params;
  return handleGroupRequest(request, (db, caller) => acceptInvite(db, caller, token));
}

// DELETE /api/groups/invites/[token] — the invited account turns it down.
export async function DELETE(request: Request, { params }: RouteParams) {
  const { token } = await params;
  return handleGroupRequest(request, (db, caller) => declineInvite(db, caller, token));
}
