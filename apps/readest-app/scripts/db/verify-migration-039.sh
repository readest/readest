#!/usr/bin/env bash
# Verify migration 039: reading groups. A note's visibility only changes with
# a newer change of it, joining through an invite is one transaction that a
# revoke serializes with, and a reader gets the notes of the members they
# share a group with, in one snapshot. Against a throwaway local PostgreSQL 15,
# same setup as verify-migration-037.sh. Without PostgreSQL 15 installed, run
# it in the Supabase image:
#
#   docker run --rm --user postgres --entrypoint bash -e PGBIN=/usr/bin \
#     -v "$PWD":/repo:ro supabase/postgres:15.8.1.085 \
#     /repo/apps/readest-app/scripts/db/verify-migration-039.sh
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../../../.." && pwd)
MIGRATIONS="$ROOT/docker/volumes/db/migrations"
PGBIN=${PGBIN:-}
if [ -z "$PGBIN" ]; then
  for c in /opt/homebrew/opt/postgresql@15/bin /usr/local/opt/postgresql@15/bin /usr/lib/postgresql/15/bin; do
    [ -x "$c/initdb" ] && PGBIN="$c" && break
  done
fi
if [ -z "$PGBIN" ] || [ ! -x "$PGBIN/initdb" ]; then
  echo "verify-migration-039: PostgreSQL 15 binaries not found; set PGBIN" >&2
  exit 2
fi

D=$(mktemp -d "${TMPDIR:-/tmp}/readest-pg15.XXXXXX")
OUT="$D.out"
PORT=${PGPORT_VERIFY:-54329}
cleanup() { "$PGBIN/pg_ctl" -D "$D" stop -m fast >/dev/null 2>&1 || true; rm -rf "$D" "$OUT"; }
trap cleanup EXIT
"$PGBIN/initdb" -D "$D" -U postgres -A trust >/dev/null
"$PGBIN/pg_ctl" -D "$D" -o "-p $PORT -c listen_addresses=127.0.0.1 -c unix_socket_directories=''" -l "$D/log" start -w >/dev/null
PSQL="$PGBIN/psql -h 127.0.0.1 -p $PORT -U postgres -d postgres -v ON_ERROR_STOP=1 -q -X"

# The concurrency checks order their transactions with a latch, not a sleep:
# `hold` runs SQL in a transaction that stays open until `release`, and
# `blocked` waits until the second statement is queued on the first one's lock.
# A check whose second statement never waits fails instead of passing untested.
hold() { # name, sql
  PGAPPNAME="$1" $PSQL -c "begin; $2; do \$\$ begin
    while not exists (select 1 from verify.latch where name = '$1') loop perform pg_sleep(0.02); end loop;
  end \$\$; commit;" >/dev/null &
  HOLDER=$!
  until_true "exists (select 1 from pg_stat_activity where application_name = '$1' and wait_event = 'PgSleep')" \
    "$1 to hold its transaction open"
}
release() { $PSQL -c "insert into verify.latch values ('$1')"; }
blocked() { # waiter, holder
  until_true "exists (select 1 from pg_stat_activity w join pg_stat_activity h on h.pid = any (pg_blocking_pids(w.pid))
    where w.application_name = '$1' and h.application_name = '$2')" "$1 to wait on $2's lock"
}
until_true() { # sql, what
  for _ in $(seq 500); do
    [ "$($PSQL -At -c "select $1")" = t ] && return 0
    sleep 0.02
  done
  echo "FAIL: timed out waiting for $2" >&2; exit 1
}

U1=00000000-0000-0000-0000-000000000001
U2=00000000-0000-0000-0000-000000000002
U3=00000000-0000-0000-0000-000000000003
U4=00000000-0000-0000-0000-000000000004
G1=10000000-0000-0000-0000-000000000001
G2=10000000-0000-0000-0000-000000000002
G3=10000000-0000-0000-0000-000000000003

$PSQL <<SQL
create schema auth;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as \$\$ select null::uuid \$\$;
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
grant usage on schema public to anon, authenticated, service_role;
grant usage on schema auth to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
insert into auth.users values ('$U1'), ('$U2'), ('$U3'), ('$U4');
create schema verify;
create table verify.latch (name text primary key);
create table public.book_notes (
  user_id uuid not null references auth.users (id) on delete cascade,
  book_hash text not null,
  meta_hash text null,
  id text not null,
  type text null,
  cfi text null,
  xpointer0 text null,
  xpointer1 text null,
  text text null,
  style text null,
  color text null,
  note text null,
  page integer null,
  global boolean null,
  ink jsonb null,
  crosspoint jsonb null,
  created_at timestamp with time zone null default now(),
  updated_at timestamp with time zone null default now(),
  deleted_at timestamp with time zone null,
  primary key (user_id, book_hash, id)
);
SQL
# Twice: self-hosted Docker applies every migration again.
$PSQL -f "$MIGRATIONS/039_reading_groups.sql"
$PSQL -f "$MIGRATIONS/039_reading_groups.sql"

# 1. Visibility is settled at write time, apart from the rest of the row. The
# upserts are written the way PostgREST writes a bulk upsert: every column any
# row names, NULL where a row leaves it out.
$PSQL <<SQL
set role service_role;
insert into public.book_notes (user_id, book_hash, id, type, cfi, text, private, private_updated_at)
  values ('$U2', 'h0', 'n1', 'annotation', 'epubcfi(/6/2!/4/2)', 'a', true, '2026-01-02');
-- A device that hadn't pulled the lock edits the text: newer row, old flag.
insert into public.book_notes (user_id, book_hash, id, type, cfi, text, private, private_updated_at, updated_at)
  values ('$U2', 'h0', 'n1', 'annotation', 'epubcfi(/6/2!/4/2)', 'b', false, '2026-01-01', '2026-01-03')
  on conflict (user_id, book_hash, id) do update
  set text = excluded.text, private = excluded.private,
      private_updated_at = excluded.private_updated_at, updated_at = excluded.updated_at;
-- An app from before groups sends neither column.
insert into public.book_notes (user_id, book_hash, id, type, cfi, text, private, private_updated_at)
  values ('$U2', 'h0', 'n1', 'annotation', 'epubcfi(/6/2!/4/2)', 'c', null, null)
  on conflict (user_id, book_hash, id) do update
  set text = excluded.text, private = excluded.private, private_updated_at = excluded.private_updated_at;
do \$\$ begin
  assert (select (text, private, private_updated_at) from public.book_notes where id = 'n1')
    = ('c'::text, true, '2026-01-02'::timestamptz),
    'a text edit keeps a lock set elsewhere, whether it sends an older flag or none';
  raise notice 'ok 1: a stale or missing flag leaves the lock';
end \$\$;
update public.book_notes set private = false, private_updated_at = '2026-01-04' where id = 'n1';
do \$\$ begin
  assert (select private from public.book_notes where id = 'n1') = false,
    'a newer change of visibility is written';
  raise notice 'ok 2: a newer visibility change shares the note again';
end \$\$;
SQL

# Groups: G1 (U1 owner, U2, U3) and G2 (U1 owner, U2) read h1; G3 (U4) reads h1
# without U1; U1 and U4 share no group.
$PSQL <<SQL
insert into public.reading_groups (id, name, owner_id) values
  ('$G1', 'Bravo', '$U1'), ('$G2', 'Alpha', '$U1'), ('$G3', 'Other', '$U4');
insert into public.reading_group_members (group_id, user_id, role, display_name) values
  ('$G1', '$U1', 'owner', 'Ana'), ('$G1', '$U2', 'member', 'Bia'), ('$G1', '$U3', 'member', 'Caio'),
  ('$G2', '$U1', 'owner', 'Ana'), ('$G2', '$U2', 'member', 'Bia'),
  ('$G3', '$U4', 'owner', 'Duda');
insert into public.reading_group_books (group_id, book_hash, title) values
  ('$G1', 'h1', 'Book'), ('$G2', 'h1', 'Book'), ('$G3', 'h1', 'Book');
insert into public.book_notes (user_id, book_hash, id, type, cfi, private, deleted_at, created_at) values
  ('$U2', 'h1', 'shared',   'annotation', 'epubcfi(/6/4)', null,  null,  '2026-02-01'),
  ('$U2', 'h1', 'excerpt',  'excerpt',    'epubcfi(/6/6)', false, null,  '2026-02-02'),
  ('$U2', 'h1', 'hidden',   'annotation', 'epubcfi(/6/8)', true,  null,  '2026-02-03'),
  ('$U2', 'h1', 'deleted',  'annotation', 'epubcfi(/6/9)', null,  now(), '2026-02-04'),
  ('$U2', 'h1', 'bookmark', 'bookmark',   'epubcfi(/6/10)', null, null,  '2026-02-05'),
  ('$U2', 'h1', 'nocfi',    'annotation', null,            null,  null,  '2026-02-09'),
  ('$U2', 'h2', 'otherbook','annotation', 'epubcfi(/6/4)', null,  null,  '2026-02-06'),
  ('$U3', 'h1', 'caio',     'annotation', 'epubcfi(/6/12)', null, null,  '2026-02-07'),
  ('$U4', 'h1', 'stranger', 'annotation', 'epubcfi(/6/14)', null, null,  '2026-02-08'),
  ('$U1', 'h1', 'mine',     'annotation', 'epubcfi(/6/16)', null, null,  '2026-02-08');
SQL

# 2. Shared notes, in one statement.
$PSQL <<SQL
set role service_role;
do \$\$
declare r jsonb := public.get_reading_group_notes('$U1', 'h1', 100);
begin
  assert (select array_agg(n->>'id') from jsonb_array_elements(r->'notes') n) = '{caio,excerpt,shared}',
    'only the shared, live, placeable highlights of fellow members, newest first: ' || (r->'notes')::text;
  assert (select array_agg(g->>'name') from jsonb_array_elements(r->'groups') g) = '{Alpha,Bravo}',
    'the caller''s groups that read the book';
  assert jsonb_array_length(r->'members') = 2
    and (select m->'groupIds' from jsonb_array_elements(r->'members') m where m->>'userId' = '$U2')
      = jsonb_build_array('$G1', '$G2'),
    'a member in two of the groups is listed once, with both';
  assert not (r->'notes'->0 ? 'private') and not (r->'notes'->0 ? 'deleted_at'),
    'notes carry no visibility or tombstone columns';
  raise notice 'ok 3: fellow members'' shared highlights, each member once';
end \$\$;
do \$\$
declare r jsonb := public.get_reading_group_notes('$U1', 'h1', 1);
begin
  assert (select array_agg(n->>'id') from jsonb_array_elements(r->'notes') n) = '{caio}',
    'the cap keeps the newest the reader can place; a newer note without a CFI does not use it up';
  raise notice 'ok 4: the cap counts only notes that can be drawn';
end \$\$;
do \$\$
declare r jsonb := public.get_reading_group_notes('$U3', 'h2', 100);
begin
  assert r = '{"groups": [], "members": [], "notes": []}'::jsonb, 'a book none of the groups reads';
  raise notice 'ok 5: nothing for a book the groups don''t read';
end \$\$;
SQL
if $PSQL -c "set role authenticated; select public.get_reading_group_notes('$U1', 'h1', 100)" >/dev/null 2>&1; then
  echo "FAIL: authenticated can read any reader's group notes" >&2; exit 1
fi
if $PSQL -c "set role authenticated; select public.accept_reading_group_invite('$G1', '$U1', null, 'x', 50, 50)" >/dev/null 2>&1; then
  echo "FAIL: authenticated can accept invites for anyone" >&2; exit 1
fi
echo "ok 6: only the service role runs the functions"

# 3. Joining through an invite.
I_LINK=20000000-0000-0000-0000-000000000001
I_MAIL=20000000-0000-0000-0000-000000000002
I_OLD=20000000-0000-0000-0000-000000000003
I_RACE=20000000-0000-0000-0000-000000000004
$PSQL <<SQL
insert into public.reading_group_invites (id, group_id, token_hash, token, email, created_by, expires_at) values
  ('$I_LINK', '$G3', 'a', 'a', null,        '$U4', now() + interval '7 days'),
  ('$I_MAIL', '$G3', 'b', 'b', 'c@x.test',  '$U4', now() + interval '7 days'),
  ('$I_OLD',  '$G3', 'c', 'c', null,        '$U4', now() - interval '1 day'),
  ('$I_RACE', '$G3', 'd', 'd', null,        '$U4', now() + interval '7 days');
set role service_role;
do \$\$ begin
  assert public.accept_reading_group_invite('$I_OLD', '$U1', null, 'Ana', 50, 50) = 'expired', 'an expired link';
  assert public.accept_reading_group_invite('$I_MAIL', '$U1', 'a@x.test', 'Ana', 50, 50) = 'email_mismatch', 'someone else''s email invite';
  assert public.accept_reading_group_invite('$I_LINK', '$U1', null, 'Ana', 2, 50) = 'group_limit', 'the caller is in 2 groups already';
  assert public.accept_reading_group_invite('$I_LINK', '$U1', null, 'Ana', 50, 1) = 'member_limit', 'the group is full';
  assert public.accept_reading_group_invite('$I_LINK', '$U1', null, 'Ana', 50, 50) = 'joined', 'a link';
  assert public.accept_reading_group_invite('$I_LINK', '$U2', null, 'Bia', 50, 50) = 'joined', 'a link stays open';
  assert (select accepted_at from public.reading_group_invites where id = '$I_LINK') is null, 'and is not used up';
  assert public.accept_reading_group_invite('$I_MAIL', '$U3', 'C@x.test', 'Caio', 50, 50) = 'joined', 'an email invite';
  assert public.accept_reading_group_invite('$I_MAIL', '$U3', 'c@x.test', 'Caio', 50, 50) = 'used', 'used once';
  assert (select count(*) from public.reading_group_members where group_id = '$G3') = 4, 'three joined';
  raise notice 'ok 7: links, email invites, limits and expiry';
end \$\$;
SQL

# A revoke that commits while a join waits on the invite wins: the join reads
# the invite again after the lock and refuses.
hold revoke "update public.reading_group_invites set revoked_at = now() where id = '$I_RACE'"
PGAPPNAME=join $PSQL -At -c "set role service_role; select public.accept_reading_group_invite('$I_RACE', '$U1', null, 'Ana', 50, 50)" >"$OUT" &
WAITER=$!
blocked join revoke
release revoke
wait "$HOLDER"; wait "$WAITER"
got=$(tail -1 "$OUT")
if [ "$got" != "revoked" ]; then
  echo "FAIL: a join that waited on a revoke returned '$got'" >&2; exit 1
fi
echo "ok 8: a join waiting on a revoke is refused"

# An invite that expires while the join waits on the group lock is refused:
# the expiry is read on the wall clock once both locks are held.
G4=10000000-0000-0000-0000-000000000004
I_SLOW=20000000-0000-0000-0000-000000000005
$PSQL <<SQL
insert into public.reading_groups (id, name, owner_id) values ('$G4', 'Slow', '$U4');
insert into public.reading_group_members (group_id, user_id, role, display_name) values ('$G4', '$U4', 'owner', 'Duda');
insert into public.reading_group_invites (id, group_id, token_hash, token, email, created_by, expires_at)
  values ('$I_SLOW', '$G4', 'e', 'e', null, '$U4', now() + interval '2 seconds');
SQL
hold group-lock "select 1 from public.reading_groups where id = '$G4' for update"
PGAPPNAME=late-join $PSQL -At -c "set role service_role; select public.accept_reading_group_invite('$I_SLOW', '$U1', null, 'Ana', 50, 50)" >"$OUT" &
WAITER=$!
blocked late-join group-lock
if [ "$($PSQL -At -c "select expires_at > clock_timestamp() from public.reading_group_invites where id = '$I_SLOW'")" != t ]; then
  echo "FAIL: the invite expired before the join waited, so the check proves nothing" >&2; exit 1
fi
until_true "(select expires_at <= clock_timestamp() from public.reading_group_invites where id = '$I_SLOW')" \
  "the invite to expire"
release group-lock
wait "$HOLDER"; wait "$WAITER"
got=$(tail -1 "$OUT")
if [ "$got" != "expired" ]; then
  echo "FAIL: a link that expired while the join waited returned '$got'" >&2; exit 1
fi
echo "ok 9: an invite that expires while a join waits is refused"

# 4. A note's copy under another hash of the same book (same id and
# meta_hash) is born as hidden as the stored copy, also when the hide commits
# while the insert runs.
$PSQL <<SQL
insert into public.book_notes (user_id, book_hash, meta_hash, id, type, cfi, private, private_updated_at) values
  ('$U1', 'hA', 'm1', 'c1', 'annotation', 'epubcfi(/6/4)', true, '2026-03-01'),
  ('$U1', 'hA', 'm1', 'c2', 'annotation', 'epubcfi(/6/4)', null, null);
set role service_role;
insert into public.book_notes (user_id, book_hash, meta_hash, id, type, cfi, private)
  values ('$U1', 'hB', 'm1', 'c1', 'annotation', 'epubcfi(/6/4)', false);
do \$\$ begin
  assert (select (private, private_updated_at) from public.book_notes where book_hash = 'hB' and id = 'c1')
    = (true, '2026-03-01'::timestamptz), 'a new copy sent as shared, without a newer change, stays hidden';
  raise notice 'ok 10: a new copy keeps the stored copy''s lock';
end \$\$;
SQL
hold hide "update public.book_notes set private = true, private_updated_at = now() where book_hash = 'hA' and id = 'c2'"
PGAPPNAME=copy $PSQL -c "set role service_role; insert into public.book_notes (user_id, book_hash, meta_hash, id, type, cfi, private) values ('$U1', 'hB', 'm1', 'c2', 'annotation', 'epubcfi(/6/4)', false)" &
WAITER=$!
blocked copy hide
release hide
wait "$HOLDER"; wait "$WAITER"
got=$($PSQL -At -c "select private from public.book_notes where book_hash = 'hB' and id = 'c2'")
if [ "$got" != "t" ]; then
  echo "FAIL: a copy inserted while a hide committed is shared (private=$got)" >&2; exit 1
fi
echo "ok 11: a copy inserted while its other copy is hidden stays hidden"

# A visibility change reaches the note's other copies, also one inserted
# while the change waited on the stored copy's lock.
$PSQL <<SQL
insert into public.book_notes (user_id, book_hash, meta_hash, id, type, cfi, private, private_updated_at) values
  ('$U1', 'hA', 'm1', 'c3', 'annotation', 'epubcfi(/6/4)', null, null),
  ('$U1', 'hB', 'm1', 'c3', 'annotation', 'epubcfi(/6/4)', null, null),
  ('$U1', 'hA', 'm1', 'c4', 'annotation', 'epubcfi(/6/4)', null, null);
set role service_role;
update public.book_notes set private = true, private_updated_at = '2026-04-01' where book_hash = 'hA' and id = 'c3';
do \$\$ begin
  assert (select (private, private_updated_at) from public.book_notes where book_hash = 'hB' and id = 'c3')
    = (true, '2026-04-01'::timestamptz), 'hiding one copy hides the others';
  raise notice 'ok 12: a lock reaches the note''s other copies';
end \$\$;
SQL
hold copy-first "insert into public.book_notes (user_id, book_hash, meta_hash, id, type, cfi) values ('$U1', 'hB', 'm1', 'c4', 'annotation', 'epubcfi(/6/4)')"
PGAPPNAME=late-hide $PSQL -c "set role service_role; update public.book_notes set private = true, private_updated_at = now() where book_hash = 'hA' and id = 'c4'" &
WAITER=$!
blocked late-hide copy-first
release copy-first
wait "$HOLDER"; wait "$WAITER"
got=$($PSQL -At -c "select private from public.book_notes where book_hash = 'hB' and id = 'c4'")
if [ "$got" != "t" ]; then
  echo "FAIL: a copy inserted before a hide committed stayed shared (private=$got)" >&2; exit 1
fi
echo "ok 13: a hide that waited on an insert reaches the new copy"

echo "verify-migration-039: all checks passed"
