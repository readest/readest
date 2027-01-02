-- Migration 043: sign-in with OAuth for the MCP server (/api/mcp, #2260), for
-- AI apps that can't send the API key of migration 041.
--
-- Only the /api/mcp routes use these tables, as the service role. Apply before
-- the web deploy that ships those routes. Codes, tokens and client secrets are
-- stored as their sha256 hex only.

-- The apps that registered themselves. Anyone can register one, so an app no
-- user ever connected is deleted after some days.
CREATE TABLE IF NOT EXISTS public.mcp_clients (
  id             text PRIMARY KEY,
  secret_hash    text NULL,  -- NULL for an app that can't keep a secret
  name           text NOT NULL,
  redirect_uris  text[] NOT NULL,
  used           boolean NOT NULL DEFAULT false,
  created_at     timestamp with time zone NOT NULL DEFAULT now()
);

-- An app a user connected. It starts as a code the app has to trade for its
-- tokens within minutes: until then refresh_hash is NULL and expires_at is the
-- end of the code. After that expires_at moves with every refresh.
CREATE TABLE IF NOT EXISTS public.mcp_grants (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  client_id              text NOT NULL REFERENCES public.mcp_clients (id) ON DELETE CASCADE,
  redirect_uri           text NOT NULL,
  code_hash              text NOT NULL UNIQUE,
  code_challenge         text NOT NULL,
  refresh_hash           text NULL UNIQUE,
  previous_refresh_hash  text NULL UNIQUE,
  refreshed_at           timestamp with time zone NULL,
  created_at             timestamp with time zone NOT NULL DEFAULT now(),
  expires_at             timestamp with time zone NOT NULL
);
CREATE INDEX IF NOT EXISTS mcp_grants_user_id_idx ON public.mcp_grants (user_id);
CREATE INDEX IF NOT EXISTS mcp_grants_client_id_idx ON public.mcp_grants (client_id);

CREATE TABLE IF NOT EXISTS public.mcp_access_tokens (
  token_hash  text PRIMARY KEY,
  grant_id    uuid NOT NULL REFERENCES public.mcp_grants (id) ON DELETE CASCADE,
  expires_at  timestamp with time zone NOT NULL
);
CREATE INDEX IF NOT EXISTS mcp_access_tokens_grant_id_idx ON public.mcp_access_tokens (grant_id);

-- Service-role only, as mcp_keys: RLS with no policies denies every other role,
-- and the REVOKE keeps PostgREST from exposing them through default privileges.
ALTER TABLE public.mcp_clients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mcp_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mcp_access_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mcp_clients, public.mcp_grants, public.mcp_access_tokens
  FROM PUBLIC, anon, authenticated;
