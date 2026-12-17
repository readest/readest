-- Migration 036: a longer copy of a page event keeps the ext it doesn't carry.
--
-- Readest's page events carry reading speed in `ext` (#8023). KOReader and
-- older app versions push events without it. upsert_stat_pages and
-- upsert_stat_pages_as replace a row when the incoming copy is strictly
-- longer, and used to replace `ext` with NULL too. Keep the stored `ext` when
-- the incoming copy has none; a copy that carries its own still replaces it.
-- Each function is 019's / 020's with only the `ext` line changed.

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
    SET duration = EXCLUDED.duration,
        total_pages = EXCLUDED.total_pages,
        ext = COALESCE(EXCLUDED.ext, stat_pages.ext),
        updated_at = EXCLUDED.updated_at,
        deleted_at = EXCLUDED.deleted_at
    WHERE EXCLUDED.duration > stat_pages.duration;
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
    SET duration = EXCLUDED.duration,
        total_pages = EXCLUDED.total_pages,
        ext = COALESCE(EXCLUDED.ext, stat_pages.ext),
        updated_at = EXCLUDED.updated_at,
        deleted_at = EXCLUDED.deleted_at
    WHERE EXCLUDED.duration > stat_pages.duration;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;
