/**
 * Connect and disconnect Dropbox from the settings UI. Native runs the shared
 * PKCE flow for the platform (system browser + deep link on desktop, Custom Tab
 * on Android, ASWebAuthenticationSession on iOS) and keeps the refresh token in
 * the keychain; web redirects the page to Dropbox and finishes in
 * `/dropbox-callback`.
 */
import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { type as osType } from '@tauri-apps/plugin-os';
import { isWebAppPlatform } from '@/services/environment';
import { resetFileSyncProviderCache } from '@/services/sync/file/providerRegistry';
import { runAndroidOAuth } from '@/services/sync/providers/oauth/oauthAndroid';
import { runDesktopDeepLinkOAuth } from '@/services/sync/providers/oauth/oauthDesktop';
import { runIosOAuth } from '@/services/sync/providers/oauth/oauthIos';
import type { FetchFn } from '@/services/sync/providers/oauth/tokenEndpoint';
import { createDropboxAuth, createDropboxTokenPersistence } from './dropboxAuth';
import { buildDropboxOAuthConfig, getDropboxAppKey } from './dropboxOAuthConfig';
import { beginWebDropboxRedirect, webDropboxTokenPersistence } from './webAuthCodeFlow';

const runOAuthForPlatform = () => {
  const os = osType();
  return os === 'android' ? runAndroidOAuth : os === 'ios' ? runIosOAuth : runDesktopDeepLinkOAuth;
};

/**
 * Sign in to Dropbox and return the account label. The refresh token is saved
 * before this resolves, and a failed save throws, so the caller never switches
 * Dropbox on with a token that won't survive a restart. On web the page
 * navigates away and the promise never settles.
 */
export const runDropboxConnect = async (): Promise<{ accountLabel: string | null }> => {
  // The cached provider holds the previous connection's tokens.
  resetFileSyncProviderCache();
  const clientId = getDropboxAppKey();
  if (isWebAppPlatform()) {
    await beginWebDropboxRedirect({
      clientId,
      returnPath: window.location.pathname + window.location.search,
    });
  }
  const persistence = await createDropboxTokenPersistence();
  if (!persistence) throw new Error('Dropbox needs secure storage for its sign-in');
  const fetchFn = tauriFetch as unknown as FetchFn;
  const tokens = await runOAuthForPlatform()(buildDropboxOAuthConfig(clientId), fetchFn);
  await persistence.save(tokens);
  const auth = createDropboxAuth({ clientId, fetchFn, persistence, initialTokens: tokens });
  const accountLabel = await auth.accountLabel().catch((e) => {
    console.warn('[dropbox] account label fetch failed', e);
    return null;
  });
  return { accountLabel };
};

/** Forget the stored token; the caller clears the settings flag. */
export const runDropboxDisconnect = async (): Promise<void> => {
  resetFileSyncProviderCache();
  const persistence = isWebAppPlatform()
    ? webDropboxTokenPersistence
    : await createDropboxTokenPersistence();
  await persistence?.clear();
};
