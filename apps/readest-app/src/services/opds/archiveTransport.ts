import { fetch as tauriFetch } from '@tauri-apps/plugin-http';

import {
  createBasicAuth,
  createDigestAuth,
  parseDigestChallenge,
  withOriginSuppressed,
} from '@/app/opds/utils/opdsReq';
import { READEST_OPDS_USER_AGENT } from '@/services/constants';
import { isTauriAppPlatform, isWebAppPlatform } from '@/services/environment';
import { tlsFetchOptions } from '@/utils/tls';

const getArchiveURL = (value: string) => {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
    url.hash = '';
    return url;
  } catch {
    return;
  }
};

export const canReadOPDSArchive = (value: string) => {
  const url = getArchiveURL(value);
  return (
    !!url &&
    (isTauriAppPlatform() || (isWebAppPlatform() && url.origin === globalThis.location?.origin))
  );
};

type ArchiveAuth = {
  username?: string;
  password?: string;
  customHeaders?: Record<string, string>;
  allowSelfSignedCert?: boolean;
};

export const createOPDSArchiveTransport = (
  value: string,
  { username, password, customHeaders, allowSelfSignedCert = false }: ArchiveAuth = {},
): typeof fetch => {
  const url = getArchiveURL(value);
  if (!url || !canReadOPDSArchive(url.href)) throw new Error('Unsupported OPDS archive route');

  const native = isTauriAppPlatform();
  const uri = url.pathname + url.search;
  let digestChallenge: string | undefined;
  const nonceCounts = new Map<string, number>();
  const basic = username && password ? createBasicAuth(username, password) : undefined;
  const digestFor = (challenge: string, method: string) => {
    const nonce = parseDigestChallenge(challenge)['nonce'] ?? '';
    const count = (nonceCounts.get(nonce) ?? 0) + 1;
    nonceCounts.set(nonce, count);
    return createDigestAuth(username!, password!, challenge, method, uri, count);
  };
  const request = (headers: Headers, init?: RequestInit) => {
    const options: RequestInit = { ...init, headers, cache: 'no-store', redirect: 'error' };
    return native
      ? tauriFetch(url.href, {
          ...options,
          ...tlsFetchOptions(allowSelfSignedCert),
          maxRedirections: 0,
        })
      : fetch(url.href, { ...options, mode: 'same-origin', credentials: 'omit' });
  };

  return async (_input, init) => {
    const headers = new Headers(
      withOriginSuppressed({
        'User-Agent': READEST_OPDS_USER_AGENT,
        Accept: '*/*',
        ...customHeaders,
      }),
    );
    headers.delete('Range');
    headers.delete('If-Range');
    new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
    if (native) headers.set('Accept-Encoding', 'identity');
    if (digestChallenge && username && password) {
      headers.set('Authorization', await digestFor(digestChallenge, init?.method ?? 'GET'));
    } else if (basic) {
      headers.set('Authorization', basic);
    }

    let response = await request(headers, init);
    if (response.status === 400 && basic && !digestChallenge) {
      await response.body?.cancel().catch(() => undefined);
      headers.delete('Authorization');
      response = await request(headers, init);
    }
    const challenge = response.headers.get('WWW-Authenticate');
    if (
      (response.status === 401 || response.status === 403) &&
      challenge?.toLowerCase().startsWith('digest') &&
      username &&
      password
    ) {
      await response.body?.cancel().catch(() => undefined);
      digestChallenge = challenge;
      headers.set('Authorization', await digestFor(challenge, init?.method ?? 'GET'));
      response = await request(headers, init);
    }
    return response;
  };
};
