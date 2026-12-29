import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { openAuthSession } from '@/services/sync/providers/oauth/authSession';
import { parseRedirect } from '@/services/sync/providers/oauth/parseRedirect';
import { buildAuthUrl, createPkcePair } from '@/services/sync/providers/oauth/pkce';
import { clearSecureItem, getSecureItem, setSecureItem } from '@/utils/bridge';
import { tlsFetch } from '@/utils/tls';
import type { GrimmoryOidcCallback, GrimmoryOidcProvider } from './types';

// Grimmory is the OIDC client: the app brings it the provider's authorization
// code, and Grimmory answers with a session of its own, as for a password.

/** An admin allows it in Grimmory (Mobile Redirect URIs) and at the provider. */
export const GRIMMORY_OIDC_REDIRECT_URI = 'readest://grimmory-auth';
export const isGrimmoryOidcRedirectUrl = (url: string) =>
  url.toLowerCase().startsWith(GRIMMORY_OIDC_REDIRECT_URI);

/** What Grimmory's own web sign-in asks for when the server sets no scopes. */
const DEFAULT_SCOPE = 'openid profile email groups offline_access';

/** The provider's sign-in page. It is not the Grimmory server: it gets no custom headers. */
export const discoverAuthEndpoint = async (discoveryUrl: string, allowSelfSigned: boolean) => {
  const response = await tlsFetch(
    tauriFetch,
    discoveryUrl,
    { headers: { Accept: 'application/json', Origin: '' } },
    allowSelfSigned,
  );
  if (!response.ok) throw new Error(`${discoveryUrl}: HTTP ${response.status}`);
  const discovery = (await response.json()) as { authorization_endpoint: string };
  return discovery.authorization_endpoint;
};

/** Sends the reader to the provider; resolves with what Grimmory needs to finish the sign-in. */
export const authorizeWithProvider = async (
  { clientId, scopes }: GrimmoryOidcProvider,
  authEndpoint: string,
  state: string,
): Promise<GrimmoryOidcCallback> => {
  const redirectUri = GRIMMORY_OIDC_REDIRECT_URI;
  const { verifier, challenge } = await createPkcePair();
  const nonce = crypto.randomUUID();
  const authUrl = buildAuthUrl({
    clientId,
    redirectUri,
    scope: scopes?.trim() || DEFAULT_SCOPE,
    challenge,
    state,
    authEndpoint,
    extraParams: { nonce },
  });
  const { code } = parseRedirect(await openAuthSession(authUrl, redirectUri), state, redirectUri);
  return { code, codeVerifier: verifier, redirectUri, nonce, state };
};

/**
 * The session of the account this device signed in to with OIDC. The access
 * token is kept too: Grimmory refuses a new refresh token for its first two
 * minutes, so an app started again soon after a renewal can't renew at once.
 */
export interface GrimmorySession {
  /** The server and account it is for, from `grimmoryAccountKey`. */
  account: string;
  accessToken: string;
  refreshToken: string;
  /** Epoch milliseconds. */
  expiresAt: number;
}

const SESSION_KEY = 'grimmory_session';

/** The stored session, or null when there is none for `account`: its tokens go nowhere else. */
export const loadGrimmorySession = async (account: string): Promise<GrimmorySession | null> => {
  const { value, error } = await getSecureItem({ key: SESSION_KEY });
  if (error) throw new Error(error);
  const session = value ? (JSON.parse(value) as GrimmorySession) : null;
  return session?.account === account ? session : null;
};

export const saveGrimmorySession = async (session: GrimmorySession): Promise<void> => {
  const { success, error } = await setSecureItem({
    key: SESSION_KEY,
    value: JSON.stringify(session),
    // iOS: also saved while the phone is locked, and never moved to another one.
    deviceBound: true,
  });
  if (!success) throw new Error(error);
};

export const clearGrimmorySession = async (): Promise<void> => {
  const { success, error } = await clearSecureItem({ key: SESSION_KEY });
  if (!success) throw new Error(error);
};

/** Stores what renewing `previous` came to, unless it was disconnected or signed in anew meanwhile. */
export const replaceGrimmorySession = async (
  previous: GrimmorySession,
  next: GrimmorySession | null,
): Promise<void> => {
  const stored = await loadGrimmorySession(previous.account);
  if (stored?.refreshToken !== previous.refreshToken) return;
  await (next ? saveGrimmorySession(next) : clearGrimmorySession());
};

/** A refresh token works once, so the app's windows take turns to renew the session. */
export const withGrimmorySessionLock = async <T>(task: () => Promise<T>): Promise<T> => {
  if (!globalThis.navigator?.locks) return task();
  return globalThis.navigator.locks.request('readest-grimmory-session', task);
};
