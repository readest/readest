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
const openOPDSAuthSession = async (authUrl: string, signal: AbortSignal): Promise<string> => {
  switch (osType()) {
    case 'android':
      return (await authWithCustomTab({ authUrl, callbackUrl: OPDS_AUTH_CALLBACK })).redirectUrl;
    case 'ios':
      return (await authWithSafari({ authUrl, callbackScheme: 'opds' })).redirectUrl;
    default:
      return openDesktopAuthSession(authUrl, OPDS_AUTH_CALLBACK, undefined, signal);
  }
};

/**
 * Sign in to the catalog in the browser and return its access token. Aborting
 * `signal` stops a desktop sign-in waiting for its browser.
 */
export const signInToOPDSCatalog = async (
  doc: OPDSAuthDocument,
  signal: AbortSignal,
): Promise<string> => {
  const state = crypto.randomUUID();
  const callback = await openOPDSAuthSession(buildOPDSAuthorizeURL(doc, state), signal);
  return parseOPDSAuthCallback(callback, state, doc);
};
