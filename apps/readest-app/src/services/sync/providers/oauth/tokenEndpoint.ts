/**
 * OAuth 2.0 token endpoint operations for the PKCE authorization-code flow:
 * exchanging an authorization `code` for tokens, and later refreshing the
 * short-lived access token. The token endpoint URL is provider-specific and
 * supplied by the caller (see `tokenEndpoint` on {@link ExchangeCodeParams} /
 * {@link RefreshTokenParams}).
 *
 * Readest's official Google client is the iOS application type, which has NO
 * client secret — neither request sends one. The authorization code is instead
 * bound to this client by replaying the PKCE `code_verifier` (see `pkce.ts`).
 *
 * The request/parse logic is pure given an injected `fetch`, which keeps it
 * testable without a network and platform-agnostic.
 *
 * Adapted from ratatabananana-bit/Readest-google-drive-mod-patcher (AGPL-3.0),
 * used with the author's explicit permission.
 */

/**
 * Renew the access token this many seconds *before* its real expiry. The
 * provider reports the lifetime via `expires_in`; trimming the usable lifetime
 * by a small margin guarantees the token is comfortably valid for the duration
 * of any single request we make with it, despite client/server clock skew.
 */
export const TOKEN_EXPIRY_SAFETY_MARGIN_SEC = 60;

/** Milliseconds per second — `expires_in` is in seconds, `expiresAt` in ms. */
const MS_PER_SEC = 1000;

/** Token-request form field names. */
const TOKEN_PARAM = {
  grantType: 'grant_type',
  code: 'code',
  codeVerifier: 'code_verifier',
  clientId: 'client_id',
  clientSecret: 'client_secret',
  redirectUri: 'redirect_uri',
  refreshToken: 'refresh_token',
} as const;

/** OAuth grant types this module uses at the token endpoint. */
const GRANT_TYPE = {
  authorizationCode: 'authorization_code',
  refreshToken: 'refresh_token',
} as const;

/** The token endpoint expects a URL-encoded form body, not JSON. */
const FORM_CONTENT_TYPE = 'application/x-www-form-urlencoded';
const CONTENT_TYPE_HEADER = 'Content-Type';
const HTTP_POST = 'POST';

/**
 * An empty `Origin` is `@tauri-apps/plugin-http`'s opt-out from the header:
 * without it the plugin stamps every native request with the webview origin
 * (`tauri://localhost` on macOS/iOS/Linux, `http://tauri.localhost` elsewhere).
 * Microsoft reads any `Origin` on a token request as a browser cross-origin
 * redemption and refuses it for our native custom-scheme redirect — `AADSTS90023:
 * Cross-origin token redemption is permitted only for the 'Single-Page
 * Application' client-type`. A native OAuth client is not a browser, so no
 * `Origin` belongs here for any provider. The opt-out needs the `unsafe-headers`
 * feature on `tauri-plugin-http` (see `src-tauri/Cargo.toml`); on web the header
 * is a no-op, since browsers drop it and send the real page origin.
 */
const ORIGIN_HEADER = 'Origin';
const NO_ORIGIN = '';

/**
 * Injected fetch implementation. Typed narrowly to exactly what this module
 * needs so callers can pass the platform's `fetch` (or a stub in tests).
 */
export type FetchFn = (input: string, init: RequestInit) => Promise<Response>;

/** A set of tokens with the access token's expiry resolved to absolute time. */
export interface TokenSet {
  /** Short-lived bearer token used to authorize Google API calls. */
  accessToken: string;
  /** Long-lived token used to mint new access tokens; absent on refresh. */
  refreshToken?: string;
  /** Absolute expiry as epoch milliseconds, already adjusted for the margin. */
  expiresAt: number;
}

/** Inputs for {@link exchangeCode}. */
export interface ExchangeCodeParams {
  /** Authorization code the provider returned to the redirect URI. */
  code: string;
  /** PKCE verifier whose challenge was sent to the authorization endpoint. */
  verifier: string;
  /** OAuth client ID registered for this app with the provider. */
  clientId: string;
  /** Only for a provider that issues one per registration (NeoDB). */
  clientSecret?: string;
  /** Redirect URI used in the authorization request; must match exactly. */
  redirectUri: string;
  /** Provider-specific token endpoint (Google / Microsoft). */
  tokenEndpoint: string;
}

/** Inputs for {@link refreshAccessToken}. */
export interface RefreshTokenParams {
  /** Refresh token obtained from a prior {@link exchangeCode}. */
  refreshToken: string;
  /** OAuth client ID registered for this app with the provider. */
  clientId: string;
  /** Provider-specific token endpoint (Google / Microsoft). */
  tokenEndpoint: string;
}

/**
 * Raw JSON shape Google's token endpoint returns on success. Modeled explicitly
 * (rather than `any`) so the mapping into {@link TokenSet} is type-checked.
 */
interface TokenEndpointResponse {
  access_token: string;
  refresh_token?: string;
  /** Access-token lifetime in seconds from the moment of issue. */
  expires_in: number;
}

/** Which token-endpoint call is being made; used only for error labelling. */
type TokenOperation = 'exchange' | 'refresh' | 'device';

/**
 * Best-effort read of the provider's error payload so a thrown error can name
 * the cause. The token endpoint returns `{ error, error_description }` on
 * failure (e.g. `invalid_grant`, `redirect_uri_mismatch`) — the most useful
 * signal when debugging the live flow. Reading the body can itself fail, so any
 * problem collapses to no detail rather than masking the original HTTP error.
 */
const readErrorBody = async (res: Response): Promise<{ code?: string; detail: string }> => {
  try {
    const body = (await res.json()) as { error?: string; error_description?: string };
    const parts = [body.error, body.error_description].filter(Boolean);
    return { code: body.error, detail: parts.length > 0 ? `: ${parts.join(' — ')}` : '' };
  } catch {
    return { detail: '' };
  }
};

/** A non-2xx token-endpoint response; `code` is the OAuth `error` field when present. */
export class TokenEndpointError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
  }
}

/**
 * POST a form body to the token endpoint, parse the JSON, and map it into a
 * {@link TokenSet}. Shared by both operations so the request/parse/error logic
 * lives in exactly one place.
 */
export const postForm = (url: string, params: URLSearchParams, fetchFn: FetchFn) =>
  fetchFn(url, {
    method: HTTP_POST,
    headers: { [CONTENT_TYPE_HEADER]: FORM_CONTENT_TYPE, [ORIGIN_HEADER]: NO_ORIGIN },
    body: params.toString(),
  });

export const requestTokens = async (
  tokenEndpoint: string,
  params: URLSearchParams,
  operation: TokenOperation,
  fetchFn: FetchFn,
): Promise<TokenSet> => {
  const res = await postForm(tokenEndpoint, params, fetchFn);

  if (!res.ok) {
    const { code, detail } = await readErrorBody(res);
    throw new TokenEndpointError(
      `OAuth token ${operation} failed with HTTP ${res.status}${detail}`,
      res.status,
      code,
    );
  }

  const data = (await res.json()) as TokenEndpointResponse;
  // Clamp so an unusually short-lived token (expires_in <= margin) is never
  // assigned an expiry in the past, which would mark a just-issued token as
  // already expired and trigger a needless immediate refresh.
  const usableLifetimeSec = Math.max(0, data.expires_in - TOKEN_EXPIRY_SAFETY_MARGIN_SEC);
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: Date.now() + usableLifetimeSec * MS_PER_SEC,
  };
};

/**
 * Exchange an authorization `code` (plus the PKCE `verifier`) for an access and
 * refresh token. PKCE binds the code to this client; no client secret is sent
 * (Readest's client is the iOS application type, which has none) unless the
 * provider issued one.
 */
export const exchangeCode = (
  { code, verifier, clientId, clientSecret, redirectUri, tokenEndpoint }: ExchangeCodeParams,
  fetchFn: FetchFn,
): Promise<TokenSet> => {
  const params = new URLSearchParams();
  params.set(TOKEN_PARAM.grantType, GRANT_TYPE.authorizationCode);
  params.set(TOKEN_PARAM.code, code);
  params.set(TOKEN_PARAM.codeVerifier, verifier);
  params.set(TOKEN_PARAM.clientId, clientId);
  if (clientSecret) params.set(TOKEN_PARAM.clientSecret, clientSecret);
  params.set(TOKEN_PARAM.redirectUri, redirectUri);
  return requestTokens(tokenEndpoint, params, 'exchange', fetchFn);
};

/**
 * Trade a refresh token for a fresh access token once the previous one nears
 * expiry. Some providers (e.g. Google) omit a new refresh token here, so the
 * caller should keep the existing one when the response doesn't include one.
 */
export const refreshAccessToken = (
  { refreshToken, clientId, tokenEndpoint }: RefreshTokenParams,
  fetchFn: FetchFn,
): Promise<TokenSet> => {
  const params = new URLSearchParams();
  params.set(TOKEN_PARAM.grantType, GRANT_TYPE.refreshToken);
  params.set(TOKEN_PARAM.refreshToken, refreshToken);
  params.set(TOKEN_PARAM.clientId, clientId);
  return requestTokens(tokenEndpoint, params, 'refresh', fetchFn);
};
