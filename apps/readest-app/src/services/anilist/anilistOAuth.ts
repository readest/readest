import { type as osType } from '@tauri-apps/plugin-os';
import { authWithCustomTab, authWithSafari } from '@/app/auth/utils/nativeAuth';
import { READEST_WEB_BASE_URL } from '@/services/constants';
import { isTauriAppPlatform } from '@/services/environment';
import { openDesktopAuthSession } from '@/services/sync/providers/oauth/oauthDesktop';
import { stubTranslation as _ } from '@/utils/misc';

// AniList's implicit grant: the consent page hands the token back in the
// redirect's fragment, so the sign-in needs no client secret and no server.
// AniList allows one redirect URI per app, so the website is an app of its own.

const AUTHORIZE_URL = 'https://anilist.co/api/v2/oauth/authorize';
const APP_CLIENT_ID = '61367';
/** The app's own scheme: Readest already handles `readest://` on every platform. */
export const ANILIST_APP_REDIRECT_URI = 'readest://anilist-auth';
export const isAniListOAuthRedirectUrl = (url: string) =>
  url.toLowerCase().startsWith(ANILIST_APP_REDIRECT_URI);
const WEB_CLIENT_ID = '61414';
const PENDING_KEY = 'anilist_web_oauth_pending';

/**
 * The website's client only leads back to web.readest.com. Any other host needs
 * its own, registered on AniList with `<host>/anilist-callback` as redirect URL.
 */
const getWebClientId = () =>
  process.env['NEXT_PUBLIC_ANILIST_WEB_CLIENT_ID'] ||
  (window.location.origin === READEST_WEB_BASE_URL ? WEB_CLIENT_ID : undefined);

export const canSignInToAniList = () => isTauriAppPlatform() || !!getWebClientId();

const buildAuthorizeUrl = (clientId: string, state: string) =>
  `${AUTHORIZE_URL}?${new URLSearchParams({ client_id: clientId, response_type: 'token', state })}`;

/** The token in the redirect, once it is known to answer the sign-in `state` started. */
const readRedirect = (redirectUrl: string, state: string | undefined): string => {
  const url = new URL(redirectUrl);
  const params = new URLSearchParams(url.hash.slice(1));
  const error = params.get('error') ?? url.searchParams.get('error');
  if (error) throw new Error(error);
  const accessToken = params.get('access_token');
  // A lost, forged or empty return: nothing to tell the reader but to retry.
  if (!state || params.get('state') !== state || !accessToken) {
    throw new Error(_('The sign-in didn’t finish. Start it again from Settings.'));
  }
  return accessToken;
};

const openAuthSession = async (authUrl: string): Promise<string> => {
  switch (osType()) {
    case 'android':
      return (await authWithCustomTab({ authUrl, callbackUrl: ANILIST_APP_REDIRECT_URI }))
        .redirectUrl;
    case 'ios':
      return (await authWithSafari({ authUrl, callbackScheme: 'readest' })).redirectUrl;
    default:
      return openDesktopAuthSession(authUrl, ANILIST_APP_REDIRECT_URI);
  }
};

/** App sign-in: the system browser (or the platform's auth session) and back. */
export const signInToAniList = async (): Promise<string> => {
  const state = crypto.randomUUID();
  return readRedirect(await openAuthSession(buildAuthorizeUrl(APP_CLIENT_ID, state)), state);
};

/** Web sign-in, first half: the URL to send the whole page to. */
export const beginAniListWebSignIn = (returnPath: string): string => {
  const state = crypto.randomUUID();
  sessionStorage.setItem(PENDING_KEY, JSON.stringify({ state, returnPath }));
  return buildAuthorizeUrl(getWebClientId()!, state);
};

/** Web sign-in, second half, on the callback page at `redirectUrl`. */
export const completeAniListWebSignIn = (redirectUrl: string) => {
  const { state, returnPath } = JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? '{}') as {
    state?: string;
    returnPath?: string;
  };
  sessionStorage.removeItem(PENDING_KEY);
  return { accessToken: readRedirect(redirectUrl, state), returnPath: returnPath ?? '/library' };
};
