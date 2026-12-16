'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { eventDispatcher } from '@/utils/event';
import { exchangeCode } from '@/services/sync/providers/oauth/tokenEndpoint';
import { resolveDropboxAccountLabel } from '@/services/sync/providers/dropbox/dropboxAuth';
import {
  DROPBOX_TOKEN_ENDPOINT,
  getDropboxAppKey,
} from '@/services/sync/providers/dropbox/dropboxOAuthConfig';
import {
  consumeWebDropboxRedirect,
  dropboxWebRedirectUri,
  webDropboxTokenPersistence,
} from '@/services/sync/providers/dropbox/webAuthCodeFlow';
import { persistCloudProviderEnabled } from '@/components/settings/integrations/cloudSync';

/**
 * OAuth return route for the web Dropbox connect: check the CSRF state,
 * exchange the code for tokens, store them, switch Dropbox on, then go back to
 * where the user started. See `dropbox/webAuthCodeFlow.ts`.
 *
 * The stash can be read only once, so the exchange runs once per page load,
 * even when dev Strict Mode or a dependency change runs the effect again.
 */
export default function DropboxCallback() {
  const router = useRouter();
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    (async () => {
      const { state, verifier, returnPath } = consumeWebDropboxRedirect();
      const params = new URLSearchParams(window.location.search);
      const code = params.get('code');
      try {
        const oauthError = params.get('error');
        if (oauthError) throw new Error(oauthError);
        if (!state || params.get('state') !== state) throw new Error('state mismatch');
        if (!code || !verifier) throw new Error('missing code or verifier');

        const fetchFn = globalThis.fetch.bind(globalThis);
        const tokens = await exchangeCode(
          {
            code,
            verifier,
            clientId: getDropboxAppKey(),
            redirectUri: dropboxWebRedirectUri(),
            tokenEndpoint: DROPBOX_TOKEN_ENDPOINT,
          },
          fetchFn,
        );
        await webDropboxTokenPersistence.save(tokens);
        const accountLabel = await resolveDropboxAccountLabel(tokens.accessToken, fetchFn).catch(
          () => null,
        );
        await persistCloudProviderEnabled(envConfig, 'dropbox', true, (s) => ({
          ...s,
          dropbox: { ...s.dropbox, accountLabel: accountLabel ?? s.dropbox?.accountLabel },
        }));
        eventDispatcher.dispatch('toast', { type: 'info', message: _('Connected') });
      } catch (e) {
        console.warn('[dropbox] web callback failed', e);
        eventDispatcher.dispatch('toast', { type: 'error', message: _('Failed to connect') });
      } finally {
        router.replace(returnPath);
      }
    })();
  }, [envConfig, router, _]);

  return (
    <div className='fixed inset-0 z-50 flex items-center justify-center'>
      <span className='loading loading-infinity loading-xl w-20' />
    </div>
  );
}
