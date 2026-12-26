-- Migration 039: a copy of a page event that brings the ext it lacks is kept.
--
-- App v0.12.26 kept reading speed on the device that measured it. Later
-- versions send that speed once, in the `ext` of the page events it was read in
-- (#9395), which the server mostly holds already. upsert_stat_pages and
-- upsert_stat_pages_as ignored a copy that wasn't strictly longer, so the speed
-- would be dropped without an error, and the app wouldn't send it again: apply
-- this before releasing or deploying an app that sends it.
--
-- A row without ext now takes the ext of any copy that has one, keeps the
-- longer duration, and gets a new updated_at, so other devices pull it again.
-- Each function is 036's with only the `duration` line and the WHERE changed.

CREATE OR REPLACE FUNCTION public.upsert_stat_pages(p_rows jsonb)
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  v_count integer;
BEGIN
  INSERT INTO public.stat_pages
    (user_id, book_hash, page, start_time, duration, total_pages, ext, updated_at, deleted_at)
  SELECT DISTINCT ON (r.book_hash, r.page, r.start_time)
    auth.uid(), r.book_hash, r.page, r.start_time,
    coalesce(r.duration, 0), coalesce(r.total_pages, 0), r.ext, now(), r.deleted_at
  FROM jsonb_to_recordset(p_rows) AS r(
    book_hash text, page integer, start_time bigint, duration integer,
    total_pages integer, ext jsonb, deleted_at timestamptz)
  ORDER BY r.book_hash, r.page, r.start_time, r.duration DESC NULLS LAST
  ON CONFLICT (user_id, book_hash, page, start_time) DO UPDATE
    SET duration = GREATEST(EXCLUDED.duration, stat_pages.duration),
        total_pages = EXCLUDED.total_pages,
        ext = COALESCE(EXCLUDED.ext, stat_pages.ext),
        updated_at = EXCLUDED.updated_at,
        deleted_at = EXCLUDED.deleted_at
    WHERE EXCLUDED.duration > stat_pages.duration
       OR (stat_pages.ext IS NULL AND EXCLUDED.ext IS NOT NULL);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.upsert_stat_pages_as(p_user uuid, p_rows jsonb)
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_count integer;
BEGIN
  INSERT INTO public.stat_pages
    (user_id, book_hash, page, start_time, duration, total_pages, ext, updated_at, deleted_at)
  SELECT DISTINCT ON (r.book_hash, r.page, r.start_time)
    p_user, r.book_hash, r.page, r.start_time,
    coalesce(r.duration, 0), coalesce(r.total_pages, 0), r.ext, now(), r.deleted_at
  FROM jsonb_to_recordset(p_rows) AS r(
    book_hash text, page integer, start_time bigint, duration integer,
    total_pages integer, ext jsonb, deleted_at timestamptz)
  ORDER BY r.book_hash, r.page, r.start_time, r.duration DESC NULLS LAST
  ON CONFLICT (user_id, book_hash, page, start_time) DO UPDATE
    SET duration = GREATEST(EXCLUDED.duration, stat_pages.duration),
        total_pages = EXCLUDED.total_pages,
        ext = COALESCE(EXCLUDED.ext, stat_pages.ext),
        updated_at = EXCLUDED.updated_at,
        deleted_at = EXCLUDED.deleted_at
    WHERE EXCLUDED.duration > stat_pages.duration
       OR (stat_pages.ext IS NULL AND EXCLUDED.ext IS NOT NULL);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;
