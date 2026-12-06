import { getAPIBaseUrl } from '@/services/environment';
import { getAccessToken } from '@/utils/access';
import type {
  GroupInvitePreview,
  GroupNotesResponse,
  PendingGroupInvite,
  ReadingGroup,
  ReadingGroupInvite,
} from '@/types/readingGroup';

export class GroupApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string | undefined,
    message: string,
  ) {
    super(message);
    this.name = 'GroupApiError';
  }
}

const request = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
  // Not fetchWithAuth: it throws away the error code the UI explains.
  const token = await getAccessToken();
  if (!token) throw new GroupApiError(401, 'not_authenticated', 'Not authenticated');
  const response = await fetch(`${getAPIBaseUrl()}/groups${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
  if (!response.ok) {
    let code: string | undefined;
    let message = response.statusText || 'Request failed';
    try {
      const body = (await response.json()) as { error?: string; code?: string };
      if (body?.error) message = body.error;
      code = body?.code;
    } catch {
      // Not JSON; keep the status text.
    }
    throw new GroupApiError(response.status, code, message);
  }
  return (await response.json()) as T;
};

const enc = encodeURIComponent;

export const listGroups = () =>
  request<{ groups: ReadingGroup[]; pendingInvites: PendingGroupInvite[] }>('');

export const createGroup = (name: string) =>
  request<{ id: string }>('', { method: 'POST', body: JSON.stringify({ name }) });

export const renameGroup = (groupId: string, name: string) =>
  request(`/${enc(groupId)}`, { method: 'PATCH', body: JSON.stringify({ name }) });

export const deleteGroup = (groupId: string) => request(`/${enc(groupId)}`, { method: 'DELETE' });

export const addGroupBook = (
  groupId: string,
  book: { bookHash: string; title: string; author?: string | null },
) => request(`/${enc(groupId)}/books`, { method: 'POST', body: JSON.stringify(book) });

export const removeGroupBook = (groupId: string, bookHash: string) =>
  request(`/${enc(groupId)}/books?book=${enc(bookHash)}`, { method: 'DELETE' });

export const removeGroupMember = (groupId: string, userId: string) =>
  request(`/${enc(groupId)}/members/${enc(userId)}`, { method: 'DELETE' });

export const createGroupInvite = (groupId: string, email?: string) =>
  request<ReadingGroupInvite>(`/${enc(groupId)}/invites`, {
    method: 'POST',
    body: JSON.stringify(email ? { email } : {}),
  });

export const revokeGroupInvite = (groupId: string, inviteId: string) =>
  request(`/${enc(groupId)}/invites?id=${enc(inviteId)}`, { method: 'DELETE' });

export const previewGroupInvite = (token: string) =>
  request<GroupInvitePreview>(`/invites/${enc(token)}`);

export const acceptGroupInvite = (token: string) =>
  request<{ groupId: string }>(`/invites/${enc(token)}`, { method: 'POST' });

export const declineGroupInvite = (token: string) =>
  request(`/invites/${enc(token)}`, { method: 'DELETE' });

export const getGroupNotes = (bookHash: string) =>
  request<GroupNotesResponse>(`/notes?book=${enc(bookHash)}`);

/** The invite token in a pasted invite link, or the token pasted on its own. */
export const extractInviteToken = (input: string): string | null => {
  const match = input.trim().match(/(?:^|\/)([A-Za-z0-9]{22})\/?(?:[?#].*)?$/);
  return match?.[1] ?? null;
};
