-- Migration 036: reading speed sync (#8023).
-- Deploy this migration and the /api/sync/speeds route before releasing
-- clients that push reading speed.
--
-- One row per book, language and unit for each quarter hour a device read in,
-- keyed by the start of that device's first speed sample there (epoch ms), so
-- two devices never share a key. A row only grows while its quarter hour lasts:
-- the push keeps the longer copy. About four rows per hour of reading, against
-- one stat_pages row per page, so the table needs no archive.
--
-- updated_at is stamped by the server on every write and is the pull cursor,
-- paged by the (updated_at, book_hash, start_time_ms) keyset. A book's speed is
-- deleted with its statistics through stat_books.deleted_at: the pull flags
-- rows that started before it.

CREATE TABLE IF NOT EXISTS public.stat_speeds (
  user_id uuid NOT NULL,
  book_hash text NOT NULL,
  start_time_ms bigint NOT NULL,
  lang text NOT NULL DEFAULT '',
  unit text NOT NULL,
  count integer NOT NULL,
  duration_ms integer NOT NULL,
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT stat_speeds_pkey PRIMARY KEY (user_id, book_hash, start_time_ms),
  CONSTRAINT stat_speeds_unit_check CHECK (unit IN ('characters', 'words')),
  CONSTRAINT stat_speeds_positive_check CHECK (count > 0 AND duration_ms > 0),
  CONSTRAINT stat_speeds_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users (id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_stat_speeds_user_updated
  ON public.stat_speeds (user_id, updated_at, book_hash, start_time_ms);

ALTER TABLE public.stat_speeds ENABLE ROW LEVEL SECURITY;

CREATE POLICY stat_speeds_select ON public.stat_speeds FOR SELECT TO authenticated USING ((SELECT auth.uid()) = user_id);
CREATE POLICY stat_speeds_insert ON public.stat_speeds FOR INSERT TO authenticated WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY stat_speeds_update ON public.stat_speeds FOR UPDATE TO authenticated USING ((SELECT auth.uid()) = user_id);
CREATE POLICY stat_speeds_delete ON public.stat_speeds FOR DELETE TO authenticated USING ((SELECT auth.uid()) = user_id);

-- New keys are inserted; an existing key is overwritten only when the incoming
-- duration is strictly longer. Duplicate keys inside one batch collapse to the
-- longest so the statement never affects a row twice. user_id and updated_at
-- are stamped here, never taken from the payload. SECURITY INVOKER keeps the
-- RLS policies above in force.
CREATE OR REPLACE FUNCTION public.upsert_stat_speeds(p_rows jsonb)
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_count integer;
BEGIN
  INSERT INTO public.stat_speeds
    (user_id, book_hash, start_time_ms, lang, unit, count, duration_ms, updated_at)
  SELECT DISTINCT ON (r.book_hash, r.start_time_ms)
    auth.uid(), r.book_hash, r.start_time_ms, coalesce(r.lang, ''), r.unit,
    r.count, r.duration_ms, now()
  FROM jsonb_to_recordset(p_rows) AS r(
    book_hash text, start_time_ms bigint, lang text, unit text, count integer,
    duration_ms integer)
  ORDER BY r.book_hash, r.start_time_ms, r.duration_ms DESC
  ON CONFLICT (user_id, book_hash, start_time_ms) DO UPDATE
    SET lang = EXCLUDED.lang,
        unit = EXCLUDED.unit,
        count = EXCLUDED.count,
        duration_ms = EXCLUDED.duration_ms,
        updated_at = EXCLUDED.updated_at
    WHERE EXCLUDED.duration_ms > stat_speeds.duration_ms;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.upsert_stat_speeds(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_stat_speeds(jsonb) TO authenticated;
