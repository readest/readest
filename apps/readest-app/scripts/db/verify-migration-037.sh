#!/usr/bin/env bash
# Verify migration 037: Readest Cloud AI credits. A request starts while the
# reader has credits left and fewer than 8 requests running, is charged when
# its reply ends, and is charged the most it could have cost when it never
# reports back. What a week uses beyond its plan comes from the packs, and a
# week starts again 7 days after its first call. Against a throwaway local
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
U2=00000000-0000-0000-0000-000000000002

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
insert into auth.users values ('$U1'), ('$U2');
SQL
# Twice: self-hosted Docker applies every migration again.
$PSQL -f "$MIGRATIONS/037_ai_credits.sql"
$PSQL -f "$MIGRATIONS/037_ai_credits.sql"

# In a second database, a draft of this migration that counted calls: applying
# 037 replaces it and keeps the calls it logged, with their tokens.
"$PGBIN/createdb" -h 127.0.0.1 -p "$PORT" -U postgres draft
DRAFT="$PGBIN/psql -h 127.0.0.1 -p $PORT -U postgres -d draft -v ON_ERROR_STOP=1 -q -X"
$DRAFT <<SQL
create schema auth;
create table auth.users (id uuid primary key);
insert into auth.users values ('$U1');
create table public.ai_call_quotas (
  user_id uuid primary key references auth.users (id) on delete cascade,
  cycle_started_at timestamp with time zone,
  cycle_calls integer not null default 0,
  pack_calls_used integer not null default 0,
  updated_at timestamp with time zone not null default now()
);
create table public.ai_calls (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  feature text not null,
  plan_calls integer not null default 0,
  pack_calls integer not null default 0,
  cycle_started_at timestamp with time zone not null,
  model text,
  input_tokens integer,
  output_tokens integer,
  created_at timestamp with time zone not null default now()
);
create function public.charge_ai_call(uuid, text, integer, integer, integer) returns void language sql as '';
create function public.finish_ai_call(bigint, text, integer, integer) returns void language sql as '';
insert into public.ai_call_quotas (user_id, cycle_started_at, cycle_calls) values ('$U1', now(), 1);
insert into public.ai_calls (user_id, feature, plan_calls, cycle_started_at, input_tokens, output_tokens)
  values ('$U1', 'xray', 1, now(), 3170, 1120);
SQL
$DRAFT -f "$MIGRATIONS/037_ai_credits.sql"
$DRAFT -f "$MIGRATIONS/037_ai_credits.sql"
$DRAFT <<SQL
do \$\$ begin
  assert to_regclass('public.ai_call_quotas') is null and to_regclass('public.ai_credits') is not null,
    'the week counted in calls is gone, and one in credits takes its place';
  assert not exists (select from information_schema.columns where table_name = 'ai_calls'
                     and column_name in ('source', 'plan_calls', 'pack_calls')), 'calls are no longer counted';
  assert (select (input_tokens, output_tokens, credits) from public.ai_calls) = (3170, 1120, 0::numeric),
    'a logged call keeps its tokens, at no credits, and is not left running';
  assert not exists (select from pg_proc where proname = 'charge_ai_call')
    and (select array_agg(pronargs) from pg_proc where proname = 'finish_ai_call') = '{5}',
    'only the functions of credits are left';
  raise notice 'ok 0: a draft that counted calls upgraded';
end \$\$;
SQL

$PSQL <<SQL
set role service_role;
create temp table took (n int, call_id bigint, refused text);
-- A plan of 2 credits a week and a pack of 1. A request starts with nothing
-- charged and pays what its reply cost when it ends.
insert into took select 1, * from public.start_ai_call('$U1', 'xray', 4.4, 2, 1);
do \$\$ begin
  assert (select (credits, max_credits) from public.ai_calls) is not distinct from (null::numeric, 4.4), 'a running request is charged nothing yet';
  assert (select cycle_credits_used from public.ai_credits where user_id = '$U1') = 0, 'nor is the week';
end \$\$;
select public.finish_ai_call((select call_id from took where n = 1), 0.877, 'gemini-3.8-flash', 3170, 1120);
do \$\$ begin
  assert (select (credits, model, input_tokens, output_tokens) from public.ai_calls
          where id = (select call_id from took where n = 1)) = (0.877, 'gemini-3.8-flash'::text, 3170, 1120),
    'a finished request records its cost, model and tokens';
  assert (select cycle_credits_used from public.ai_credits where user_id = '$U1') = 0.877, 'the week pays it';
  raise notice 'ok 1: charged when the reply ends';
end \$\$;

-- A request that starts with credits left may end beyond them; then nothing
-- more starts until a pack has some.
insert into took select 2, * from public.start_ai_call('$U1', 'xray', 4.4, 2, 1);
select public.finish_ai_call((select call_id from took where n = 2), 2.5, 'gemini-3.8-flash', 5000, 4000);
insert into took select 3, * from public.start_ai_call('$U1', 'xray', 4.4, 2, 1);
insert into took select 4, * from public.start_ai_call('$U1', 'xray', 4.4, 2, 5);
do \$\$ begin
  assert (select cycle_credits_used from public.ai_credits where user_id = '$U1') = 3.377, 'the last request may overdraw';
  assert (select (call_id, refused) from took where n = 3) is not distinct from (null::bigint, 'credits'::text),
    'nothing starts once the week and the packs are used up';
  assert (select call_id is not null and refused is null from took where n = 4), 'a pack with credits left lets it start';
  assert (select count(*) from public.ai_calls where user_id = '$U1') = 3, 'a refused request is not logged';
  raise notice 'ok 2: plan, then packs, then refused';
end \$\$;

select public.refund_ai_call((select call_id from took where n = 4));
select public.refund_ai_call((select call_id from took where n = 4));
select public.refund_ai_call((select call_id from took where n = 1));
do \$\$ begin
  assert (select count(*) from public.ai_calls where user_id = '$U1') = 2, 'a refunded request is no longer logged';
  assert (select cycle_credits_used from public.ai_credits where user_id = '$U1') = 3.377,
    'a refund charges nothing, and a finished request keeps its charge';
  raise notice 'ok 3: refunds';
end \$\$;

-- The week began 8 days ago: the next request starts a new one, its use
-- beyond the plan comes from the packs, and a request of the old week that
-- ends now leaves the new one alone.
insert into took select 5, * from public.start_ai_call('$U1', 'xray', 4.4, 2, 5);
update public.ai_credits set cycle_started_at = cycle_started_at - interval '8 days';
update public.ai_calls set cycle_started_at = cycle_started_at - interval '8 days';
insert into took select 6, * from public.start_ai_call('$U1', 'xray', 4.4, 2, 5);
select public.finish_ai_call((select call_id from took where n = 5), 1, 'gemini-3.8-flash', 2000, 1600);
select public.finish_ai_call((select call_id from took where n = 6), 0.5, 'gemini-3.8-flash', 1000, 800);
do \$\$ begin
  assert (select (cycle_credits_used, pack_credits_used) from public.ai_credits where user_id = '$U1') = (0.5, 1.377),
    'a new week after 7 days; the old one''s use beyond the plan came from the packs';
  assert (select cycle_started_at > now() - interval '1 minute' from public.ai_credits where user_id = '$U1'),
    'the new week starts now';
  raise notice 'ok 4: a new week';
end \$\$;

-- At most 8 requests run at once. One that never reports back stops counting
-- after 5 minutes and is charged the most it could have cost.
insert into took select 100 + i, s.call_id, s.refused
  from generate_series(1, 8) i, lateral public.start_ai_call('$U2', 'xray', 0.6 + 0 * i, 100, 0) s;
insert into took select 109, * from public.start_ai_call('$U2', 'dictionary', 0.6, 100, 0);
select public.refund_ai_call((select call_id from took where n = 101));
insert into took select 110, * from public.start_ai_call('$U2', 'dictionary', 0.6, 100, 0);
do \$\$ begin
  assert (select (call_id, refused) from took where n = 109) is not distinct from (null::bigint, 'busy'::text), 'a ninth request waits';
  assert (select call_id is not null from took where n = 110), 'one starts again when another ends';
end \$\$;
update public.ai_calls set created_at = created_at - interval '6 minutes' where user_id = '$U2';
insert into took select 111, * from public.start_ai_call('$U2', 'dictionary', 0.6, 100, 0);
select public.finish_ai_call((select call_id from took where n = 102), 0.1, 'gemini-3.8-flash', 500, 100);
do \$\$ begin
  assert (select call_id is not null from took where n = 111), 'requests that never reported back no longer count';
  assert (select cycle_credits_used from public.ai_credits where user_id = '$U2') = 4.8,
    'each is charged the most it could have cost, and reporting back late changes nothing';
  assert (select count(*) from public.ai_calls where user_id = '$U2' and credits = 0.6) = 8, 'and records it';
  raise notice 'ok 5: 8 at once, and requests that never report back';
end \$\$;
reset role;

set role authenticated;
do \$\$ begin
  perform public.start_ai_call('$U1', 'xray', 0.1, 500, 0);
  assert false, 'a signed-in reader must not start a request';
exception when insufficient_privilege then
  raise notice 'ok 6: only the service role charges credits';
end \$\$;
reset role;
SQL
# A reader with a long history: every request looks for their running ones,
# and finds them without reading through the history.
U3=00000000-0000-0000-0000-000000000003
$PSQL <<SQL
insert into auth.users values ('$U3');
insert into public.ai_calls (user_id, feature, cycle_started_at, credits)
  select '$U3', 'xray', now(), 0.5 from generate_series(1, 20000);
insert into public.ai_calls (user_id, feature, cycle_started_at) values ('$U3', 'xray', now());
analyze public.ai_calls;
SQL
PLAN=$($PSQL -At -c "explain select count(*) from public.ai_calls c where c.user_id = '$U3' and c.credits is null")
if ! grep -q idx_ai_calls_user_running <<<"$PLAN"; then
  echo "running requests are found by reading the history: $PLAN" >&2
  exit 1
fi
echo "ok 7: running requests have their own index"
echo "ALL MIGRATION 037 CHECKS PASSED"
