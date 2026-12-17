import { type as osType } from '@tauri-apps/plugin-os';
import { authWithCustomTab, authWithSafari } from '@/app/auth/utils/nativeAuth';
import { openDesktopAuthSession } from '@/services/sync/providers/oauth/oauthDesktop';
import {
  buildOPDSAuthorizeURL,
  OPDS_AUTH_CALLBACK,
  parseOPDSAuthCallback,
  type OPDSAuthDocument,
} from './opdsAuth';

/** Open the sign-in page and resolve with the callback the browser hands back. */
const openOPDSAuthSession = async (authUrl: string): Promise<string> => {
  switch (osType()) {
    case 'android':
      return (await authWithCustomTab({ authUrl, callbackUrl: OPDS_AUTH_CALLBACK })).redirectUrl;
    case 'ios':
      return (await authWithSafari({ authUrl, callbackScheme: 'opds' })).redirectUrl;
    default:
      return openDesktopAuthSession(authUrl, OPDS_AUTH_CALLBACK);
  }
};

/** Sign in to the catalog in the browser and return its access token. */
export const signInToOPDSCatalog = async (doc: OPDSAuthDocument): Promise<string> => {
  const state = crypto.randomUUID();
  const callback = await openOPDSAuthSession(buildOPDSAuthorizeURL(doc, state));
  return parseOPDSAuthCallback(callback, state, doc);
};
