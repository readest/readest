-- Migration 037: Readest Cloud AI credits (X-Ray and the Context Dictionary).
-- Apply this migration to production Supabase BEFORE the code merges: the
-- owner runs it by hand. Self-hosted Docker runs it with the other migrations,
-- so every statement is idempotent.
--
-- A plan allows so many credits a week; the API works out what a request
-- costs from its tokens. The week starts at the first request after the last
-- one ended and lasts 7 days. Credits come from the plan first, then from
-- bought packs, whose credits last until used: what a week used beyond its
-- plan is taken from the packs when the next week starts.
--
-- A request starts while the reader has credits left and fewer than 8
-- requests running, and is charged when its reply ends, so the last one may
-- end beyond what was left. One that never reports back is charged the most
-- it could have cost once 5 minutes have passed.
--
-- RLS is on with no policies, and only the service role may run the
-- functions: the API is the only reader and writer.

CREATE TABLE IF NOT EXISTS public.ai_credits (
  user_id uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  cycle_started_at timestamp with time zone,
  cycle_credits_used numeric NOT NULL DEFAULT 0,
  pack_credits_used numeric NOT NULL DEFAULT 0,
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);
ALTER TABLE public.ai_credits ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.ai_calls (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  feature text NOT NULL,
  cycle_started_at timestamp with time zone NOT NULL,
  -- The most the request could cost; what it did cost, null while it runs.
  max_credits numeric NOT NULL DEFAULT 0,
  credits numeric,
  model text,
  input_tokens integer,
  output_tokens integer,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ai_calls_user_created ON public.ai_calls (user_id, created_at);
ALTER TABLE public.ai_calls ENABLE ROW LEVEL SECURITY;

-- Where a draft of this migration ran, it counted calls: the week starts
-- again in credits, and the calls it logged keep their tokens, at no credits.
ALTER TABLE public.ai_calls
  ADD COLUMN IF NOT EXISTS max_credits numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS credits numeric;
DO $$
BEGIN
  IF EXISTS (
    SELECT FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'ai_calls'
      AND column_name IN ('source', 'plan_calls', 'pack_calls')
  ) THEN
    UPDATE public.ai_calls SET credits = 0 WHERE credits IS NULL;
    ALTER TABLE public.ai_calls
      DROP COLUMN IF EXISTS source,
      DROP COLUMN IF EXISTS plan_calls,
      DROP COLUMN IF EXISTS pack_calls;
  END IF;
END
$$;
-- Every request looks for the reader's running ones; finished ones stay out.
CREATE INDEX IF NOT EXISTS idx_ai_calls_user_running
  ON public.ai_calls (user_id, created_at) WHERE credits IS NULL;
DROP TABLE IF EXISTS public.ai_call_quotas;
DROP FUNCTION IF EXISTS public.charge_ai_call(uuid, text, integer, integer);
DROP FUNCTION IF EXISTS public.charge_ai_call(uuid, text, integer, integer, integer);
DROP FUNCTION IF EXISTS public.finish_ai_call(bigint, text, integer, integer);

-- Starts a request that may cost up to p_max_credits. call_id is null when it
-- may not start: refused is 'credits' when the week and the packs are used
-- up, 'busy' while 8 requests are running.
CREATE OR REPLACE FUNCTION public.start_ai_call(
  p_user_id uuid,
  p_feature text,
  p_max_credits numeric,
  p_plan_credits numeric,
  p_pack_credits numeric
)
RETURNS TABLE (call_id bigint, refused text)
LANGUAGE plpgsql
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  q public.ai_credits;
  v_lost numeric;
  v_id bigint;
BEGIN
  INSERT INTO public.ai_credits (user_id) VALUES (p_user_id) ON CONFLICT DO NOTHING;
  SELECT * INTO q FROM public.ai_credits WHERE user_id = p_user_id FOR UPDATE;
  WITH lost AS (
    UPDATE public.ai_calls c
      SET credits = c.max_credits
      WHERE c.user_id = p_user_id AND c.credits IS NULL
        AND c.created_at < now() - interval '5 minutes'
      RETURNING c.max_credits, c.cycle_started_at
  )
  SELECT coalesce(sum(max_credits) FILTER (WHERE cycle_started_at = q.cycle_started_at), 0)
    INTO v_lost FROM lost;
  q.cycle_credits_used := q.cycle_credits_used + v_lost;
  IF q.cycle_started_at IS NULL OR q.cycle_started_at + interval '7 days' <= now() THEN
    q.pack_credits_used := q.pack_credits_used + greatest(q.cycle_credits_used - p_plan_credits, 0);
    q.cycle_started_at := now();
    q.cycle_credits_used := 0;
  END IF;
  UPDATE public.ai_credits
    SET cycle_started_at = q.cycle_started_at,
        cycle_credits_used = q.cycle_credits_used,
        pack_credits_used = q.pack_credits_used,
        updated_at = now()
    WHERE user_id = p_user_id;
  IF q.cycle_credits_used >= p_plan_credits + greatest(p_pack_credits - q.pack_credits_used, 0) THEN
    RETURN QUERY SELECT NULL::bigint, 'credits'::text;
    RETURN;
  END IF;
  IF (SELECT count(*) FROM public.ai_calls c WHERE c.user_id = p_user_id AND c.credits IS NULL) >= 8 THEN
    RETURN QUERY SELECT NULL::bigint, 'busy'::text;
    RETURN;
  END IF;
  INSERT INTO public.ai_calls (user_id, feature, cycle_started_at, max_credits)
    VALUES (p_user_id, p_feature, q.cycle_started_at, p_max_credits)
    RETURNING id INTO v_id;
  RETURN QUERY SELECT v_id, NULL::text;
END;
$$;

-- Charges a request what its reply cost, once it has ended, to the week it
-- started in while that week lasts.
CREATE OR REPLACE FUNCTION public.finish_ai_call(
  p_call_id bigint,
  p_credits numeric,
  p_model text,
  p_input_tokens integer,
  p_output_tokens integer
)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  c public.ai_calls;
BEGIN
  -- The reader's row first, as start_ai_call takes it, so the two never wait
  -- on each other.
  PERFORM FROM public.ai_credits q
    WHERE q.user_id = (SELECT user_id FROM public.ai_calls WHERE id = p_call_id)
    FOR UPDATE;
  UPDATE public.ai_calls
    SET credits = p_credits, model = p_model,
        input_tokens = p_input_tokens, output_tokens = p_output_tokens
    WHERE id = p_call_id AND credits IS NULL
    RETURNING * INTO c;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  UPDATE public.ai_credits q
    SET cycle_credits_used = q.cycle_credits_used + p_credits, updated_at = now()
    WHERE q.user_id = c.user_id AND q.cycle_started_at = c.cycle_started_at;
END;
$$;

-- Forgets a request the AI never answered: a running request has cost nothing.
CREATE OR REPLACE FUNCTION public.refund_ai_call(p_call_id bigint)
RETURNS void
LANGUAGE sql
SET search_path = ''
AS $$
  DELETE FROM public.ai_calls WHERE id = p_call_id AND credits IS NULL;
$$;

REVOKE ALL ON FUNCTION public.start_ai_call(uuid, text, numeric, numeric, numeric) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.finish_ai_call(bigint, numeric, text, integer, integer) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.refund_ai_call(bigint) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_ai_call(uuid, text, numeric, numeric, numeric) TO service_role;
GRANT EXECUTE ON FUNCTION public.finish_ai_call(bigint, numeric, text, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.refund_ai_call(bigint) TO service_role;
