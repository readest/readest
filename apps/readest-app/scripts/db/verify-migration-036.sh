#!/usr/bin/env bash
# Verify migration 036: a longer copy of a page event that carries no `ext`
# keeps the stored one, through upsert_stat_pages and upsert_stat_pages_as,
# against a throwaway local PostgreSQL 15. Same setup as
# verify-migration-020.sh (PGBIN, Supabase-shaped stub). Without PostgreSQL 15
# installed, run it in the Supabase image:
#
#   docker run --rm --user postgres --entrypoint bash -e PGBIN=/usr/bin \
#     -v "$PWD":/repo:ro supabase/postgres:15.8.1.085 \
#     /repo/apps/readest-app/scripts/db/verify-migration-036.sh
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
  echo "verify-migration-036: PostgreSQL 15 binaries not found; set PGBIN" >&2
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

$PSQL <<SQL
create schema auth;
create table auth.users (id uuid primary key);
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create function auth.uid() returns uuid language sql stable
  as \$\$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid \$\$;
grant usage on schema public to anon, authenticated, service_role;
grant usage on schema auth to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
insert into auth.users values ('$U1'), ('$U2');
SQL
for m in 014_add_reading_stats 019_stat_pages_upsert_rpc 020_stat_archives 021_stat_archive_row_cap 036_stat_pages_keep_ext; do
  $PSQL -f "$MIGRATIONS/$m.sql"
done

# One page event, then a longer copy without ext, then a longer one with its own.
page() { echo "[{\"book_hash\":\"b\",\"page\":1,\"start_time\":100,\"duration\":$1,\"total_pages\":9${2:+,\"ext\":$2}}]"; }
EN='{"speed":[{"lang":"en"}]}'
FR='{"speed":[{"lang":"fr"}]}'

$PSQL <<SQL
set role authenticated;
select set_config('request.jwt.claim.sub', '$U1', false);
select public.upsert_stat_pages('$(page 30 "$EN")');
select public.upsert_stat_pages('$(page 45)');
do \$\$ begin
  assert (select duration from public.stat_pages) = 45, 'the longer copy replaces the row';
  assert (select ext from public.stat_pages) = '$EN'::jsonb, 'upsert_stat_pages keeps ext a longer copy lacks';
end \$\$;
select public.upsert_stat_pages('$(page 60 "$FR")');
do \$\$ begin
  assert (select ext from public.stat_pages) = '$FR'::jsonb, 'a longer copy with ext replaces it';
  raise notice 'ok 1: upsert_stat_pages';
end \$\$;
reset role;

set role service_role;
select public.upsert_stat_pages_as('$U2', '$(page 30 "$EN")');
select public.upsert_stat_pages_as('$U2', '$(page 45)');
do \$\$ begin
  assert (select ext from public.stat_pages where user_id = '$U2') = '$EN'::jsonb,
    'upsert_stat_pages_as keeps ext a longer copy lacks';
  raise notice 'ok 2: upsert_stat_pages_as';
end \$\$;
reset role;
SQL
echo "ALL MIGRATION 036 CHECKS PASSED"
