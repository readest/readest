-- Migration 037: reading groups.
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

-- A member's notes are read by book across users, which the (user_id, ...)
-- primary key cannot serve.
CREATE INDEX IF NOT EXISTS idx_book_notes_book_hash
  ON public.book_notes (book_hash);

-- Notes the author keeps out of their groups. Nullable: clients that predate
-- it never send the key, so their upserts leave the stored flag untouched.
ALTER TABLE public.book_notes
  ADD COLUMN IF NOT EXISTS private boolean NULL;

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
