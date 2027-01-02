import type { SupabaseClient } from '@supabase/supabase-js';
import { isUuid, newSecret, sha256Hex } from '@/libs/crosspoint';

// Sign-in with OAuth 2.1 for the MCP server: a small authorization server whose
// tokens open /api/mcp and nothing else. See docs/mcp.md.

export const MCP_SCOPE = 'library:read';
export const ACCESS_TOKEN_PREFIX = 'readest_at_';
const ACCESS_TOKEN_TTL_S = 60 * 60;
const CODE_TTL_MS = 10 * 60 * 1000;
// Counted from the last refresh.
const GRANT_TTL_MS = 180 * 24 * 60 * 60 * 1000;
// How long a replaced refresh token still works, for an app that lost the answer.
const REUSE_MS = 60 * 1000;

/**
 * The address apps reach this server at. Behind a reverse proxy a request names
 * the server's own address, so a self-hosted one has it in API_BASE_URL.
 */
export const getPublicOrigin = (request: Request) =>
  new URL(process.env['API_BASE_URL'] || request.url).origin;
export const getResourceUrl = (origin: string) => `${origin}/api/mcp`;
export const getResourceMetadataUrl = (origin: string) =>
  `${origin}/.well-known/oauth-protected-resource/api/mcp`;

/** An error answer of the token, revocation and registration endpoints. */
export const oauthError = (error: string, status = 400, headers?: HeadersInit) =>
  Response.json({ error }, { status, headers });

const isLoopback = ({ protocol, hostname }: URL) =>
  protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(hostname);

/** Whether an app may have users sent here: an https address, or the user's own computer. */
export const isRedirectAllowed = (uri: string) => {
  if (!URL.canParse(uri) || uri.includes('#')) return false;
  const url = new URL(uri);
  return url.protocol === 'https:' || isLoopback(url);
};

// An app on the user's computer listens on whatever port is free that day.
const withoutLoopbackPort = (uri: string) => {
  const url = new URL(uri);
  if (!isLoopback(url)) return uri;
  url.port = '';
  return url.href;
};

const isRegistered = (registered: string[], uri: string) =>
  isRedirectAllowed(uri) &&
  registered.some((known) => withoutLoopbackPort(known) === withoutLoopbackPort(uri));

/**
 * The authorization request in a URL, or null when its app or redirect address
 * is unknown: then nobody may be sent there, not even with an error.
 */
export const readAuthorizationRequest = async (request: Request, supabase: SupabaseClient) => {
  const origin = getPublicOrigin(request);
  const { searchParams } = new URL(request.url);
  const param = (name: string) => searchParams.get(name) ?? '';
  const redirectUri = param('redirect_uri');
  const { data: client, error } = await supabase
    .from('mcp_clients')
    .select('id, name, redirect_uris')
    .eq('id', param('client_id'))
    .maybeSingle();
  if (error) throw error;
  if (!client || !isRegistered(client.redirect_uris, redirectUri)) return null;

  const challenge = param('code_challenge');
  const resource = param('resource');
  let problem: string | null = null;
  if (param('response_type') !== 'code') {
    problem = 'unsupported_response_type';
  } else if (param('code_challenge_method') !== 'S256' || !/^[\w-]{43}$/.test(challenge)) {
    problem = 'invalid_request';
  } else if (resource && resource.replace(/\/$/, '') !== getResourceUrl(origin)) {
    // The app would hand the token to that other server.
    problem = 'invalid_target';
  }

  const url = new URL(redirectUri);
  return {
    clientId: client.id as string,
    name: client.name as string,
    host: url.host,
    path: url.pathname + url.search,
    local: isLoopback(url),
    redirectUri,
    challenge,
    problem,
    /** The address that takes the user back to the app with an answer. */
    redirect: (answer: Record<string, string>) => {
      const back = new URL(redirectUri);
      const state = searchParams.get('state');
      for (const [name, value] of Object.entries({
        ...answer,
        ...(state === null ? {} : { state }),
        iss: origin,
      })) {
        back.searchParams.append(name, value);
      }
      return back.href;
    },
  };
};

/** Connects the app to the user's library and returns the code it gets its tokens with. */
export const createGrant = async (
  supabase: SupabaseClient,
  userId: string,
  {
    clientId,
    redirectUri,
    challenge,
  }: { clientId: string; redirectUri: string; challenge: string },
) => {
  const now = Date.now();
  // Nothing claims an expired code or connection, so clear them here.
  await supabase.from('mcp_grants').delete().lt('expires_at', new Date(now).toISOString());

  const code = newSecret();
  const { error } = await supabase.from('mcp_grants').insert({
    user_id: userId,
    client_id: clientId,
    redirect_uri: redirectUri,
    code_hash: await sha256Hex(code),
    code_challenge: challenge,
    expires_at: new Date(now + CODE_TTL_MS).toISOString(),
  });
  if (error) throw error;
  const { error: usedError } = await supabase
    .from('mcp_clients')
    .update({ used: true })
    .eq('id', clientId);
  if (usedError) throw usedError;
  return code;
};

interface Client {
  id: string;
  secret_hash: string | null;
}

const readBasicAuth = (request: Request) => {
  const value = request.headers.get('authorization')?.match(/^basic (.+)$/i)?.[1];
  if (!value) return null;
  try {
    return atob(value).split(':').map(decodeURIComponent);
  } catch {
    return [];
  }
};

/** The app behind a token or revocation request, or null when it can't prove to be it. */
export const authenticateClient = async (
  request: Request,
  form: URLSearchParams,
  supabase: SupabaseClient,
): Promise<Client | null> => {
  const [id, secret] = readBasicAuth(request) ?? [form.get('client_id'), form.get('client_secret')];
  if (!id) return null;
  const { data: client, error } = await supabase
    .from('mcp_clients')
    .select('id, secret_hash')
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  if (!client) return null;
  if (client.secret_hash && client.secret_hash !== (await sha256Hex(secret ?? ''))) return null;
  return client;
};

const toChallenge = async (verifier: string) => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
};

// It names its connection, so that one replaced long ago is still known as its own.
const toRefreshToken = (grantId: string, secret: string) => `readest_rt_${grantId}_${secret}`;
/**
 * The token that replaces this one, always the same. An app may refresh twice
 * at once or never get the answer, and only hashes are stored, so this is how it
 * gets a token that works either way. Only the server can work it out.
 */
const nextRefreshToken = async (grantId: string, token: string) =>
  toRefreshToken(grantId, await sha256Hex(`${token}:${process.env['SUPABASE_ADMIN_KEY']}`));

const endGrant = async (supabase: SupabaseClient, id: string) => {
  const { error } = await supabase.from('mcp_grants').delete().eq('id', id);
  if (error) throw error;
};

const giveTokens = async (supabase: SupabaseClient, grantId: string, refreshToken: string) => {
  const now = Date.now();
  await supabase
    .from('mcp_access_tokens')
    .delete()
    .eq('grant_id', grantId)
    .lt('expires_at', new Date(now).toISOString());
  const accessToken = `${ACCESS_TOKEN_PREFIX}${newSecret()}`;
  const { error } = await supabase.from('mcp_access_tokens').insert({
    token_hash: await sha256Hex(accessToken),
    grant_id: grantId,
    expires_at: new Date(now + ACCESS_TOKEN_TTL_S * 1000).toISOString(),
  });
  // Foreign key: the user disconnected the app, or its code was used twice, just now.
  if (error?.code === '23503') return null;
  if (error) throw error;
  return {
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: ACCESS_TOKEN_TTL_S,
    refresh_token: refreshToken,
    scope: MCP_SCOPE,
  };
};

/** The first tokens for a code, or null when the code isn't good. */
export const tradeCode = async (
  supabase: SupabaseClient,
  client: Client,
  form: URLSearchParams,
) => {
  const { data: grant, error } = await supabase
    .from('mcp_grants')
    .select('id, redirect_uri, code_challenge, refresh_hash, expires_at')
    .eq('code_hash', await sha256Hex(form.get('code') ?? ''))
    .eq('client_id', client.id)
    .maybeSingle();
  if (error) throw error;
  if (
    !grant ||
    (form.get('redirect_uri') ?? grant.redirect_uri) !== grant.redirect_uri ||
    (await toChallenge(form.get('code_verifier') ?? '')) !== grant.code_challenge
  ) {
    return null;
  }
  if (grant.refresh_hash) {
    // Used twice, so someone else may hold the tokens of the first time.
    await endGrant(supabase, grant.id);
    return null;
  }
  const now = Date.now();
  if (Date.parse(grant.expires_at) <= now) return null;

  const refreshToken = toRefreshToken(grant.id, newSecret());
  const { data: claimed, error: claimError } = await supabase
    .from('mcp_grants')
    .update({
      refresh_hash: await sha256Hex(refreshToken),
      refreshed_at: new Date(now).toISOString(),
      expires_at: new Date(now + GRANT_TTL_MS).toISOString(),
    })
    .eq('id', grant.id)
    // Of two requests at once, one gets the tokens.
    .is('refresh_hash', null)
    .select('id');
  if (claimError) throw claimError;
  return claimed?.length ? giveTokens(supabase, grant.id, refreshToken) : null;
};

/**
 * New tokens for a refresh token, or null when it isn't good.
 *
 * OAuth 2.1 has the refresh token of an app without a secret replaced at every
 * use, so that a stolen one is noticed. Google asks for the opposite: it can
 * lose the new one, which would disconnect Gemini.
 * https://developers.google.com/identity/account-linking#persistent_linking
 */
export const refreshTokens = async (
  supabase: SupabaseClient,
  client: Client,
  form: URLSearchParams,
) => {
  const refreshToken = form.get('refresh_token') ?? '';
  const grantId = refreshToken.match(/^readest_rt_([^_]+)_/)?.[1] ?? '';
  if (!isUuid(grantId)) return null;
  const hash = await sha256Hex(refreshToken);
  const now = Date.now();
  const { data: grant, error } = await supabase
    .from('mcp_grants')
    .select('id, redirect_uri, refresh_hash, previous_refresh_hash, refreshed_at')
    .eq('id', grantId)
    .eq('client_id', client.id)
    .gt('expires_at', new Date(now).toISOString())
    .maybeSingle();
  if (error) throw error;
  if (!grant) return null;
  const isJustReplaced =
    grant.previous_refresh_hash === hash && Date.parse(grant.refreshed_at) >= now - REUSE_MS;
  if (grant.refresh_hash !== hash && !isJustReplaced) {
    // Replaced before, so two parties hold this connection's tokens.
    await endGrant(supabase, grant.id);
    return null;
  }

  const isGoogle = new URL(grant.redirect_uri).hostname.endsWith('.googleusercontent.com');
  const replaces = !client.secret_hash && !isGoogle;
  const nextToken = replaces ? await nextRefreshToken(grant.id, refreshToken) : refreshToken;

  const { error: updateError } = await supabase
    .from('mcp_grants')
    .update({
      ...(replaces
        ? { refresh_hash: await sha256Hex(nextToken), previous_refresh_hash: hash }
        : {}),
      refreshed_at: new Date(now).toISOString(),
      expires_at: new Date(now + GRANT_TTL_MS).toISOString(),
    })
    .eq('id', grant.id)
    // Not for a token that is replaced already, or is by a request at the same time.
    .eq('refresh_hash', hash);
  if (updateError) throw updateError;
  return giveTokens(supabase, grant.id, nextToken);
};

/** Ends the connection a token of this app belongs to. An unknown token is not an error. */
export const revokeToken = async (supabase: SupabaseClient, client: Client, token: string) => {
  const hash = await sha256Hex(token);
  const { data: access, error } = await supabase
    .from('mcp_access_tokens')
    .select('grant_id')
    .eq('token_hash', hash)
    .maybeSingle();
  if (error) throw error;
  const grants = supabase.from('mcp_grants').delete().eq('client_id', client.id);
  const { error: deleteError } = await (access
    ? grants.eq('id', access.grant_id)
    : grants.or(`refresh_hash.eq.${hash},previous_refresh_hash.eq.${hash}`));
  if (deleteError) throw deleteError;
};
