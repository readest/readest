-- Migration 041: the MCP server (/api/mcp, #2260), which lets an AI app the
-- user connects read their library, progress, highlights and notes.
--
-- Only the /api/mcp routes use the table and the functions, as the service
-- role. Apply before the web deploy that ships those routes.

-- One key per account. A new key replaces the old one.
CREATE TABLE IF NOT EXISTS public.mcp_keys (
  user_id     uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  key_hash    text NOT NULL UNIQUE,  -- sha256 hex; the key itself is never stored
  created_at  timestamp with time zone NOT NULL DEFAULT now()
);

-- Service-role only: RLS with no policies denies every other role, and the
-- REVOKE keeps PostgREST from exposing it through default table privileges.
ALTER TABLE public.mcp_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mcp_keys FROM PUBLIC, anon, authenticated;

-- Both functions return one jsonb value, {total, items}: PostgREST's row cap
-- can't cut it short, and the total counts every match, not only the page. A
-- highlight is an annotation or excerpt with text or a note, as in the exports.

-- A page of the user's books with their highlight counts, or only p_book, which
-- also gets its metadata and notebook.
CREATE OR REPLACE FUNCTION public.mcp_list_books(
  p_user uuid, p_book text DEFAULT NULL, p_query text DEFAULT NULL, p_status text DEFAULT NULL,
  p_sort text DEFAULT 'recent', p_limit integer DEFAULT 20, p_offset integer DEFAULT 0)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  WITH counts AS (
    SELECT book_hash,
           count(*) FILTER (WHERE type IN ('annotation', 'excerpt')
                            AND (text <> '' OR note <> '')) AS highlights,
           count(*) FILTER (WHERE type IN ('annotation', 'excerpt') AND note <> '') AS notes,
           count(*) FILTER (WHERE type = 'bookmark') AS bookmarks
    FROM book_notes
    WHERE user_id = p_user AND deleted_at IS NULL AND (p_book IS NULL OR book_hash = p_book)
    GROUP BY book_hash
  ), matched AS (
    SELECT b.book_hash, b.title, b.author, b.format, b.group_name, b.progress,
           b.created_at, b.updated_at, s.status,
           coalesce(c.highlights, 0) AS highlights,
           coalesce(c.notes, 0) AS notes,
           coalesce(c.bookmarks, 0) AS bookmarks,
           CASE WHEN p_book IS NOT NULL THEN b.metadata END AS metadata,
           CASE WHEN p_book IS NOT NULL THEN (
             SELECT n.note FROM book_notes n
             WHERE n.user_id = p_user AND n.book_hash = p_book
               AND n.type = 'notebook' AND n.deleted_at IS NULL
             ORDER BY n.updated_at DESC LIMIT 1
           ) END AS notebook
    FROM books b
    LEFT JOIN counts c ON c.book_hash = b.book_hash
    -- A book without a status is being read once it has progress, as in the app.
    CROSS JOIN LATERAL (
      SELECT coalesce(nullif(b.reading_status, ''),
                      CASE WHEN b.progress IS NULL THEN 'unread' ELSE 'reading' END) AS status
    ) s
    WHERE b.user_id = p_user AND b.deleted_at IS NULL
      AND (p_book IS NULL OR b.book_hash = p_book)
      AND (p_status IS NULL OR s.status = p_status)
      AND (p_query IS NULL
           OR strpos(lower(b.title), lower(p_query)) > 0
           OR strpos(lower(b.author), lower(p_query)) > 0)
  ), picked AS (
    SELECT * FROM matched
    ORDER BY CASE WHEN p_sort = 'highlights' THEN highlights END DESC,
             updated_at DESC NULLS LAST, book_hash
    LIMIT p_limit OFFSET p_offset
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM matched),
    'items', coalesce((
      SELECT jsonb_agg(to_jsonb(picked)
                       ORDER BY CASE WHEN p_sort = 'highlights' THEN highlights END DESC,
                                updated_at DESC NULLS LAST, book_hash)
      FROM picked), '[]'::jsonb));
$$;

-- A page of the user's highlights, newest first, in books still in the library.
CREATE OR REPLACE FUNCTION public.mcp_list_highlights(
  p_user uuid, p_book text DEFAULT NULL, p_query text DEFAULT NULL,
  p_since timestamp with time zone DEFAULT NULL, p_before timestamp with time zone DEFAULT NULL,
  p_limit integer DEFAULT 20, p_offset integer DEFAULT 0)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  WITH matched AS (
    SELECT n.id, n.book_hash, b.title, b.author, n.text, n.note, n.color, n.page, n.cfi,
           n.created_at
    FROM book_notes n
    JOIN books b ON b.user_id = n.user_id AND b.book_hash = n.book_hash AND b.deleted_at IS NULL
    WHERE n.user_id = p_user AND n.deleted_at IS NULL
      AND n.type IN ('annotation', 'excerpt') AND (n.text <> '' OR n.note <> '')
      AND (p_book IS NULL OR n.book_hash = p_book)
      AND (p_since IS NULL OR n.created_at >= p_since)
      AND (p_before IS NULL OR n.created_at < p_before)
      AND (p_query IS NULL
           OR strpos(lower(n.text), lower(p_query)) > 0
           OR strpos(lower(n.note), lower(p_query)) > 0)
  ), picked AS (
    SELECT * FROM matched
    ORDER BY created_at DESC NULLS LAST, book_hash, id
    LIMIT p_limit OFFSET p_offset
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM matched),
    'items', coalesce((
      SELECT jsonb_agg(to_jsonb(picked) ORDER BY created_at DESC NULLS LAST, book_hash, id)
      FROM picked), '[]'::jsonb));
$$;

REVOKE EXECUTE ON FUNCTION public.mcp_list_books(uuid, text, text, text, text, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.mcp_list_highlights(uuid, text, text, timestamp with time zone, timestamp with time zone, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mcp_list_books(uuid, text, text, text, text, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.mcp_list_highlights(uuid, text, text, timestamp with time zone, timestamp with time zone, integer, integer) TO service_role;
