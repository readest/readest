/**
 * Dropbox's binding to the shared PersistedOAuth (refreshing access tokens,
 * keychain refresh-token slot) and the account label shown in Settings.
 */
import { PersistedOAuth } from '@/services/sync/providers/oauth/persistedOAuth';
import {
  createKeychainTokenPersistence,
  type TokenPersistence,
} from '@/services/sync/providers/oauth/keychainTokenStore';
import type { FetchFn, TokenSet } from '@/services/sync/providers/oauth/tokenEndpoint';
import { DROPBOX_API } from './DropboxProvider';
import { DROPBOX_TOKEN_ENDPOINT } from './dropboxOAuthConfig';

export const createDropboxTokenPersistence = (): Promise<TokenPersistence | null> =>
  createKeychainTokenPersistence('dropbox_token_set', 'Dropbox');

/** The account's email, else its display name; null when Dropbox doesn't answer. */
export const resolveDropboxAccountLabel = async (
  accessToken: string,
  fetchFn: FetchFn,
): Promise<string | null> => {
  // A no-argument endpoint: no body and no Content-Type.
  const res = await fetchFn(`${DROPBOX_API}/users/get_current_account`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    // Raw tauriFetch frees its native response only once the body is read.
    await res.arrayBuffer().catch(() => {});
    return null;
  }
  const body = (await res.json()) as { email?: string; name?: { display_name?: string } };
  return body.email ?? body.name?.display_name ?? null;
};

export const createDropboxAuth = (deps: {
  clientId: string;
  fetchFn: FetchFn;
  persistence: TokenPersistence;
  initialTokens?: TokenSet;
}): PersistedOAuth =>
  new PersistedOAuth({
    ...deps,
    tokenEndpoint: DROPBOX_TOKEN_ENDPOINT,
    providerLabel: 'Dropbox',
    resolveAccountLabel: resolveDropboxAccountLabel,
  });
