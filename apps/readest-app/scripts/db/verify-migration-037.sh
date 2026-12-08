#!/usr/bin/env bash
# Verify migration 037: AI calls are taken from the plan's week, then from the
# packs, a request of several calls split across both, refused when not enough
# are left, refunded to where they came from, and a week starts again 7 days
# after its first call. Against a throwaway local
# PostgreSQL 15, same setup as verify-migration-036.sh. Without PostgreSQL 15
# installed, run it in the Supabase image:
#
#   docker run --rm --user postgres --entrypoint bash -e PGBIN=/usr/bin \
#     -v "$PWD":/repo:ro supabase/postgres:15.8.1.085 \
#     /repo/apps/readest-app/scripts/db/verify-migration-037.sh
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
  echo "verify-migration-037: PostgreSQL 15 binaries not found; set PGBIN" >&2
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

$PSQL <<SQL
create schema auth;
create table auth.users (id uuid primary key);
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
grant usage on schema public to anon, authenticated, service_role;
grant usage on schema auth to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
insert into auth.users values ('$U1');
SQL
# Twice: self-hosted Docker applies every migration again.
$PSQL -f "$MIGRATIONS/037_ai_calls.sql"
$PSQL -f "$MIGRATIONS/037_ai_calls.sql"

# In a second database, the table of a first draft of this migration, with a
# call from the plan and one from a pack: applying 037 keeps where they came
# from.
"$PGBIN/createdb" -h 127.0.0.1 -p "$PORT" -U postgres draft
DRAFT="$PGBIN/psql -h 127.0.0.1 -p $PORT -U postgres -d draft -v ON_ERROR_STOP=1 -q -X"
$DRAFT <<SQL
create schema auth;
create table auth.users (id uuid primary key);
insert into auth.users values ('$U1');
create table public.ai_calls (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  feature text not null,
  source text not null check (source in ('plan', 'pack')),
  cycle_started_at timestamp with time zone not null,
  model text,
  input_tokens integer,
  output_tokens integer,
  created_at timestamp with time zone not null default now()
);
insert into public.ai_calls (user_id, feature, source, cycle_started_at)
  values ('$U1', 'xray', 'plan', now()), ('$U1', 'xray', 'pack', now());
SQL
$DRAFT -f "$MIGRATIONS/037_ai_calls.sql"
$DRAFT -f "$MIGRATIONS/037_ai_calls.sql"
$DRAFT <<SQL
do \$\$ begin
  assert (select string_agg(plan_calls || '+' || pack_calls, ',' order by id) from public.ai_calls) = '1+0,0+1',
    'the calls of a first draft keep where they came from';
  assert not exists (select from information_schema.columns where table_name = 'ai_calls' and column_name = 'source'),
    'the first draft''s source is gone';
  assert (select count(*) from pg_proc where proname = 'charge_ai_call') = 1, 'only the new charge_ai_call is left';
  raise notice 'ok 0: a first draft upgraded';
end \$\$;
SQL


$PSQL <<SQL
set role service_role;
create temp table took (n int, call_id bigint, cycle_calls int, pack_calls_used int);
-- A plan of 2 calls a week and a pack of 1, a call a request: plan, plan,
-- pack, then refused.
insert into took select 1, call_id, cycle_calls, pack_calls_used from public.charge_ai_call('$U1', 'xray', 1, 2, 1);
insert into took select 2, call_id, cycle_calls, pack_calls_used from public.charge_ai_call('$U1', 'xray', 1, 2, 1);
insert into took select 3, call_id, cycle_calls, pack_calls_used from public.charge_ai_call('$U1', 'xray', 1, 2, 1);
insert into took select 4, call_id, cycle_calls, pack_calls_used from public.charge_ai_call('$U1', 'xray', 1, 2, 1);
do \$\$ begin
  assert (select string_agg(coalesce(c.plan_calls || '+' || c.pack_calls, 'refused'), ',' order by t.n)
          from took t left join public.ai_calls c on c.id = t.call_id) = '1+0,1+0,0+1,refused',
    'the plan first, then the pack, then refused';
  assert (select cycle_calls from took where n = 4) = 2 and (select pack_calls_used from took where n = 4) = 1,
    'a refused call reports the week and the pack as they are';
  assert (select count(*) from public.ai_calls) = 3, 'a refused call is not logged';
  raise notice 'ok 1: plan, then pack, then refused';
end \$\$;

select public.finish_ai_call((select call_id from took where n = 1), 'gemini-3.8-flash', 3170, 1120);
do \$\$ begin
  assert (select (model, input_tokens, output_tokens) from public.ai_calls where id = (select call_id from took where n = 1))
    = ('gemini-3.8-flash'::text, 3170, 1120), 'the tokens of a call are recorded';
  raise notice 'ok 2: tokens recorded';
end \$\$;

select public.refund_ai_call((select call_id from took where n = 2));
select public.refund_ai_call((select call_id from took where n = 3));
select public.refund_ai_call((select call_id from took where n = 3));
do \$\$ begin
  assert (select (cycle_calls, pack_calls_used) from public.ai_call_quotas) = (1, 0),
    'a refund goes back to the plan or the pack it came from, once';
  assert (select count(*) from public.ai_calls) = 1, 'a refunded call is no longer logged';
  raise notice 'ok 3: refunds';
end \$\$;

-- The week began 8 days ago: the next call starts a new one, and a refund of
-- a call from the old week leaves the new one alone.
insert into took select 5, call_id, cycle_calls, pack_calls_used from public.charge_ai_call('$U1', 'xray', 1, 2, 1);
update public.ai_call_quotas set cycle_started_at = cycle_started_at - interval '8 days';
update public.ai_calls set cycle_started_at = cycle_started_at - interval '8 days';
insert into took select 6, call_id, cycle_calls, pack_calls_used from public.charge_ai_call('$U1', 'xray', 1, 2, 1);
select public.refund_ai_call((select call_id from took where n = 5));
do \$\$ begin
  assert (select (c.plan_calls, t.cycle_calls) from took t join public.ai_calls c on c.id = t.call_id where t.n = 6)
    = (1, 1), 'a new week starts after 7 days';
  assert (select cycle_calls from public.ai_call_quotas) = 1, 'a refund from an ended week leaves the new one';
  assert (select cycle_started_at > now() - interval '1 minute' from public.ai_call_quotas), 'the new week starts now';
  raise notice 'ok 4: a new week';
end \$\$;

-- The week has 1 of its 2 calls left and the pack 5: a request of 3 takes
-- that 1 and 2 from the pack; one of 10 is refused whole.
insert into took select 7, call_id, cycle_calls, pack_calls_used from public.charge_ai_call('$U1', 'xray', 3, 2, 5);
insert into took select 8, call_id, cycle_calls, pack_calls_used from public.charge_ai_call('$U1', 'xray', 10, 2, 5);
do \$\$ begin
  assert (select (plan_calls, pack_calls) from public.ai_calls where id = (select call_id from took where n = 7))
    = (1, 2), 'a request of several calls takes the week first, then the pack';
  assert (select call_id from took where n = 8) is null
    and (select (cycle_calls, pack_calls_used) from took where n = 8) = (2, 2),
    'a request of more calls than are left is refused whole';
  assert (select count(*) from public.ai_calls) = 3, 'a refused request is not logged';
  raise notice 'ok 5: several calls in one request';
end \$\$;
select public.refund_ai_call((select call_id from took where n = 7));
do \$\$ begin
  assert (select (cycle_calls, pack_calls_used) from public.ai_call_quotas) = (1, 0),
    'a refund gives every call of a request back where it came from';
  raise notice 'ok 6: a refund of several calls';
end \$\$;
reset role;

set role authenticated;
do \$\$ begin
  perform public.charge_ai_call('$U1', 'xray', 1, 500, 0);
  assert false, 'a signed-in reader must not charge calls';
exception when insufficient_privilege then
  raise notice 'ok 7: only the service role charges calls';
end \$\$;
reset role;
SQL
echo "ALL MIGRATION 037 CHECKS PASSED"
