#!/usr/bin/env bash
# Verify migration 039: a page event stored without `ext` takes the ext of a
# copy that isn't longer, through upsert_stat_pages and upsert_stat_pages_as,
# and everything 036 did still holds, against a throwaway local PostgreSQL 15.
# Same setup as verify-migration-020.sh (PGBIN, Supabase-shaped stub). Without
# PostgreSQL 15 installed, run it in the Supabase image:
#
#   docker run --rm --user postgres --entrypoint bash -e PGBIN=/usr/bin \
#     -v "$PWD":/repo:ro supabase/postgres:15.8.1.085 \
#     /repo/apps/readest-app/scripts/db/verify-migration-039.sh
#
# FILL_EXT= leaves 039 out, to see the checks fail without it.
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
for m in 014_add_reading_stats 019_stat_pages_upsert_rpc 020_stat_archives 021_stat_archive_row_cap 036_stat_pages_keep_ext ${FILL_EXT-039_stat_pages_fill_ext}; do
  $PSQL -f "$MIGRATIONS/$m.sql"
done

# A page event: page <duration> [ext]
page() { echo "[{\"book_hash\":\"b\",\"page\":1,\"start_time\":100,\"duration\":$1,\"total_pages\":9,\"ext\":${2:-null}}]"; }
EN='{"speed":[{"lang":"en"}]}'
FR='{"speed":[{"lang":"fr"}]}'

# checks <function call up to the rows> <user> <name>
checks() {
  cat <<SQL
select $1'$(page 45)');
update public.stat_pages set updated_at = 'epoch' where user_id = '$2';
select $1'$(page 45)');
do \$\$ begin
  assert (select updated_at from public.stat_pages where user_id = '$2') = 'epoch', '$3: the same copy changes nothing';
end \$\$;
select $1'$(page 45 "$EN")');
do \$\$ begin
  assert (select ext from public.stat_pages where user_id = '$2') = '$EN'::jsonb, '$3: an equal copy fills a missing ext';
  assert (select updated_at from public.stat_pages where user_id = '$2') > 'epoch', '$3: a filled row is pulled again';
end \$\$;
update public.stat_pages set updated_at = 'epoch' where user_id = '$2';
select $1'$(page 45 "$FR")');
select $1'$(page 30 "$FR")');
do \$\$ begin
  assert (select ext from public.stat_pages where user_id = '$2') = '$EN'::jsonb, '$3: a copy that is not longer never replaces ext';
  assert (select updated_at from public.stat_pages where user_id = '$2') = 'epoch', '$3: nor touches the row';
end \$\$;
select $1'$(page 60)');
do \$\$ begin
  assert (select duration from public.stat_pages where user_id = '$2') = 60, '$3: a longer copy still wins';
  assert (select ext from public.stat_pages where user_id = '$2') = '$EN'::jsonb, '$3: and keeps the ext it lacks';
end \$\$;
update public.stat_pages set ext = null where user_id = '$2';
select $1'$(page 30 "$FR")');
do \$\$ begin
  assert (select ext from public.stat_pages where user_id = '$2') = '$FR'::jsonb, '$3: a shorter copy fills a missing ext';
  assert (select duration from public.stat_pages where user_id = '$2') = 60, '$3: and keeps the longer duration';
end \$\$;
SQL
}

$PSQL >/dev/null <<SQL
set role authenticated;
select set_config('request.jwt.claim.sub', '$U1', false);
$(checks "public.upsert_stat_pages(" "$U1" upsert_stat_pages)
reset role;
set role service_role;
$(checks "public.upsert_stat_pages_as('$U2', " "$U2" upsert_stat_pages_as)
reset role;
do \$\$ begin
  assert not has_function_privilege('authenticated', 'public.upsert_stat_pages_as(uuid, jsonb)', 'execute'),
    'authenticated still cannot call upsert_stat_pages_as';
end \$\$;
SQL
echo "ALL MIGRATION 039 CHECKS PASSED"
