/**
 * Dropbox sign-in on the web build: a full-page redirect for an auth code with
 * PKCE, exchanged in the browser (Dropbox's token endpoint allows CORS), as
 * OneDrive's web flow does. Full page rather than a popup because Readest web
 * serves `Cross-Origin-Opener-Policy: same-origin`, which cuts a popup off from
 * its opener. The verifier, CSRF state and return path wait in sessionStorage
 * for the `/dropbox-callback` route; the tokens then live there too, so they
 * last as long as the tab.
 */
import { buildAuthUrl, createPkcePair } from '@/services/sync/providers/oauth/pkce';
import type { TokenSet } from '@/services/sync/providers/oauth/tokenEndpoint';
import type { TokenPersistence } from '@/services/sync/providers/oauth/keychainTokenStore';
import { DROPBOX_AUTH_ENDPOINT, DROPBOX_AUTH_PARAMS, DROPBOX_SCOPE } from './dropboxOAuthConfig';

const VERIFIER_KEY = 'dropbox_web_oauth_verifier';
const STATE_KEY = 'dropbox_web_oauth_state';
const RETURN_KEY = 'dropbox_web_oauth_return';
const TOKEN_KEY = 'dropbox_web_token';

/** Must match a redirect URI registered on the Dropbox app. */
export const dropboxWebRedirectUri = (): string => `${window.location.origin}/dropbox-callback`;

/** Navigate the page to Dropbox. Never resolves: the page unloads. */
export const beginWebDropboxRedirect = async ({
  clientId,
  returnPath,
}: {
  clientId: string;
  returnPath: string;
}): Promise<void> => {
  const { verifier, challenge } = await createPkcePair();
  const state = crypto.randomUUID();
  window.sessionStorage.setItem(VERIFIER_KEY, verifier);
  window.sessionStorage.setItem(STATE_KEY, state);
  window.sessionStorage.setItem(RETURN_KEY, returnPath);
  window.location.assign(
    buildAuthUrl({
      clientId,
      redirectUri: dropboxWebRedirectUri(),
      scope: DROPBOX_SCOPE,
      challenge,
      state,
      authEndpoint: DROPBOX_AUTH_ENDPOINT,
      extraParams: DROPBOX_AUTH_PARAMS,
    }),
  );
  return new Promise<void>(() => {});
};

/**
 * Read and clear what {@link beginWebDropboxRedirect} stashed. The return path
 * falls back to `/` unless it is a same-site absolute path (open-redirect guard).
 */
export const consumeWebDropboxRedirect = () => {
  const take = (key: string) => {
    const value = window.sessionStorage.getItem(key);
    window.sessionStorage.removeItem(key);
    return value;
  };
  const path = take(RETURN_KEY);
  return {
    state: take(STATE_KEY),
    verifier: take(VERIFIER_KEY),
    returnPath: path && path.startsWith('/') && !path.startsWith('//') ? path : '/',
  };
};

const loadToken = (): TokenSet | null => {
  try {
    const raw = window.sessionStorage.getItem(TOKEN_KEY);
    return raw ? (JSON.parse(raw) as TokenSet) : null;
  } catch {
    return null;
  }
};

/** A stored refresh token, or an access token that hasn't expired yet. */
export const hasValidWebDropboxToken = (now: number = Date.now()): boolean => {
  const tokens = loadToken();
  return !!tokens && (!!tokens.refreshToken || now < tokens.expiresAt);
};

export const webDropboxTokenPersistence: TokenPersistence = {
  load: async () => loadToken(),
  save: async (tokens) => window.sessionStorage.setItem(TOKEN_KEY, JSON.stringify(tokens)),
  clear: async () => window.sessionStorage.removeItem(TOKEN_KEY),
};
