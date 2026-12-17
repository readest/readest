/**
 * Dropbox OAuth config for the shared PKCE runners. The app ("Readest Sync")
 * has App-folder access, so Readest sees only `Apps/Readest Library/` in the
 * user's Dropbox. PKCE public clients are allowed, and its registered
 * redirects are `readest-dropbox://auth` (desktop, Android, iOS) plus the web
 * `/dropbox-callback` route on web.readest.com and localhost:3000.
 * `token_access_type=offline` asks for a refresh token, which Dropbox keeps
 * valid until the user revokes it (refreshes don't rotate it).
 */
import type { OAuthClientConfig } from '@/services/sync/providers/oauth/oauthFlow';

/**
 * Official app key, not a secret: it ships in the binary, like the Google and
 * Microsoft client ids. A fork overrides it with `NEXT_PUBLIC_DROPBOX_APP_KEY`
 * and registers the same redirect URIs on its own app.
 */
const OFFICIAL_DROPBOX_APP_KEY = 'q5twzcf7t48pgll';

export const getDropboxAppKey = (): string =>
  process.env['NEXT_PUBLIC_DROPBOX_APP_KEY'] || OFFICIAL_DROPBOX_APP_KEY;

export const DROPBOX_AUTH_ENDPOINT = 'https://www.dropbox.com/oauth2/authorize';
export const DROPBOX_TOKEN_ENDPOINT = 'https://api.dropboxapi.com/oauth2/token';
export const DROPBOX_SCOPE =
  'account_info.read files.metadata.read files.content.read files.content.write';
export const DROPBOX_AUTH_PARAMS = { token_access_type: 'offline' };
const DROPBOX_REDIRECT_SCHEME = 'readest-dropbox';

export const buildDropboxOAuthConfig = (clientId: string): OAuthClientConfig => ({
  clientId,
  scope: DROPBOX_SCOPE,
  authEndpoint: DROPBOX_AUTH_ENDPOINT,
  tokenEndpoint: DROPBOX_TOKEN_ENDPOINT,
  redirectUri: `${DROPBOX_REDIRECT_SCHEME}://auth`,
  redirectScheme: DROPBOX_REDIRECT_SCHEME,
  authParams: DROPBOX_AUTH_PARAMS,
});

/** Whether an OS-delivered URL is the Dropbox OAuth redirect (kept from book import). */
export const isDropboxOAuthRedirectUrl = (url: string): boolean =>
  url.toLowerCase().startsWith(`${DROPBOX_REDIRECT_SCHEME}:`);
