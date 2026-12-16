/**
 * Assemble the Dropbox {@link FileSyncProvider}, or `null` on a native build
 * with no keychain for the refresh token.
 */
import { bufferedTauriFetch } from '@/services/sync/providers/bufferedFetch';
import { isWebAppPlatform } from '@/services/environment';
import type { FileSyncProvider } from '@/services/sync/file/provider';
import { createDropboxProvider, type FetchFn } from './DropboxProvider';
import { createDropboxAuth, createDropboxTokenPersistence } from './dropboxAuth';
import { getDropboxAppKey } from './dropboxOAuthConfig';
import { webDropboxTokenPersistence } from './webAuthCodeFlow';

export const buildDropboxProvider = async (): Promise<FileSyncProvider | null> => {
  const clientId = getDropboxAppKey();
  // Web: plain fetch, bound so it isn't called with the wrong receiver.
  // Native: the plugin fetch, which reads every body so no socket leaks (#8740).
  const web = isWebAppPlatform();
  const persistence = web ? webDropboxTokenPersistence : await createDropboxTokenPersistence();
  if (!persistence) return null;
  const fetchFn = (web ? globalThis.fetch.bind(globalThis) : bufferedTauriFetch) as FetchFn;
  return createDropboxProvider(createDropboxAuth({ clientId, fetchFn, persistence }), fetchFn);
};
