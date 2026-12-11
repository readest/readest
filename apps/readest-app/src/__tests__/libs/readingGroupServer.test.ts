// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  GroupError,
  acceptInvite,
  addGroupBook,
  createGroup,
  createInvite,
  declineInvite,
  deleteGroup,
  getGroupNotes,
  listGroups,
  listPendingInvites,
  previewInvite,
  removeGroupBook,
  removeMember,
  revokeInvite,
} from '@/libs/readingGroupServer';
import { GROUP_MAX_PER_USER } from '@/services/constants';

// An in-memory stand-in for the PostgREST builder, covering the calls the
// reading group server makes. It knows the tables' keys and cascades so a
// test reads like the database would answer.
type Row = Record<string, unknown>;
type Filter = (row: Row) => boolean;

const PRIMARY_KEYS: Record<string, string[]> = {
  reading_groups: ['id'],
  reading_group_members: ['group_id', 'user_id'],
  reading_group_books: ['group_id', 'book_hash'],
  reading_group_invites: ['id'],
  book_notes: ['user_id', 'book_hash', 'id'],
};

let tables: Record<string, Row[]>;
let users: Record<string, Record<string, unknown>>;
let nextId: number;
let queries: number;
// The most ids one in() filter listed: PostgREST puts them in the URL.
let longestIn: number;

const parseOr = (expr: string): Filter => {
  const parts = expr.split(',').map((p) => {
    const [col, op, value] = p.split('.');
    if (op === 'is' && value === 'null') return (r: Row) => r[col!] == null;
    if (op === 'eq') return (r: Row) => String(r[col!]) === value;
    throw new Error(`unsupported or(): ${p}`);
  });
  return (r) => parts.some((f) => f(r));
};

const MAX_ROWS = 1000;

const builder = (table: string) => {
  const filters: Filter[] = [];
  let op: 'select' | 'insert' | 'update' | 'delete' | 'upsert' = 'select';
  let payload: Row | Row[] = {};
  let head = false;
  let countMode = false;
  let single: 'one' | 'maybe' | null = null;
  let limit = Infinity;
  let range: [number, number] | null = null;
  const sorts: { col: string; ascending: boolean }[] = [];
  let upsertOpts: { onConflict?: string; ignoreDuplicates?: boolean } = {};

  const rows = () => (tables[table] ??= []);
  const matches = () => rows().filter((r) => filters.every((f) => f(r)));
  const keyOf = (r: Row) => (PRIMARY_KEYS[table] ?? ['id']).map((k) => r[k]).join('|');

  const run = async () => {
    if (op === 'insert' || op === 'upsert') {
      const list = (Array.isArray(payload) ? payload : [payload]).map((r) => ({ ...r }));
      for (const r of list) {
        if (table === 'reading_groups' || table === 'reading_group_invites') {
          r['id'] ??= `00000000-0000-4000-8000-${String(nextId++).padStart(12, '0')}`;
          r['created_at'] ??= new Date(Date.now() + nextId).toISOString();
        }
        if (table === 'reading_group_members') r['joined_at'] ??= new Date().toISOString();
        if (table === 'reading_group_books') r['added_at'] ??= new Date().toISOString();
        const dupe = rows().find((x) => keyOf(x) === keyOf(r));
        if (dupe) {
          if (op === 'upsert' && upsertOpts.ignoreDuplicates) continue;
          return { data: null, error: { code: '23505', message: 'duplicate key' } };
        }
        rows().push(r);
      }
      const data = single ? list[0] : list;
      return { data, error: null };
    }
    if (op === 'update') {
      const hit = matches();
      hit.forEach((r) => Object.assign(r, payload));
      return { data: hit, error: null };
    }
    if (op === 'delete') {
      const hit = new Set(matches());
      tables[table] = rows().filter((r) => !hit.has(r));
      if (table === 'reading_groups') {
        const ids = new Set([...hit].map((g) => g['id']));
        for (const t of ['reading_group_members', 'reading_group_books', 'reading_group_invites']) {
          tables[t] = (tables[t] ?? []).filter((r) => !ids.has(r['group_id']));
        }
      }
      return { data: null, error: null };
    }
    if (countMode && head) return { data: null, count: matches().length, error: null };
    const sorted = [...matches()].sort((a, b) => {
      for (const { col, ascending } of sorts) {
        const [x, y] = [String(a[col] ?? ''), String(b[col] ?? '')];
        if (x !== y) return (x < y ? -1 : 1) * (ascending ? 1 : -1);
      }
      return 0;
    });
    const ranged = range ? sorted.slice(range[0], range[1] + 1) : sorted;
    // Like PostgREST under Supabase's db-max-rows: cut, with no error.
    const hit = ranged.slice(0, Math.min(limit, MAX_ROWS));
    if (single === 'one') {
      return hit.length === 1
        ? { data: hit[0], error: null }
        : { data: null, error: { message: 'not exactly one row' } };
    }
    if (single === 'maybe') return { data: hit[0] ?? null, error: null };
    return { data: hit, error: null };
  };

  const b = {
    select(_cols?: string, opts?: { count?: string; head?: boolean }) {
      if (opts?.count) countMode = true;
      if (opts?.head) head = true;
      return b;
    },
    insert(p: Row | Row[]) {
      op = 'insert';
      payload = p;
      return b;
    },
    upsert(p: Row | Row[], opts?: { onConflict?: string; ignoreDuplicates?: boolean }) {
      op = 'upsert';
      payload = p;
      upsertOpts = opts ?? {};
      return b;
    },
    update(p: Row) {
      op = 'update';
      payload = p;
      return b;
    },
    delete() {
      op = 'delete';
      return b;
    },
    eq(col: string, v: unknown) {
      filters.push((r) => r[col] === v);
      return b;
    },
    neq(col: string, v: unknown) {
      filters.push((r) => r[col] !== v);
      return b;
    },
    in(col: string, vs: unknown[]) {
      longestIn = Math.max(longestIn, vs.length);
      filters.push((r) => vs.includes(r[col]));
      return b;
    },
    is(col: string, v: null) {
      filters.push((r) => (r[col] ?? null) === v);
      return b;
    },
    gt(col: string, v: string) {
      filters.push((r) => String(r[col]) > v);
      return b;
    },
    or(expr: string) {
      filters.push(parseOr(expr));
      return b;
    },
    order(col: string, opts?: { ascending?: boolean }) {
      sorts.push({ col, ascending: opts?.ascending ?? true });
      return b;
    },
    range(from: number, to: number) {
      range = [from, to];
      return b;
    },
    limit(n: number) {
      limit = n;
      return b;
    },
    single() {
      single = 'one';
      return b;
    },
    maybeSingle() {
      single = 'maybe';
      return b;
    },
    // biome-ignore lint/suspicious/noThenProperty: mock PostgREST builder is intentionally thenable
    then<T>(resolve: (v: unknown) => T, reject?: (e: unknown) => T) {
      return run().then(resolve, reject);
    },
  };
  return b;
};

// The two functions of migration 039, answering as the SQL does.
// scripts/db/verify-migration-039.sh runs the SQL itself against PostgreSQL,
// including the locking these can't show.
const rpcs: Record<string, (a: Row) => unknown> = {
  accept_reading_group_invite: (a) => {
    const invite = (tables['reading_group_invites'] ?? []).find(
      (i) => i['id'] === a['p_invite_id'],
    );
    if (!invite) return 'not_found';
    if (invite['revoked_at']) return 'revoked';
    if (invite['accepted_at']) return 'used';
    if (String(invite['expires_at']) <= new Date().toISOString()) return 'expired';
    if (invite['email'] && invite['email'] !== String(a['p_email'] ?? '').toLowerCase()) {
      return 'email_mismatch';
    }
    const members = (tables['reading_group_members'] ??= []);
    const groupId = invite['group_id'];
    if (!members.some((m) => m['group_id'] === groupId && m['user_id'] === a['p_user_id'])) {
      if (
        members.filter((m) => m['user_id'] === a['p_user_id']).length >= Number(a['p_max_groups'])
      ) {
        return 'group_limit';
      }
      if (members.filter((m) => m['group_id'] === groupId).length >= Number(a['p_max_members'])) {
        return 'member_limit';
      }
      members.push({
        group_id: groupId,
        user_id: a['p_user_id'],
        role: 'member',
        display_name: a['p_display_name'],
        joined_at: new Date().toISOString(),
      });
    }
    if (invite['email']) {
      Object.assign(invite, { accepted_by: a['p_user_id'], accepted_at: new Date().toISOString() });
    }
    return 'joined';
  },
  get_reading_group_notes: (a) => {
    const userId = a['p_user_id'];
    const bookHash = a['p_book_hash'];
    const members = tables['reading_group_members'] ?? [];
    const mine = new Set(members.filter((m) => m['user_id'] === userId).map((m) => m['group_id']));
    const groupIds = (tables['reading_group_books'] ?? [])
      .filter((b) => b['book_hash'] === bookHash && mine.has(b['group_id']))
      .map((b) => b['group_id'] as string);
    const groups = (tables['reading_groups'] ?? [])
      .filter((g) => groupIds.includes(g['id'] as string))
      .map((g) => ({ id: g['id'], name: g['name'] }))
      .sort((x, y) => String(x.name).localeCompare(String(y.name)));
    const peers = new Map<string, { userId: string; displayName: string; groupIds: string[] }>();
    for (const m of [...members].sort((x, y) =>
      String(x['group_id']).localeCompare(String(y['group_id'])),
    )) {
      if (m['user_id'] === userId || !groupIds.includes(m['group_id'] as string)) continue;
      const id = m['user_id'] as string;
      const peer = peers.get(id) ?? {
        userId: id,
        displayName: m['display_name'] as string,
        groupIds: [],
      };
      peer.groupIds.push(m['group_id'] as string);
      peers.set(id, peer);
    }
    const key = (n: Row) => [String(n['created_at']), String(n['user_id']), String(n['id'])];
    const notes = (tables['book_notes'] ?? [])
      .filter(
        (n) =>
          peers.has(n['user_id'] as string) &&
          n['book_hash'] === bookHash &&
          ['annotation', 'excerpt'].includes(n['type'] as string) &&
          !n['deleted_at'] &&
          n['private'] !== true &&
          !!n['cfi'],
      )
      .sort((x, y) => {
        const [kx, ky] = [key(x), key(y)];
        if (kx[0] !== ky[0]) return kx[0]! < ky[0]! ? 1 : -1;
        return kx.slice(1).join('|').localeCompare(ky.slice(1).join('|'));
      })
      .slice(0, Number(a['p_max_notes']))
      .map(({ private: _p, deleted_at: _d, ...n }) => n);
    return { groups, members: [...peers.values()], notes };
  },
};

const db = {
  from: (table: string) => {
    queries++;
    return builder(table);
  },
  rpc: async (fn: string, args: Row) => ({ data: rpcs[fn]!(args), error: null }),
  auth: {
    admin: {
      getUserById: async (id: string) => ({
        data: { user: { id, user_metadata: users[id] ?? {} } },
        error: null,
      }),
    },
  },
} as unknown as SupabaseClient;

const ana = { id: 'ana', email: 'ana@example.com' };
const bia = { id: 'bia', email: 'Bia@Example.com' };
const caio = { id: 'caio', email: 'caio@example.com' };

const note = (userId: string, id: string, extra: Row = {}): Row => ({
  user_id: userId,
  book_hash: 'book1',
  id,
  type: 'annotation',
  cfi: `epubcfi(/6/4!/4/2,/1:0,/1:${id.length})`,
  text: `text ${id}`,
  style: 'highlight',
  color: 'yellow',
  note: '',
  private: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  deleted_at: null,
  ...extra,
});

const expectGroupError = async (p: Promise<unknown>, status: number, code: string) => {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(GroupError);
  expect(err).toMatchObject({ status, code });
};

const tokenFromUrl = (url: string) => url.slice(url.lastIndexOf('/') + 1);

// Ana owns a group, Bia joins it by link, and the group reads book1.
const setUpGroup = async () => {
  const { id } = await createGroup(db, ana, 'Clube');
  const invite = await createInvite(db, ana.id, id);
  await acceptInvite(db, bia, tokenFromUrl(invite.url));
  await addGroupBook(db, ana.id, id, { bookHash: 'book1', title: 'Dom Casmurro' });
  return id;
};

beforeEach(() => {
  tables = {};
  users = { ana: { full_name: 'Ana Souza' } };
  nextId = 1;
  queries = 0;
  longestIn = 0;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('reading groups', () => {
  it('creates a group with its creator as owner, named from the account', async () => {
    const { id } = await createGroup(db, ana, '  Clube  ');
    const [group] = await listGroups(db, ana.id);
    expect(group).toMatchObject({ id, name: 'Clube', role: 'owner' });
    expect(group!.members).toEqual([
      expect.objectContaining({ userId: 'ana', displayName: 'Ana Souza' }),
    ]);
  });

  it('answers a malformed group id as not found, without querying', async () => {
    await expectGroupError(
      addGroupBook(db, ana.id, "1' or 1=1", { bookHash: 'book1', title: 'X' }),
      404,
      'not_found',
    );
    expect(queries).toBe(0);
    // A well-formed id no one is in does reach the database.
    await expectGroupError(
      addGroupBook(db, ana.id, '00000000-0000-4000-8000-000000000999', {
        bookHash: 'book1',
        title: 'X',
      }),
      404,
      'not_found',
    );
    expect(queries).toBeGreaterThan(0);
  });

  it('rejects an empty name', async () => {
    await expectGroupError(createGroup(db, ana, '   '), 400, 'invalid_name');
  });

  it('hides a group from someone outside it', async () => {
    const id = await setUpGroup();
    expect(await listGroups(db, caio.id)).toEqual([]);
    await expectGroupError(
      addGroupBook(db, caio.id, id, { bookHash: 'book2', title: 'X' }),
      404,
      'not_found',
    );
  });

  it('joins by link and names the member after their email when the account has no name', async () => {
    const id = await setUpGroup();
    const group = (await listGroups(db, bia.id))[0]!;
    expect(group.id).toBe(id);
    expect(group.role).toBe('member');
    expect(group.members.map((m) => m.displayName)).toEqual(['Ana Souza', 'Bia']);
    // A member does not see the owner's pending invites.
    expect(group.invites).toEqual([]);
  });

  it('keeps a link invite usable by several people', async () => {
    const { id } = await createGroup(db, ana, 'Clube');
    const invite = await createInvite(db, ana.id, id);
    await acceptInvite(db, bia, invite.token);
    await acceptInvite(db, caio, invite.token);
    expect((await listGroups(db, ana.id))[0]!.members).toHaveLength(3);
  });

  it('lets only the owner invite', async () => {
    const id = await setUpGroup();
    await expectGroupError(createInvite(db, bia.id, id), 403, 'not_owner');
  });

  it('accepts an email invite only from that email, once', async () => {
    const { id } = await createGroup(db, ana, 'Clube');
    const invite = await createInvite(db, ana.id, id, ' BIA@example.com ');
    expect(invite.email).toBe('bia@example.com');

    await expectGroupError(acceptInvite(db, caio, invite.token), 403, 'email_mismatch');
    expect(await listPendingInvites(db, caio)).toEqual([]);

    const pending = await listPendingInvites(db, bia);
    expect(pending).toEqual([
      expect.objectContaining({ groupId: id, groupName: 'Clube', ownerName: 'Ana Souza' }),
    ]);

    await acceptInvite(db, bia, pending[0]!.token);
    expect(await listPendingInvites(db, bia)).toEqual([]);
    await expectGroupError(acceptInvite(db, caio, invite.token), 410, 'used');
  });

  it('refuses revoked, declined and expired invites', async () => {
    const { id } = await createGroup(db, ana, 'Clube');
    const revoked = await createInvite(db, ana.id, id);
    await revokeInvite(db, ana.id, id, revoked.id);
    await expectGroupError(acceptInvite(db, bia, revoked.token), 410, 'revoked');

    const declined = await createInvite(db, ana.id, id, bia.email);
    await declineInvite(db, bia, declined.token);
    await expectGroupError(acceptInvite(db, bia, declined.token), 410, 'revoked');

    const expired = await createInvite(db, ana.id, id);
    tables['reading_group_invites']!.find((i) => i['id'] === expired.id)!['expires_at'] =
      '2000-01-01T00:00:00Z';
    await expectGroupError(acceptInvite(db, bia, expired.token), 410, 'expired');

    await expectGroupError(acceptInvite(db, bia, 'not-a-token'), 400, 'invalid_token');
  });

  it('previews an invite for someone not yet in the group', async () => {
    const id = await setUpGroup();
    const invite = await createInvite(db, ana.id, id, 'someone@else.com');
    const preview = await previewInvite(db, caio, invite.token);
    expect(preview).toMatchObject({
      groupName: 'Clube',
      ownerName: 'Ana Souza',
      memberCount: 2,
      bookTitles: ['Dom Casmurro'],
      forEmail: true,
      emailMatches: false,
      alreadyMember: false,
    });
  });

  it('lets a member leave and the owner remove members, but not the owner leave', async () => {
    const id = await setUpGroup();
    await acceptInvite(db, caio, (await createInvite(db, ana.id, id)).token);

    await expectGroupError(removeMember(db, bia.id, id, caio.id), 403, 'not_owner');
    await expectGroupError(removeMember(db, ana.id, id, ana.id), 400, 'owner_cannot_leave');

    await removeMember(db, bia.id, id, bia.id);
    await removeMember(db, ana.id, id, caio.id);
    expect((await listGroups(db, ana.id))[0]!.members.map((m) => m.userId)).toEqual(['ana']);
  });

  it('lets a book be removed by the owner or whoever added it', async () => {
    const id = await setUpGroup();
    await addGroupBook(db, bia.id, id, { bookHash: 'book2', title: 'Memórias' });
    await acceptInvite(db, caio, (await createInvite(db, ana.id, id)).token);

    await expectGroupError(removeGroupBook(db, caio.id, id, 'book2'), 403, 'not_allowed');
    await removeGroupBook(db, bia.id, id, 'book2');
    await removeGroupBook(db, ana.id, id, 'book1');
    expect((await listGroups(db, ana.id))[0]!.books).toEqual([]);
  });

  it('adds the same book twice as a no-op', async () => {
    const id = await setUpGroup();
    await addGroupBook(db, bia.id, id, { bookHash: 'book1', title: 'Dom Casmurro' });
    expect((await listGroups(db, ana.id))[0]!.books).toHaveLength(1);
  });

  it('adds a book the group already reads as a no-op even at the book limit', async () => {
    const id = await setUpGroup();
    for (let i = 2; i <= 200; i++) {
      tables['reading_group_books']!.push({ group_id: id, book_hash: `book${i}`, title: 'T' });
    }
    await addGroupBook(db, bia.id, id, { bookHash: 'book1', title: 'Dom Casmurro' });
    await expectGroupError(
      addGroupBook(db, bia.id, id, { bookHash: 'book201', title: 'T' }),
      409,
      'book_limit',
    );
  });

  it('lists every book of every group past the 1000 rows a response holds', async () => {
    for (let g = 0; g < 6; g++) {
      const { id } = await createGroup(db, ana, `Clube ${g}`);
      for (let i = 0; i < 200; i++) {
        (tables['reading_group_books'] ??= []).push({
          group_id: id,
          book_hash: `g${g}b${i}`,
          title: 'T',
          added_at: `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}Z`,
        });
      }
    }
    const groups = await listGroups(db, ana.id);
    expect(groups.map((g) => g.books.length)).toEqual([200, 200, 200, 200, 200, 200]);
  });

  it('keeps a reader within the group limit when they accept an invite', async () => {
    const { id } = await createGroup(db, ana, 'Clube');
    const invite = await createInvite(db, ana.id, id);
    for (let i = 0; i < 50; i++) {
      tables['reading_group_members']!.push({
        group_id: `other${i}`,
        user_id: 'bia',
        role: 'member',
        display_name: 'Bia',
      });
    }
    await expectGroupError(acceptInvite(db, bia, invite.token), 409, 'group_limit');
  });

  it('links an invite to the instance that made it', async () => {
    const { id } = await createGroup(db, ana, 'Clube');
    vi.stubEnv('API_BASE_URL', undefined);
    vi.stubEnv('NEXT_PUBLIC_API_BASE_URL', undefined);
    expect((await createInvite(db, ana.id, id)).url).toMatch(
      /^https:\/\/web\.readest\.com\/g\/[A-Za-z0-9]{22}$/,
    );
    // Self-hosted Docker sets API_BASE_URL to the instance's SITE_URL.
    vi.stubEnv('API_BASE_URL', 'https://books.example.org');
    expect((await createInvite(db, ana.id, id)).url).toMatch(
      /^https:\/\/books\.example\.org\/g\/[A-Za-z0-9]{22}$/,
    );
  });

  it('lists only the newest pending invites one could still join', async () => {
    // More groups invite Bia than she can be in. Their ids go in the URLs of
    // the lookups that name the groups, which the gateway caps.
    const groups: string[] = [];
    for (let i = 0; i < GROUP_MAX_PER_USER + 10; i++) {
      const owner = { id: `owner${i}`, email: `owner${i}@example.com` };
      const { id } = await createGroup(db, owner, `Clube ${i}`);
      await createInvite(db, owner.id, id, bia.email);
      groups.push(id);
    }
    longestIn = 0;
    const pending = await listPendingInvites(db, bia);
    expect(pending.map((i) => i.groupId)).toEqual(groups.slice(10).reverse());
    expect(longestIn).toBeLessThanOrEqual(GROUP_MAX_PER_USER);
  });

  it("lists one invite per group she isn't in, past repeated invites", async () => {
    const clube = await setUpGroup(); // Bia is in Ana's group.
    const outro = await createGroup(db, caio, 'Outro');
    await createInvite(db, caio.id, outro.id, bia.email);
    const dan = { id: 'dan', email: 'dan@example.com' };
    const terceiro = await createGroup(db, dan, 'Terceiro');
    for (let i = 0; i < GROUP_MAX_PER_USER + 10; i++) {
      await createInvite(db, ana.id, clube, bia.email);
      await createInvite(db, dan.id, terceiro.id, bia.email);
    }
    const pending = await listPendingInvites(db, bia);
    expect(pending.map((i) => i.groupName)).toEqual(['Terceiro', 'Outro']);
  });

  it('uses up an email invite accepted by someone already in the group', async () => {
    const id = await setUpGroup();
    const invite = await createInvite(db, ana.id, id, bia.email);
    await acceptInvite(db, bia, invite.token);
    await removeMember(db, bia.id, id, bia.id);
    await expectGroupError(acceptInvite(db, bia, invite.token), 410, 'used');
  });

  it('deletes a group with everything in it, for the owner only', async () => {
    const id = await setUpGroup();
    await expectGroupError(deleteGroup(db, bia.id, id), 403, 'not_owner');
    await deleteGroup(db, ana.id, id);
    expect(await listGroups(db, bia.id)).toEqual([]);
    expect(tables['reading_group_books']).toEqual([]);
  });
});

describe('group notes', () => {
  it("returns the other members' shared highlights in a book the group reads", async () => {
    await setUpGroup();
    tables['book_notes'] = [
      note('ana', 'a1'),
      note('ana', 'a2', { note: 'Capitu!' }),
      note('bia', 'b1'),
    ];

    const res = await getGroupNotes(db, bia.id, 'book1');
    expect(res.members).toEqual([
      expect.objectContaining({ userId: 'ana', displayName: 'Ana Souza' }),
    ]);
    expect(res.notes.map((n) => [n.userId, n.id, n.note])).toEqual([
      ['ana', 'a1', ''],
      ['ana', 'a2', 'Capitu!'],
    ]);
  });

  it('leaves out private, deleted and non-highlight notes', async () => {
    await setUpGroup();
    tables['book_notes'] = [
      note('ana', 'shared', { private: false }),
      note('ana', 'secret', { private: true }),
      note('ana', 'gone', { deleted_at: '2026-02-01T00:00:00Z' }),
      note('ana', 'mark', { type: 'bookmark' }),
      note('ana', 'doc', { type: 'notebook' }),
      note('ana', 'pen', { type: 'ink' }),
    ];
    const res = await getGroupNotes(db, bia.id, 'book1');
    expect(res.notes.map((n) => n.id)).toEqual(['shared']);
  });

  it('shares nothing for a book the group does not read, or with a non-member', async () => {
    await setUpGroup();
    tables['book_notes'] = [note('ana', 'a1', { book_hash: 'book2' }), note('ana', 'a2')];

    expect((await getGroupNotes(db, bia.id, 'book2')).notes).toEqual([]);
    expect((await getGroupNotes(db, caio.id, 'book1')).notes).toEqual([]);
  });

  it('stops sharing once a member leaves', async () => {
    const id = await setUpGroup();
    tables['book_notes'] = [note('bia', 'b1')];
    expect((await getGroupNotes(db, ana.id, 'book1')).notes).toHaveLength(1);

    await removeMember(db, bia.id, id, bia.id);
    expect((await getGroupNotes(db, ana.id, 'book1')).notes).toEqual([]);
    expect((await getGroupNotes(db, bia.id, 'book1')).notes).toEqual([]);
  });

  it('returns up to the cap of notes, newest first, counting only notes with a CFI', async () => {
    await setUpGroup();
    const at = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString();
    tables['book_notes'] = [
      ...Array.from({ length: 5200 }, (_, i) => note('ana', `n${i}`, { created_at: at(i) })),
      // KOReader can sync a highlight with an XPointer and no CFI.
      ...Array.from({ length: 10 }, (_, i) =>
        note('ana', `x${i}`, { cfi: null, created_at: at(9000 + i) }),
      ),
    ];
    const ids = new Set((await getGroupNotes(db, bia.id, 'book1')).notes.map((n) => n.id));
    expect(ids.size).toBe(5000);
    expect(ids.has('n5199')).toBe(true);
    expect(ids.has('n0')).toBe(false);
  });

  it('lists a member once across two groups reading the same book', async () => {
    const first = await setUpGroup();
    const { id: second } = await createGroup(db, ana, 'Outro clube');
    await acceptInvite(db, bia, (await createInvite(db, ana.id, second)).token);
    await addGroupBook(db, bia.id, second, { bookHash: 'book1', title: 'Dom Casmurro' });
    tables['book_notes'] = [note('ana', 'a1')];

    const res = await getGroupNotes(db, bia.id, 'book1');
    expect(res.members).toEqual([
      expect.objectContaining({ userId: 'ana', groupIds: [first, second] }),
    ]);
    expect(res.notes).toHaveLength(1);
  });
});
