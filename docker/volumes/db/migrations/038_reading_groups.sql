-- Migration 038: reading groups.
--
-- A reading group is a set of accounts reading the same books together. Each
-- member sees the highlights and notes the others make in a book the group
-- reads, except the ones they mark private.
--
-- A book is matched by book_hash (the file's content hash): a CFI only points
-- at the right passage in the same file, so another edition of the book does
-- not share notes.
--
-- The API reads and writes these tables with the service role and checks
-- membership itself (/api/groups). RLS still lets a member read their groups,
-- so a client holding only its own JWT never sees another group's rows.
-- Idempotent, like every migration the self-hosted Docker image replays.

CREATE TABLE IF NOT EXISTS public.reading_groups (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL,
  owner_id uuid NOT NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT reading_groups_pkey PRIMARY KEY (id),
  CONSTRAINT reading_groups_name_length CHECK (char_length(name) BETWEEN 1 AND 100),
  CONSTRAINT reading_groups_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES auth.users (id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.reading_group_members (
  group_id uuid NOT NULL,
  user_id uuid NOT NULL,
  role text NOT NULL DEFAULT 'member',
  display_name text NOT NULL,
  joined_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT reading_group_members_pkey PRIMARY KEY (group_id, user_id),
  CONSTRAINT reading_group_members_role CHECK (role IN ('owner', 'member')),
  CONSTRAINT reading_group_members_group_id_fkey FOREIGN KEY (group_id) REFERENCES public.reading_groups (id) ON DELETE CASCADE,
  CONSTRAINT reading_group_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_reading_group_members_user_id
  ON public.reading_group_members (user_id);

CREATE TABLE IF NOT EXISTS public.reading_group_books (
  group_id uuid NOT NULL,
  book_hash text NOT NULL,
  title text NOT NULL,
  author text NULL,
  added_by uuid NULL,
  added_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT reading_group_books_pkey PRIMARY KEY (group_id, book_hash),
  CONSTRAINT reading_group_books_group_id_fkey FOREIGN KEY (group_id) REFERENCES public.reading_groups (id) ON DELETE CASCADE,
  CONSTRAINT reading_group_books_added_by_fkey FOREIGN KEY (added_by) REFERENCES auth.users (id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_reading_group_books_book_hash
  ON public.reading_group_books (book_hash);

-- An invite is either a link anyone signed in can open until it expires or is
-- revoked (email IS NULL), or one addressed to a single email, used once by
-- the account signed in with that email. Like book_shares, the token is looked
-- up by its hash and kept in plaintext only so the owner can copy it again.
CREATE TABLE IF NOT EXISTS public.reading_group_invites (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL,
  token_hash text NOT NULL,
  token text NOT NULL,
  email text NULL,
  created_by uuid NOT NULL,
  expires_at timestamp with time zone NOT NULL,
  revoked_at timestamp with time zone NULL,
  accepted_by uuid NULL,
  accepted_at timestamp with time zone NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT reading_group_invites_pkey PRIMARY KEY (id),
  CONSTRAINT reading_group_invites_token_hash_key UNIQUE (token_hash),
  CONSTRAINT reading_group_invites_email_lower CHECK (email IS NULL OR email = lower(email)),
  CONSTRAINT reading_group_invites_group_id_fkey FOREIGN KEY (group_id) REFERENCES public.reading_groups (id) ON DELETE CASCADE,
  CONSTRAINT reading_group_invites_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users (id) ON DELETE CASCADE,
  CONSTRAINT reading_group_invites_accepted_by_fkey FOREIGN KEY (accepted_by) REFERENCES auth.users (id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_reading_group_invites_group_id
  ON public.reading_group_invites (group_id);
CREATE INDEX IF NOT EXISTS idx_reading_group_invites_email
  ON public.reading_group_invites (email) WHERE email IS NOT NULL;

-- Notes the author keeps out of their groups. Nullable: clients that predate
-- it never send the key, and NULL reads as shared. private_updated_at is when
-- the author last changed it.
ALTER TABLE public.book_notes
  ADD COLUMN IF NOT EXISTS private boolean NULL;
ALTER TABLE public.book_notes
  ADD COLUMN IF NOT EXISTS private_updated_at timestamp with time zone NULL;

-- Who sees a note is settled here, at write time, apart from the rest of the
-- row: an update keeps the stored flag unless it carries a newer change of
-- it. A device that edits the text before it pulls a lock set elsewhere sends
-- the old flag with a newer row, and an app from before groups sends none.
CREATE OR REPLACE FUNCTION public.book_notes_keep_private()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.private_updated_at IS NULL
     OR NEW.private_updated_at <= COALESCE(OLD.private_updated_at, '-infinity') THEN
    NEW.private := OLD.private;
    NEW.private_updated_at := OLD.private_updated_at;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS book_notes_keep_private ON public.book_notes;
CREATE TRIGGER book_notes_keep_private
  BEFORE UPDATE OF private, private_updated_at ON public.book_notes
  FOR EACH ROW EXECUTE FUNCTION public.book_notes_keep_private();

-- The same rule for a note's first row under another hash of the same book
-- (an OPDS re-download, say): /api/sync matches the copies by id and
-- meta_hash. The stored copy is locked, so a hide committing meanwhile is
-- waited for and read.
CREATE OR REPLACE FUNCTION public.book_notes_copy_private()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_copy record;
BEGIN
  IF NEW.meta_hash IS NULL THEN RETURN NEW; END IF;
  SELECT private, private_updated_at INTO v_copy
    FROM public.book_notes
    WHERE user_id = NEW.user_id AND id = NEW.id AND meta_hash = NEW.meta_hash
      AND book_hash <> NEW.book_hash
    ORDER BY private_updated_at DESC NULLS LAST
    LIMIT 1
    FOR UPDATE;
  IF FOUND AND (NEW.private_updated_at IS NULL
                OR NEW.private_updated_at <= COALESCE(v_copy.private_updated_at, '-infinity')) THEN
    NEW.private := v_copy.private;
    NEW.private_updated_at := v_copy.private_updated_at;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS book_notes_copy_private ON public.book_notes;
CREATE TRIGGER book_notes_copy_private
  BEFORE INSERT ON public.book_notes
  FOR EACH ROW EXECUTE FUNCTION public.book_notes_copy_private();

-- And a change of visibility reaches the note's other copies, whichever
-- statement took the stored copy's lock first: a copy inserted while the
-- change waited is visible to this statement's trigger and gets it too. The
-- older-stamp condition ends the cascade at the copies already updated.
CREATE OR REPLACE FUNCTION public.book_notes_share_private()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.meta_hash IS NULL OR NEW.private_updated_at IS NULL
     OR (TG_OP = 'UPDATE' AND NEW.private_updated_at IS NOT DISTINCT FROM OLD.private_updated_at) THEN
    RETURN NULL;
  END IF;
  UPDATE public.book_notes
    SET private = NEW.private, private_updated_at = NEW.private_updated_at
    WHERE user_id = NEW.user_id AND id = NEW.id AND meta_hash = NEW.meta_hash
      AND book_hash <> NEW.book_hash
      AND (private_updated_at IS NULL OR private_updated_at < NEW.private_updated_at);
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS book_notes_share_private ON public.book_notes;
CREATE TRIGGER book_notes_share_private
  AFTER INSERT OR UPDATE OF private, private_updated_at ON public.book_notes
  FOR EACH ROW EXECUTE FUNCTION public.book_notes_share_private();

-- Membership test for the RLS policies below. SECURITY DEFINER so the policy
-- on reading_group_members can ask about that same table without recursing.
CREATE OR REPLACE FUNCTION public.is_reading_group_member(p_group_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.reading_group_members m
    WHERE m.group_id = p_group_id AND m.user_id = (SELECT auth.uid())
  );
$$;

REVOKE ALL ON FUNCTION public.is_reading_group_member(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.is_reading_group_member(uuid) TO authenticated, service_role;

ALTER TABLE public.reading_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reading_group_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reading_group_books ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reading_group_invites ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS reading_groups_select ON public.reading_groups;
CREATE POLICY reading_groups_select ON public.reading_groups
  FOR SELECT TO authenticated USING (public.is_reading_group_member(id));

DROP POLICY IF EXISTS reading_group_members_select ON public.reading_group_members;
CREATE POLICY reading_group_members_select ON public.reading_group_members
  FOR SELECT TO authenticated USING (public.is_reading_group_member(group_id));

DROP POLICY IF EXISTS reading_group_books_select ON public.reading_group_books;
CREATE POLICY reading_group_books_select ON public.reading_group_books
  FOR SELECT TO authenticated USING (public.is_reading_group_member(group_id));

-- Invites carry bearer tokens: no policy, so only the service role reads them.

GRANT SELECT ON public.reading_groups TO authenticated;
GRANT SELECT ON public.reading_group_members TO authenticated;
GRANT SELECT ON public.reading_group_books TO authenticated;

-- Joining through an invite, as one transaction. The invite row is locked, so
-- a revoke either lands first and the join is refused, or waits for it; the
-- group row is locked so concurrent joins can't pass the member cap. A link
-- stays open for others; an email invite is used up, also by someone already
-- in, so it can't let them back after they leave.
CREATE OR REPLACE FUNCTION public.accept_reading_group_invite(
  p_invite_id uuid,
  p_user_id uuid,
  p_email text,
  p_display_name text,
  p_max_groups integer,
  p_max_members integer
)
RETURNS text
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_invite public.reading_group_invites%ROWTYPE;
  v_in_group boolean;
BEGIN
  SELECT * INTO v_invite FROM public.reading_group_invites
    WHERE id = p_invite_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF v_invite.revoked_at IS NOT NULL THEN RETURN 'revoked'; END IF;
  IF v_invite.accepted_at IS NOT NULL THEN RETURN 'used'; END IF;
  IF v_invite.email IS NOT NULL AND v_invite.email IS DISTINCT FROM lower(p_email) THEN
    RETURN 'email_mismatch';
  END IF;

  PERFORM 1 FROM public.reading_groups WHERE id = v_invite.group_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  -- On the wall clock, after the waits: now() stays at the transaction start.
  IF v_invite.expires_at <= clock_timestamp() THEN RETURN 'expired'; END IF;

  v_in_group := EXISTS (
    SELECT 1 FROM public.reading_group_members
    WHERE group_id = v_invite.group_id AND user_id = p_user_id
  );
  IF NOT v_in_group THEN
    IF (SELECT count(*) FROM public.reading_group_members WHERE user_id = p_user_id) >= p_max_groups THEN
      RETURN 'group_limit';
    END IF;
    IF (SELECT count(*) FROM public.reading_group_members WHERE group_id = v_invite.group_id) >= p_max_members THEN
      RETURN 'member_limit';
    END IF;
    INSERT INTO public.reading_group_members (group_id, user_id, role, display_name)
      VALUES (v_invite.group_id, p_user_id, 'member', p_display_name);
  END IF;

  IF v_invite.email IS NOT NULL THEN
    UPDATE public.reading_group_invites
      SET accepted_by = p_user_id, accepted_at = now()
      WHERE id = p_invite_id;
  END IF;
  RETURN 'joined';
END;
$$;

-- What the other members of a reader's groups highlighted in a book, read in
-- one statement so membership and notes come from the same snapshot: someone
-- who left, or joined after, is never listed. Notes are looked up per member
-- through book_notes' (user_id, book_hash, id) key, newest first, and only the
-- ones a reader can place (with a CFI) count toward the cap.
CREATE OR REPLACE FUNCTION public.get_reading_group_notes(
  p_user_id uuid,
  p_book_hash text,
  p_max_notes integer
)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  WITH my_groups AS (
    SELECT g.id, g.name
    FROM public.reading_group_books b
    JOIN public.reading_group_members me
      ON me.group_id = b.group_id AND me.user_id = p_user_id
    JOIN public.reading_groups g ON g.id = b.group_id
    WHERE b.book_hash = p_book_hash
  ),
  peers AS (
    SELECT m.user_id,
           (array_agg(m.display_name ORDER BY m.group_id))[1] AS display_name,
           array_agg(m.group_id ORDER BY m.group_id) AS group_ids
    FROM public.reading_group_members m
    JOIN my_groups mg ON mg.id = m.group_id
    WHERE m.user_id <> p_user_id
    GROUP BY m.user_id
  ),
  notes AS (
    SELECT n.user_id, n.book_hash, n.meta_hash, n.id, n.type, n.cfi, n.xpointer0,
           n.xpointer1, n.page, n.text, n.style, n.color, n.note, n.global,
           n.created_at, n.updated_at
    FROM peers p
    JOIN public.book_notes n ON n.user_id = p.user_id AND n.book_hash = p_book_hash
    WHERE n.type IN ('annotation', 'excerpt')
      AND n.deleted_at IS NULL
      AND n.private IS NOT TRUE
      AND n.cfi IS NOT NULL AND n.cfi <> ''
    ORDER BY n.created_at DESC, n.user_id, n.id
    LIMIT p_max_notes
  )
  SELECT jsonb_build_object(
    'groups', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'name', name) ORDER BY name, id) FROM my_groups), '[]'::jsonb),
    'members', COALESCE((SELECT jsonb_agg(jsonb_build_object('userId', user_id, 'displayName', display_name, 'groupIds', to_jsonb(group_ids)) ORDER BY user_id) FROM peers), '[]'::jsonb),
    'notes', COALESCE((SELECT jsonb_agg(to_jsonb(notes) ORDER BY created_at DESC, user_id, id) FROM notes), '[]'::jsonb)
  );
$$;

-- Both take the caller's id from the API, which checked the JWT: only the
-- service role may call them.
REVOKE ALL ON FUNCTION public.accept_reading_group_invite(uuid, uuid, text, text, integer, integer) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.accept_reading_group_invite(uuid, uuid, text, text, integer, integer) TO service_role;
REVOKE ALL ON FUNCTION public.get_reading_group_notes(uuid, text, integer) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_reading_group_notes(uuid, text, integer) TO service_role;
