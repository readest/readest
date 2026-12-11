import type { BookNote } from './book';

export type ReadingGroupRole = 'owner' | 'member';

export interface ReadingGroupMember {
  userId: string;
  displayName: string;
  role: ReadingGroupRole;
  joinedAt: string;
}

export interface ReadingGroupBook {
  bookHash: string;
  title: string;
  author: string | null;
  addedBy: string | null;
  addedAt: string;
}

export interface ReadingGroupInvite {
  id: string;
  token: string;
  url: string;
  /** Set for an invite addressed to one account; null for a link anyone can open. */
  email: string | null;
  expiresAt: string;
  createdAt: string;
}

export interface ReadingGroup {
  id: string;
  name: string;
  ownerId: string;
  /** The caller's role in the group. */
  role: ReadingGroupRole;
  createdAt: string;
  members: ReadingGroupMember[];
  books: ReadingGroupBook[];
  /** Pending invites; only the owner gets them. */
  invites: ReadingGroupInvite[];
}

export interface GroupInvitePreview {
  groupId: string;
  groupName: string;
  ownerName: string | null;
  memberCount: number;
  bookTitles: string[];
  expiresAt: string;
  forEmail: boolean;
  /** False when the invite is addressed to another account's email. */
  emailMatches: boolean;
  alreadyMember: boolean;
}

export interface PendingGroupInvite {
  token: string;
  groupId: string;
  groupName: string;
  ownerName: string | null;
  expiresAt: string;
}

/** A note another member of one of the caller's groups made in the book. */
export interface SharedGroupNote extends BookNote {
  userId: string;
}

export interface GroupNotesMember {
  userId: string;
  displayName: string;
  groupIds: string[];
}

export interface GroupNotesResponse {
  groups: { id: string; name: string }[];
  members: GroupNotesMember[];
  notes: SharedGroupNote[];
}
