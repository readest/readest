import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createSupabaseAdminClient } from '@/utils/supabase';
import { validateUserAndToken } from '@/utils/access';
import { generateShareToken, hashShareToken, isValidShareToken } from '@/libs/shareServer';
import { transformBookNoteFromDB } from '@/utils/transform';
import type { DBBookNote } from '@/types/records';
import type {
  GroupInvitePreview,
  GroupNotesResponse,
  PendingGroupInvite,
  ReadingGroup,
  ReadingGroupInvite,
  ReadingGroupRole,
  SharedGroupNote,
} from '@/types/readingGroup';
import {
  GROUP_INVITE_BASE_URL,
  GROUP_INVITE_EXPIRATION_DAYS,
  GROUP_MAX_BOOKS,
  GROUP_MAX_MEMBERS,
  GROUP_MAX_PENDING_INVITES,
  GROUP_MAX_PER_USER,
  GROUP_NAME_MAX_LENGTH,
} from '@/services/constants';

// Every function here runs with the service role, which bypasses RLS: each one
// checks the caller's membership itself before it reads or writes a group.

type Db = SupabaseClient;

export interface GroupCaller {
  id: string;
  email?: string;
}

export class GroupError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'GroupError';
  }
}

const fail = (status: number, code: string, message: string): never => {
  throw new GroupError(status, code, message);
};

const check = <T>(result: { data: T; error: { message: string } | null }, what: string): T => {
  if (result.error) {
    console.error(`reading groups: ${what} failed:`, result.error);
    fail(500, 'db_error', `Could not ${what}`);
  }
  return result.data;
};

// PostgREST cuts a response at Supabase's db-max-rows (1000) without an error,
// so a read that can pass it goes page by page. The query must order by a
// unique key, or pages can overlap or skip rows.
const DB_PAGE = 1000;
const readAll = async <T>(
  page: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  what: string,
  max = Number.POSITIVE_INFINITY,
): Promise<T[]> => {
  const rows: T[] = [];
  for (let from = 0; rows.length < max; from += DB_PAGE) {
    const to = Math.min(from + DB_PAGE, max) - 1;
    const data = check(await page(from, to), what) ?? [];
    rows.push(...data);
    if (data.length < to - from + 1) break;
  }
  return rows;
};

// Shared highlights are the ones drawn in the text. Bookmarks, the notebook
// document and handwriting stay with their author.
const SHARED_NOTE_TYPES = ['annotation', 'excerpt'];
const MAX_SHARED_NOTES = 5000;
const DISPLAY_NAME_MAX_LENGTH = 60;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const inviteUrl = (token: string) => `${GROUP_INVITE_BASE_URL}/${token}`;

export const trimText = (value: unknown, max: number): string | null => {
  if (typeof value !== 'string') return null;
  // Control characters end up in UI text and, for titles, in file names.
  const trimmed = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!trimmed) return null;
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
};

export const normalizeEmail = (value: unknown): string | null => {
  const email = trimText(value, 320)?.toLowerCase() ?? null;
  return email && EMAIL_REGEX.test(email) ? email : null;
};

export const parseGroupName = (value: unknown): string => {
  const name = trimText(value, GROUP_NAME_MAX_LENGTH);
  return name ?? fail(400, 'invalid_name', 'Missing or invalid group name');
};

/**
 * The name other members see: the one on the account, else the part of the
 * email before the @. Snapshotted when the member joins.
 */
export const resolveDisplayName = async (db: Db, caller: GroupCaller): Promise<string> => {
  let name: string | null = null;
  try {
    const { data } = await db.auth.admin.getUserById(caller.id);
    const meta = (data?.user?.user_metadata ?? {}) as Record<string, unknown>;
    name =
      trimText(meta['full_name'], DISPLAY_NAME_MAX_LENGTH) ??
      trimText(meta['name'], DISPLAY_NAME_MAX_LENGTH) ??
      trimText(meta['user_name'], DISPLAY_NAME_MAX_LENGTH);
  } catch {
    // Fall back to the email below.
  }
  const email = caller.email ?? '';
  return name ?? trimText(email.split('@')[0], DISPLAY_NAME_MAX_LENGTH) ?? 'Reader';
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const getMemberRole = async (
  db: Db,
  groupId: string,
  userId: string,
): Promise<ReadingGroupRole | null> => {
  // A malformed id is a group no one is in, not a database error.
  if (!UUID_REGEX.test(groupId)) return null;
  const row = check(
    await db
      .from('reading_group_members')
      .select('role')
      .eq('group_id', groupId)
      .eq('user_id', userId)
      .maybeSingle(),
    'look up membership',
  ) as { role: ReadingGroupRole } | null;
  return row?.role ?? null;
};

// A group the caller is not in answers like one that doesn't exist, so ids
// can't be probed.
const requireMember = async (db: Db, groupId: string, userId: string) => {
  const role = await getMemberRole(db, groupId, userId);
  return role ?? fail(404, 'not_found', 'Group not found');
};

const requireOwner = async (db: Db, groupId: string, userId: string) => {
  const role = await requireMember(db, groupId, userId);
  if (role !== 'owner') fail(403, 'not_owner', 'Only the group owner can do this');
};

interface GroupRow {
  id: string;
  name: string;
  owner_id: string;
  created_at: string;
}
interface MemberRow {
  group_id: string;
  user_id: string;
  role: ReadingGroupRole;
  display_name: string;
  joined_at: string;
}
interface BookRow {
  group_id: string;
  book_hash: string;
  title: string;
  author: string | null;
  added_by: string | null;
  added_at: string;
}
interface InviteRow {
  id: string;
  group_id: string;
  token: string;
  token_hash?: string;
  email: string | null;
  created_by?: string;
  expires_at: string;
  revoked_at?: string | null;
  accepted_by?: string | null;
  accepted_at?: string | null;
  created_at: string;
}

const toInvite = (row: InviteRow): ReadingGroupInvite => ({
  id: row.id,
  token: row.token,
  url: inviteUrl(row.token),
  email: row.email,
  expiresAt: row.expires_at,
  createdAt: row.created_at,
});

export const listGroups = async (db: Db, userId: string): Promise<ReadingGroup[]> => {
  const memberships = check(
    await db.from('reading_group_members').select('group_id, role').eq('user_id', userId),
    'list memberships',
  ) as Pick<MemberRow, 'group_id' | 'role'>[];
  if (!memberships?.length) return [];

  const ids = memberships.map((m) => m.group_id);
  const ownedIds = memberships.filter((m) => m.role === 'owner').map((m) => m.group_id);

  const [groupsRes, members, books, invites] = await Promise.all([
    db.from('reading_groups').select('id, name, owner_id, created_at').in('id', ids),
    readAll<MemberRow>(
      (from, to) =>
        db
          .from('reading_group_members')
          .select('group_id, user_id, role, display_name, joined_at')
          .in('group_id', ids)
          .order('joined_at', { ascending: true })
          .order('group_id')
          .order('user_id')
          .range(from, to),
      'list members',
    ),
    readAll<BookRow>(
      (from, to) =>
        db
          .from('reading_group_books')
          .select('group_id, book_hash, title, author, added_by, added_at')
          .in('group_id', ids)
          .order('added_at', { ascending: false })
          .order('group_id')
          .order('book_hash')
          .range(from, to),
      'list books',
    ),
    ownedIds.length
      ? readAll<InviteRow>(
          (from, to) =>
            db
              .from('reading_group_invites')
              .select('id, group_id, token, email, expires_at, created_at')
              .in('group_id', ownedIds)
              .is('revoked_at', null)
              .is('accepted_at', null)
              .gt('expires_at', new Date().toISOString())
              .order('created_at', { ascending: false })
              .order('id')
              .range(from, to),
          'list invites',
        )
      : Promise.resolve([] as InviteRow[]),
  ]);
  const groups = check(groupsRes, 'list groups') as GroupRow[];

  const roleOf = new Map(memberships.map((m) => [m.group_id, m.role]));
  return (groups ?? [])
    .map((g) => {
      const role = roleOf.get(g.id)!;
      return {
        id: g.id,
        name: g.name,
        ownerId: g.owner_id,
        role,
        createdAt: g.created_at,
        members: (members ?? [])
          .filter((m) => m.group_id === g.id)
          .map((m) => ({
            userId: m.user_id,
            displayName: m.display_name,
            role: m.role,
            joinedAt: m.joined_at,
          })),
        books: (books ?? [])
          .filter((b) => b.group_id === g.id)
          .map((b) => ({
            bookHash: b.book_hash,
            title: b.title,
            author: b.author,
            addedBy: b.added_by,
            addedAt: b.added_at,
          })),
        invites:
          role === 'owner' ? (invites ?? []).filter((i) => i.group_id === g.id).map(toInvite) : [],
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
};

export const createGroup = async (
  db: Db,
  caller: GroupCaller,
  rawName: unknown,
): Promise<{ id: string }> => {
  const name = parseGroupName(rawName);

  const { count, error: countError } = await db
    .from('reading_group_members')
    .select('group_id', { count: 'exact', head: true })
    .eq('user_id', caller.id);
  if (countError) fail(500, 'db_error', 'Could not count groups');
  if ((count ?? 0) >= GROUP_MAX_PER_USER) {
    fail(409, 'group_limit', `You can be in at most ${GROUP_MAX_PER_USER} groups`);
  }

  const group = check(
    await db.from('reading_groups').insert({ name, owner_id: caller.id }).select('id').single(),
    'create group',
  ) as { id: string };

  const displayName = await resolveDisplayName(db, caller);
  const { error } = await db.from('reading_group_members').insert({
    group_id: group.id,
    user_id: caller.id,
    role: 'owner',
    display_name: displayName,
  });
  if (error) {
    // A group without its owner can never be reached or cleaned up.
    await db.from('reading_groups').delete().eq('id', group.id);
    fail(500, 'db_error', 'Could not create group');
  }
  return { id: group.id };
};

export const renameGroup = async (db: Db, userId: string, groupId: string, rawName: unknown) => {
  const name = parseGroupName(rawName);
  await requireOwner(db, groupId, userId);
  check(
    await db
      .from('reading_groups')
      .update({ name, updated_at: new Date().toISOString() })
      .eq('id', groupId),
    'rename group',
  );
};

export const deleteGroup = async (db: Db, userId: string, groupId: string) => {
  await requireOwner(db, groupId, userId);
  // Members, books and invites go with it (ON DELETE CASCADE).
  check(await db.from('reading_groups').delete().eq('id', groupId), 'delete group');
};

export const addGroupBook = async (
  db: Db,
  userId: string,
  groupId: string,
  input: { bookHash?: unknown; title?: unknown; author?: unknown },
) => {
  const bookHash = trimText(input.bookHash, 64);
  if (!bookHash || !/^[a-zA-Z0-9]+$/.test(bookHash)) {
    fail(400, 'invalid_book', 'Missing or invalid bookHash');
  }
  const title = trimText(input.title, 512) ?? fail(400, 'invalid_title', 'Missing book title');
  const author = trimText(input.author, 256);
  await requireMember(db, groupId, userId);

  // Adding a book the group already reads is a no-op, not an error, even at the limit.
  const known = check(
    await db
      .from('reading_group_books')
      .select('book_hash')
      .eq('group_id', groupId)
      .eq('book_hash', bookHash)
      .maybeSingle(),
    'look up book',
  );
  if (known) return;

  const { count, error: countError } = await db
    .from('reading_group_books')
    .select('book_hash', { count: 'exact', head: true })
    .eq('group_id', groupId);
  if (countError) fail(500, 'db_error', 'Could not count books');
  if ((count ?? 0) >= GROUP_MAX_BOOKS) {
    fail(409, 'book_limit', `A group can read at most ${GROUP_MAX_BOOKS} books`);
  }

  // A concurrent add of the same book is a no-op too.
  check(
    await db
      .from('reading_group_books')
      .upsert(
        { group_id: groupId, book_hash: bookHash, title, author, added_by: userId },
        { onConflict: 'group_id,book_hash', ignoreDuplicates: true },
      ),
    'add book',
  );
};

export const removeGroupBook = async (
  db: Db,
  userId: string,
  groupId: string,
  bookHash: string,
) => {
  const role = await requireMember(db, groupId, userId);
  const book = check(
    await db
      .from('reading_group_books')
      .select('added_by')
      .eq('group_id', groupId)
      .eq('book_hash', bookHash)
      .maybeSingle(),
    'look up book',
  ) as { added_by: string | null } | null;
  if (!book) fail(404, 'not_found', 'Book not in group');
  if (role !== 'owner' && book!.added_by !== userId) {
    fail(403, 'not_allowed', 'Only the owner or whoever added the book can remove it');
  }
  check(
    await db.from('reading_group_books').delete().eq('group_id', groupId).eq('book_hash', bookHash),
    'remove book',
  );
};

export const removeMember = async (
  db: Db,
  actorId: string,
  groupId: string,
  targetUserId: string,
) => {
  const actorRole = await requireMember(db, groupId, actorId);
  const targetRole = await getMemberRole(db, groupId, targetUserId);
  if (!targetRole) fail(404, 'not_found', 'Member not found');
  if (targetRole === 'owner') {
    fail(400, 'owner_cannot_leave', 'The owner cannot leave; delete the group instead');
  }
  if (actorId !== targetUserId && actorRole !== 'owner') {
    fail(403, 'not_owner', 'Only the group owner can remove members');
  }
  check(
    await db
      .from('reading_group_members')
      .delete()
      .eq('group_id', groupId)
      .eq('user_id', targetUserId),
    'remove member',
  );
};

export const createInvite = async (
  db: Db,
  userId: string,
  groupId: string,
  rawEmail?: unknown,
): Promise<ReadingGroupInvite> => {
  let email: string | null = null;
  if (rawEmail !== undefined && rawEmail !== null && rawEmail !== '') {
    email = normalizeEmail(rawEmail) ?? fail(400, 'invalid_email', 'Invalid email address');
  }
  await requireOwner(db, groupId, userId);

  const { count, error: countError } = await db
    .from('reading_group_invites')
    .select('id', { count: 'exact', head: true })
    .eq('group_id', groupId)
    .is('revoked_at', null)
    .is('accepted_at', null)
    .gt('expires_at', new Date().toISOString());
  if (countError) fail(500, 'db_error', 'Could not count invites');
  if ((count ?? 0) >= GROUP_MAX_PENDING_INVITES) {
    fail(409, 'invite_limit', 'Too many pending invites; revoke some first');
  }

  const { raw, hash } = await generateShareToken();
  const expiresAt = new Date(Date.now() + GROUP_INVITE_EXPIRATION_DAYS * 86_400_000).toISOString();
  const row = check(
    await db
      .from('reading_group_invites')
      .insert({
        group_id: groupId,
        token_hash: hash,
        token: raw,
        email,
        created_by: userId,
        expires_at: expiresAt,
      })
      .select('id, group_id, token, email, expires_at, created_at')
      .single(),
    'create invite',
  ) as InviteRow;
  return toInvite(row);
};

export const revokeInvite = async (db: Db, userId: string, groupId: string, inviteId: string) => {
  await requireOwner(db, groupId, userId);
  if (!UUID_REGEX.test(inviteId)) fail(404, 'not_found', 'Invite not found');
  check(
    await db
      .from('reading_group_invites')
      .update({ revoked_at: new Date().toISOString() })
      .eq('id', inviteId)
      .eq('group_id', groupId),
    'revoke invite',
  );
};

const resolveInvite = async (db: Db, rawToken: string): Promise<InviteRow> => {
  if (!isValidShareToken(rawToken)) fail(400, 'invalid_token', 'Invalid invite');
  const row = check(
    await db
      .from('reading_group_invites')
      .select(
        'id, group_id, token, email, created_by, expires_at, revoked_at, accepted_by, accepted_at, created_at',
      )
      .eq('token_hash', await hashShareToken(rawToken))
      .maybeSingle(),
    'look up invite',
  ) as InviteRow | null;
  if (!row) return fail(404, 'not_found', 'Invite not found');
  if (row.revoked_at) fail(410, 'revoked', 'This invite was revoked');
  if (row.accepted_at) fail(410, 'used', 'This invite was already used');
  if (new Date(row.expires_at).getTime() < Date.now()) fail(410, 'expired', 'This invite expired');
  return row;
};

export const previewInvite = async (
  db: Db,
  caller: GroupCaller,
  rawToken: string,
): Promise<GroupInvitePreview> => {
  const invite = await resolveInvite(db, rawToken);
  const [groupRes, membersRes, booksRes] = await Promise.all([
    db.from('reading_groups').select('id, name').eq('id', invite.group_id).maybeSingle(),
    db
      .from('reading_group_members')
      .select('user_id, display_name, role')
      .eq('group_id', invite.group_id),
    db.from('reading_group_books').select('title').eq('group_id', invite.group_id),
  ]);
  const group = check(groupRes, 'look up group') as { id: string; name: string } | null;
  if (!group) fail(404, 'not_found', 'Group not found');
  const members = (check(membersRes, 'list members') ?? []) as Pick<
    MemberRow,
    'user_id' | 'display_name' | 'role'
  >[];
  const books = (check(booksRes, 'list books') ?? []) as { title: string }[];
  return {
    groupId: group!.id,
    groupName: group!.name,
    ownerName: members.find((m) => m.role === 'owner')?.display_name ?? null,
    memberCount: members.length,
    bookTitles: books.map((b) => b.title).slice(0, 10),
    expiresAt: invite.expires_at,
    forEmail: !!invite.email,
    emailMatches: !invite.email || invite.email === caller.email?.toLowerCase(),
    alreadyMember: members.some((m) => m.user_id === caller.id),
  };
};

export const acceptInvite = async (
  db: Db,
  caller: GroupCaller,
  rawToken: string,
): Promise<{ groupId: string }> => {
  const invite = await resolveInvite(db, rawToken);
  if (invite.email && invite.email !== caller.email?.toLowerCase()) {
    fail(403, 'email_mismatch', 'This invite was sent to another email address');
  }

  const markUsed = async () => {
    if (!invite.email) return;
    check(
      await db
        .from('reading_group_invites')
        .update({ accepted_by: caller.id, accepted_at: new Date().toISOString() })
        .eq('id', invite.id),
      'mark invite used',
    );
  };

  // Already in: still use up an email invite, which a failed earlier accept
  // may have left open, so it can't let the member back in after they leave.
  if (await getMemberRole(db, invite.group_id, caller.id)) {
    await markUsed();
    return { groupId: invite.group_id };
  }

  const { count: groupCount, error: groupCountError } = await db
    .from('reading_group_members')
    .select('group_id', { count: 'exact', head: true })
    .eq('user_id', caller.id);
  if (groupCountError) fail(500, 'db_error', 'Could not count groups');
  if ((groupCount ?? 0) >= GROUP_MAX_PER_USER) {
    fail(409, 'group_limit', `You can be in at most ${GROUP_MAX_PER_USER} groups`);
  }

  const { count, error: countError } = await db
    .from('reading_group_members')
    .select('user_id', { count: 'exact', head: true })
    .eq('group_id', invite.group_id);
  if (countError) fail(500, 'db_error', 'Could not count members');
  if ((count ?? 0) >= GROUP_MAX_MEMBERS) {
    fail(409, 'member_limit', `A group can have at most ${GROUP_MAX_MEMBERS} members`);
  }

  const displayName = await resolveDisplayName(db, caller);
  const { error } = await db.from('reading_group_members').insert({
    group_id: invite.group_id,
    user_id: caller.id,
    role: 'member',
    display_name: displayName,
  });
  // A concurrent accept of the same link already added the caller.
  if (error && error.code !== '23505') {
    console.error('reading groups: join failed:', error);
    fail(500, 'db_error', 'Could not join group');
  }

  await markUsed();
  return { groupId: invite.group_id };
};

/** The invitee turns down an invite addressed to their email. */
export const declineInvite = async (db: Db, caller: GroupCaller, rawToken: string) => {
  const invite = await resolveInvite(db, rawToken);
  if (!invite.email || invite.email !== caller.email?.toLowerCase()) {
    fail(403, 'email_mismatch', 'Only the invited account can decline this invite');
  }
  check(
    await db
      .from('reading_group_invites')
      .update({ revoked_at: new Date().toISOString() })
      .eq('id', invite.id),
    'decline invite',
  );
};

export const listPendingInvites = async (
  db: Db,
  caller: GroupCaller,
): Promise<PendingGroupInvite[]> => {
  const email = normalizeEmail(caller.email);
  if (!email) return [];
  const invites = (check(
    await db
      .from('reading_group_invites')
      .select('id, group_id, token, email, created_by, expires_at, created_at')
      .eq('email', email)
      .is('revoked_at', null)
      .is('accepted_at', null)
      .gt('expires_at', new Date().toISOString())
      .order('created_at', { ascending: false }),
    'list pending invites',
  ) ?? []) as InviteRow[];
  if (!invites.length) return [];

  const groupIds = [...new Set(invites.map((i) => i.group_id))];
  const [groupsRes, mineRes, ownersRes] = await Promise.all([
    db.from('reading_groups').select('id, name').in('id', groupIds),
    db
      .from('reading_group_members')
      .select('group_id')
      .eq('user_id', caller.id)
      .in('group_id', groupIds),
    db
      .from('reading_group_members')
      .select('group_id, display_name')
      .eq('role', 'owner')
      .in('group_id', groupIds),
  ]);
  const groups = (check(groupsRes, 'list groups') ?? []) as { id: string; name: string }[];
  const mine = new Set(
    ((check(mineRes, 'list memberships') ?? []) as { group_id: string }[]).map((m) => m.group_id),
  );
  const owners = (check(ownersRes, 'list owners') ?? []) as {
    group_id: string;
    display_name: string;
  }[];

  return invites
    .filter((i) => !mine.has(i.group_id))
    .map((i) => ({
      token: i.token,
      groupId: i.group_id,
      groupName: groups.find((g) => g.id === i.group_id)?.name ?? '',
      ownerName: owners.find((o) => o.group_id === i.group_id)?.display_name ?? null,
      expiresAt: i.expires_at,
    }))
    .filter((i) => i.groupName);
};

/**
 * The notes the caller's fellow members made in a book, across every group of
 * the caller's that reads it. A member in two such groups is listed once.
 */
export const getGroupNotes = async (
  db: Db,
  userId: string,
  bookHash: string,
): Promise<GroupNotesResponse> => {
  const empty: GroupNotesResponse = { groups: [], members: [], notes: [] };
  const memberships = (check(
    await db.from('reading_group_members').select('group_id').eq('user_id', userId),
    'list memberships',
  ) ?? []) as { group_id: string }[];
  if (!memberships.length) return empty;

  const readingIt = (check(
    await db
      .from('reading_group_books')
      .select('group_id')
      .eq('book_hash', bookHash)
      .in(
        'group_id',
        memberships.map((m) => m.group_id),
      ),
    'find groups reading the book',
  ) ?? []) as { group_id: string }[];
  if (!readingIt.length) return empty;
  const groupIds = readingIt.map((g) => g.group_id);

  const [groupsRes, memberRows] = await Promise.all([
    db.from('reading_groups').select('id, name').in('id', groupIds),
    readAll<Pick<MemberRow, 'group_id' | 'user_id' | 'display_name'>>(
      (from, to) =>
        db
          .from('reading_group_members')
          .select('group_id, user_id, display_name')
          .in('group_id', groupIds)
          .neq('user_id', userId)
          .order('group_id')
          .order('user_id')
          .range(from, to),
      'list members',
    ),
  ]);
  const groups = (check(groupsRes, 'list groups') ?? []) as { id: string; name: string }[];

  const members = new Map<string, { userId: string; displayName: string; groupIds: string[] }>();
  for (const m of memberRows) {
    const known = members.get(m.user_id);
    if (known) known.groupIds.push(m.group_id);
    else
      members.set(m.user_id, {
        userId: m.user_id,
        displayName: m.display_name,
        groupIds: [m.group_id],
      });
  }
  if (!members.size) return { ...empty, groups };

  // Newest first, so past the cap it's the oldest notes that are left out.
  const rows = await readAll<DBBookNote>(
    (from, to) =>
      db
        .from('book_notes')
        .select(
          'user_id, book_hash, meta_hash, id, type, cfi, xpointer0, xpointer1, page, text, style, color, note, global, private, created_at, updated_at, deleted_at',
        )
        .eq('book_hash', bookHash)
        .in('user_id', [...members.keys()])
        .in('type', SHARED_NOTE_TYPES)
        .is('deleted_at', null)
        .or('private.is.null,private.eq.false')
        .order('created_at', { ascending: false })
        .order('user_id')
        .order('id')
        .range(from, to),
    'list notes',
    MAX_SHARED_NOTES,
  );

  const notes: SharedGroupNote[] = rows
    .filter((r) => !r.private && r.cfi)
    .map((r) => ({ ...transformBookNoteFromDB(r), userId: r.user_id }));

  return { groups, members: [...members.values()], notes };
};

/**
 * Runs a group route for a signed-in caller and maps GroupError to its HTTP
 * answer, so each route is only its call into this module.
 */
export const handleGroupRequest = async (
  request: Request,
  fn: (db: Db, caller: GroupCaller) => Promise<unknown>,
): Promise<Response> => {
  const { user, token } = await validateUserAndToken(request.headers.get('authorization'));
  if (!user || !token) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  }
  try {
    const result = await fn(createSupabaseAdminClient(), { id: user.id, email: user.email });
    return NextResponse.json(result ?? { ok: true });
  } catch (e) {
    if (e instanceof GroupError) {
      return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
    }
    console.error('reading groups: unexpected error:', e);
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
};

export const readJson = async (request: Request): Promise<Record<string, unknown>> => {
  try {
    const body = await request.json();
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  } catch {
    return fail(400, 'invalid_json', 'Invalid JSON body');
  }
};
