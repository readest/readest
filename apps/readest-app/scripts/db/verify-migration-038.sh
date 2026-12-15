#!/usr/bin/env bash
# Verify migration 038: deleting an account deletes its payments rows with it,
# instead of failing for anyone who has bought something. Against a throwaway
# local PostgreSQL 15, same setup as verify-migration-036.sh. Without
# PostgreSQL 15 installed, run it in the Supabase image:
#
#   docker run --rm --user postgres --entrypoint bash -e PGBIN=/usr/bin \
#     -v "$PWD":/repo:ro supabase/postgres:15.8.1.085 \
#     /repo/apps/readest-app/scripts/db/verify-migration-038.sh
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../../../.." && pwd)
MIGRATION="$ROOT/docker/volumes/db/migrations/038_payments_delete_with_account.sql"
PGBIN=${PGBIN:-}
if [ -z "$PGBIN" ]; then
  for c in /opt/homebrew/opt/postgresql@15/bin /usr/local/opt/postgresql@15/bin /usr/lib/postgresql/15/bin; do
    [ -x "$c/initdb" ] && PGBIN="$c" && break
  done
fi
if [ -z "$PGBIN" ] || [ ! -x "$PGBIN/initdb" ]; then
  echo "verify-migration-038: PostgreSQL 15 binaries not found; set PGBIN" >&2
  exit 2
fi

D=$(mktemp -d "${TMPDIR:-/tmp}/readest-pg15.XXXXXX")
PORT=${PGPORT_VERIFY:-54329}
cleanup() { "$PGBIN/pg_ctl" -D "$D" stop -m fast >/dev/null 2>&1 || true; rm -rf "$D"; }
trap cleanup EXIT
"$PGBIN/initdb" -D "$D" -U postgres -A trust >/dev/null
"$PGBIN/pg_ctl" -D "$D" -o "-p $PORT -c listen_addresses=127.0.0.1 -c unix_socket_directories=''" -l "$D/log" start -w >/dev/null
PSQL="$PGBIN/psql -h 127.0.0.1 -p $PORT -U postgres -d postgres -v ON_ERROR_STOP=1 -q -X"

U1=00000000-0000-0000-0000-000000000001
U2=00000000-0000-0000-0000-000000000002
U3=00000000-0000-0000-0000-000000000003

# The production table, trimmed to what the foreign key touches: the repo's
# schema does not hold it.
$PSQL <<SQL
create schema auth;
create table auth.users (id uuid primary key);
create table public.payments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  provider text not null,
  status text not null,
  storage_gb integer,
  constraint payments_user_id_fkey foreign key (user_id) references auth.users (id)
);
insert into auth.users values ('$U1'), ('$U2');
insert into public.payments (user_id, provider, status, storage_gb) values
  ('$U1', 'google', 'completed', 1),
  ('$U1', 'google', 'completed', 2),
  ('$U2', 'stripe', 'completed', 5);
SQL
# Twice: the owner may run it again by hand.
$PSQL -f "$MIGRATION"
$PSQL -f "$MIGRATION"

$PSQL <<SQL
do \$\$ begin
  begin
    delete from auth.users where id = '$U1';
  exception when foreign_key_violation then
    assert false, 'deleting an account that has payments fails: ' || sqlerrm;
  end;
  assert not exists (select 1 from public.payments where user_id = '$U1'),
    'the account''s payments go with it';
  assert (select count(*) from public.payments where user_id = '$U2') = 1,
    'other accounts keep their payments';
  raise notice 'ok 1: deleting an account deletes its payments';
end \$\$;

do \$\$ begin
  assert (select count(*) from pg_constraint
          where conrelid = 'public.payments'::regclass and contype = 'f') = 1,
    'running 038 again leaves one foreign key';
  assert (select convalidated from pg_constraint where conname = 'payments_user_id_fkey'),
    'the rows already there are checked against auth.users';
  begin
    insert into public.payments (user_id, provider, status) values ('$U3', 'stripe', 'completed');
    assert false, 'a payment for an account that does not exist is refused';
  exception when foreign_key_violation then null;
  end;
  raise notice 'ok 2: payments still need an existing account';
end \$\$;
SQL

# Self-hosted Docker has no payments table: 038 does nothing there.
"$PGBIN/createdb" -h 127.0.0.1 -p "$PORT" -U postgres selfhosted
SELF="$PGBIN/psql -h 127.0.0.1 -p $PORT -U postgres -d selfhosted -v ON_ERROR_STOP=1 -q -X"
$SELF -c "create schema auth; create table auth.users (id uuid primary key);"
$SELF -f "$MIGRATION"
$SELF -f "$MIGRATION"
$SELF <<SQL
do \$\$ begin
  assert to_regclass('public.payments') is null, 'self-hosted databases get no payments table';
  raise notice 'ok 3: a database without payments is left alone';
end \$\$;
SQL
echo "ALL MIGRATION 038 CHECKS PASSED"
