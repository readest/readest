import { type as osType } from '@tauri-apps/plugin-os';
import { runAndroidOAuth } from '@/services/sync/providers/oauth/oauthAndroid';
import { runDesktopDeepLinkOAuth } from '@/services/sync/providers/oauth/oauthDesktop';
import { runIosOAuth } from '@/services/sync/providers/oauth/oauthIos';
import type { OAuthClientConfig } from '@/services/sync/providers/oauth/oauthFlow';
import {
  postForm,
  requestTokens,
  type FetchFn,
} from '@/services/sync/providers/oauth/tokenEndpoint';
import type { NeoDBSettings } from '@/types/settings';
import { stubTranslation as _ } from '@/utils/misc';
import { platformFetch } from './NeoDBClient';

// NeoDB signs apps in the Mastodon way: each server is its own OAuth provider,
// so Readest registers itself on the server the reader picks and gets a client
// secret back. Tokens don't expire and there is no refresh. NeoDB ignores PKCE;
// the shared runners send it anyway, harmlessly.

type NeoDBClientCredentials = NonNullable<NeoDBSettings['client']>;

const SCOPE = 'read write';
/** The app's own scheme: Readest already handles `readest://` on every platform. */
export const NEODB_APP_REDIRECT_URI = 'readest://neodb-auth';
export const NEODB_WEB_CALLBACK_PATH = '/neodb-callback';
const PENDING_KEY = 'neodb_web_oauth_pending';

/** Registers Readest as an app on `server`, for one redirect URI. */
export const registerNeoDBApp = async (
  server: string,
  redirectUri: string,
  fetchFn: FetchFn = platformFetch,
): Promise<NeoDBClientCredentials> => {
  const res = await postForm(
    `${server}/api/v1/apps`,
    new URLSearchParams({
      client_name: 'Readest',
      redirect_uris: redirectUri,
      scopes: SCOPE,
      website: 'https://readest.com',
    }),
    fetchFn,
  );
  const data = (await res.json().catch(() => null)) as {
    client_id?: string;
    client_secret?: string;
  } | null;
  if (!res.ok || !data?.client_id || !data.client_secret) {
    console.warn(`NeoDB app registration on ${server} failed: HTTP ${res.status}`);
    throw new Error(_('Unable to register Readest with this server. Check the server address.'));
  }
  return { clientId: data.client_id, clientSecret: data.client_secret };
};

const authEndpoint = (server: string) => `${server}/oauth/authorize`;
const tokenEndpoint = (server: string) => `${server}/oauth/token`;

const resolveOAuthRunner = () => {
  const os = osType();
  if (os === 'android') return runAndroidOAuth;
  if (os === 'ios') return runIosOAuth;
  return runDesktopDeepLinkOAuth;
};

/** App sign-in: the system browser (or the platform's auth session) and back. */
export const signInToNeoDB = async (server: string) => {
  const client = await registerNeoDBApp(server, NEODB_APP_REDIRECT_URI);
  const config: OAuthClientConfig = {
    clientId: client.clientId,
    clientSecret: client.clientSecret,
    scope: SCOPE,
    authEndpoint: authEndpoint(server),
    tokenEndpoint: tokenEndpoint(server),
    redirectUri: NEODB_APP_REDIRECT_URI,
    redirectScheme: 'readest',
  };
  const { accessToken } = await resolveOAuthRunner()(config, platformFetch);
  return { accessToken, client };
};

const webRedirectUri = () => `${window.location.origin}${NEODB_WEB_CALLBACK_PATH}`;

/**
 * Web sign-in, first half: registers the app for this origin's callback page,
 * keeps what the callback needs in sessionStorage and returns the URL to send
 * the whole page to (Readest web's COOP rules out a popup).
 */
export const beginNeoDBWebSignIn = async (
  server: string,
  returnPath: string,
  fetchFn: FetchFn = platformFetch,
): Promise<string> => {
  const client = await registerNeoDBApp(server, webRedirectUri(), fetchFn);
  const state = crypto.randomUUID();
  sessionStorage.setItem(PENDING_KEY, JSON.stringify({ server, client, state, returnPath }));
  const url = new URL(authEndpoint(server));
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: client.clientId,
    redirect_uri: webRedirectUri(),
    scope: SCOPE,
    state,
  }).toString();
  return url.toString();
};

/** Web sign-in, second half, on the callback page: `search` is its query string. */
export const completeNeoDBWebSignIn = async (search: string, fetchFn: FetchFn = platformFetch) => {
  const pending = sessionStorage.getItem(PENDING_KEY);
  sessionStorage.removeItem(PENDING_KEY);
  const params = new URLSearchParams(search);
  const error = params.get('error');
  if (error) throw new Error(error);
  // A lost, forged or code-less return: nothing to tell the reader but to retry.
  const unfinished = () => new Error(_('The sign-in didn’t finish. Start it again from Settings.'));
  if (!pending) throw unfinished();
  const { server, client, state, returnPath } = JSON.parse(pending) as {
    server: string;
    client: NeoDBClientCredentials;
    state: string;
    returnPath: string;
  };
  const code = params.get('code');
  if (params.get('state') !== state || !code) throw unfinished();
  const { accessToken } = await requestTokens(
    tokenEndpoint(server),
    new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: client.clientId,
      client_secret: client.clientSecret,
      redirect_uri: webRedirectUri(),
    }),
    'exchange',
    fetchFn,
  );
  return { server, accessToken, client, returnPath };
};

/** Best effort: signing out must not depend on the network. */
export const revokeNeoDBToken = async (
  server: string,
  client: NeoDBClientCredentials,
  token: string,
  fetchFn: FetchFn = platformFetch,
): Promise<void> => {
  try {
    await postForm(
      `${server}/oauth/revoke`,
      new URLSearchParams({
        token,
        client_id: client.clientId,
        client_secret: client.clientSecret,
      }),
      fetchFn,
    );
  } catch {
    // The token stays valid on the server; nothing more can be done offline.
  }
};
