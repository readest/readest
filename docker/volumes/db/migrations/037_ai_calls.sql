-- Migration 037: Readest Cloud AI calls (X-Ray first).
-- Apply this migration to production Supabase BEFORE the code merges: the
-- owner runs it by hand. Self-hosted Docker runs it with the other migrations,
-- so every statement is idempotent.
--
-- A plan allows so many calls a week. The week starts at the first call after
-- the last one ended and lasts 7 days. Calls are taken from the plan first,
-- then from bought packs, whose calls last until used; a request may take
-- several, split across both. Each request is logged with its tokens; readers
-- only see the calls.
--
-- RLS is on with no policies, and only the service role may run the
-- functions: the API is the only reader and writer.

CREATE TABLE IF NOT EXISTS public.ai_call_quotas (
  user_id uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  cycle_started_at timestamp with time zone,
  cycle_calls integer NOT NULL DEFAULT 0,
  pack_calls_used integer NOT NULL DEFAULT 0,
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);
ALTER TABLE public.ai_call_quotas ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.ai_calls (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  feature text NOT NULL,
  plan_calls integer NOT NULL DEFAULT 0,
  pack_calls integer NOT NULL DEFAULT 0,
  cycle_started_at timestamp with time zone NOT NULL,
  model text,
  input_tokens integer,
  output_tokens integer,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ai_calls_user_created ON public.ai_calls (user_id, created_at);
ALTER TABLE public.ai_calls ENABLE ROW LEVEL SECURITY;

-- Where a first draft of this migration ran, with one call a request: its
-- calls keep where they came from.
ALTER TABLE public.ai_calls
  ADD COLUMN IF NOT EXISTS plan_calls integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS pack_calls integer NOT NULL DEFAULT 0;
DO $$
BEGIN
  IF EXISTS (
    SELECT FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'ai_calls' AND column_name = 'source'
  ) THEN
    UPDATE public.ai_calls
      SET plan_calls = (source = 'plan')::integer, pack_calls = (source = 'pack')::integer;
    ALTER TABLE public.ai_calls DROP COLUMN source;
  END IF;
END
$$;
DROP FUNCTION IF EXISTS public.charge_ai_call(uuid, text, integer, integer);

-- Takes a request's calls: from the plan while the week has some left, the
-- rest from the packs. call_id is null when not enough are left, and nothing
-- is written then.
CREATE OR REPLACE FUNCTION public.charge_ai_call(
  p_user_id uuid,
  p_feature text,
  p_calls integer,
  p_plan_calls integer,
  p_pack_calls integer
)
RETURNS TABLE (
  call_id bigint,
  cycle_started_at timestamp with time zone,
  cycle_calls integer,
  pack_calls_used integer
)
LANGUAGE plpgsql
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  q public.ai_call_quotas;
  v_plan integer;
  v_pack integer;
  v_id bigint;
BEGIN
  INSERT INTO public.ai_call_quotas (user_id) VALUES (p_user_id) ON CONFLICT DO NOTHING;
  SELECT * INTO q FROM public.ai_call_quotas WHERE user_id = p_user_id FOR UPDATE;
  IF q.cycle_started_at IS NULL OR q.cycle_started_at + interval '7 days' <= now() THEN
    q.cycle_started_at := now();
    q.cycle_calls := 0;
  END IF;
  v_plan := least(p_calls, greatest(p_plan_calls - q.cycle_calls, 0));
  v_pack := p_calls - v_plan;
  IF v_pack > greatest(p_pack_calls - q.pack_calls_used, 0) THEN
    RETURN QUERY SELECT NULL::bigint, q.cycle_started_at, q.cycle_calls, q.pack_calls_used;
    RETURN;
  END IF;
  q.cycle_calls := q.cycle_calls + v_plan;
  q.pack_calls_used := q.pack_calls_used + v_pack;
  UPDATE public.ai_call_quotas
    SET cycle_started_at = q.cycle_started_at,
        cycle_calls = q.cycle_calls,
        pack_calls_used = q.pack_calls_used,
        updated_at = now()
    WHERE user_id = p_user_id;
  INSERT INTO public.ai_calls (user_id, feature, plan_calls, pack_calls, cycle_started_at)
    VALUES (p_user_id, p_feature, v_plan, v_pack, q.cycle_started_at)
    RETURNING id INTO v_id;
  RETURN QUERY SELECT v_id, q.cycle_started_at, q.cycle_calls, q.pack_calls_used;
END;
$$;

-- Records what a request took, once its reply has ended.
CREATE OR REPLACE FUNCTION public.finish_ai_call(
  p_call_id bigint,
  p_model text,
  p_input_tokens integer,
  p_output_tokens integer
)
RETURNS void
LANGUAGE sql
SET search_path = ''
AS $$
  UPDATE public.ai_calls
    SET model = p_model, input_tokens = p_input_tokens, output_tokens = p_output_tokens
    WHERE id = p_call_id;
$$;

-- Gives back the calls of a request the AI never answered. Plan calls go back
-- to their week only while that week lasts.
CREATE OR REPLACE FUNCTION public.refund_ai_call(p_call_id bigint)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  c public.ai_calls;
BEGIN
  DELETE FROM public.ai_calls WHERE id = p_call_id RETURNING * INTO c;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  UPDATE public.ai_call_quotas q
    SET cycle_calls = CASE
          WHEN q.cycle_started_at = c.cycle_started_at
            THEN greatest(q.cycle_calls - c.plan_calls, 0)
          ELSE q.cycle_calls
        END,
        pack_calls_used = greatest(q.pack_calls_used - c.pack_calls, 0),
        updated_at = now()
    WHERE q.user_id = c.user_id;
END;
$$;

REVOKE ALL ON FUNCTION public.charge_ai_call(uuid, text, integer, integer, integer) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.finish_ai_call(bigint, text, integer, integer) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.refund_ai_call(bigint) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.charge_ai_call(uuid, text, integer, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.finish_ai_call(bigint, text, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.refund_ai_call(bigint) TO service_role;
