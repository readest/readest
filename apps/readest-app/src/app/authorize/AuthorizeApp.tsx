'use client';

import Image from 'next/image';
import { useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { useEnv } from '@/context/EnvContext';
import { useTheme } from '@/hooks/useTheme';
import { useTranslation } from '@/hooks/useTranslation';
import { getAPIBaseUrl } from '@/services/environment';
import { getAppIconSrc } from '@/utils/appIcon';
import { fetchWithAuth } from '@/utils/fetch';
import { navigateToLogin } from '@/utils/nav';
import { forgetSignInReturn, rememberSignInReturn } from '@/utils/signInReturn';
import { BoxedList, SettingsRow } from '@/components/settings/primitives';

interface AppRequest {
  name: string;
  host: string;
  local: boolean;
  cancel: string;
}

/**
 * Asks the user whether an AI app may read their library, in the middle of
 * connecting that app to the MCP server (docs/mcp.md). Any app can register
 * under any name, so the page shows where its answer goes.
 */
export default function AuthorizeApp() {
  const _ = useTranslation();
  const router = useRouter();
  const { user } = useAuth();
  const { appService } = useEnv();
  const endpoint = `${getAPIBaseUrl()}/mcp/authorize?${useSearchParams()?.toString() ?? ''}`;
  const [app, setApp] = useState<AppRequest | null>(null);
  const [status, setStatus] = useState<'busy' | 'idle' | 'failed' | 'invalid'>('busy');
  useTheme({ systemUIVisible: false });

  const load = async () => {
    setStatus('busy');
    try {
      const response = await fetch(endpoint);
      const body = await response.json();
      if (body.redirect) {
        window.location.replace(body.redirect);
        return;
      }
      if (response.ok) setApp(body);
      setStatus(response.ok ? 'idle' : 'invalid');
    } catch {
      setStatus('failed');
    }
  };

  useEffect(() => {
    forgetSignInReturn();
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [endpoint]);

  const allow = async () => {
    setStatus('busy');
    try {
      const response = await fetchWithAuth(endpoint, { method: 'POST' });
      window.location.replace((await response.json()).redirect);
    } catch {
      setStatus('failed');
    }
  };

  const signIn = () => {
    rememberSignInReturn(window.location.pathname + window.location.search);
    navigateToLogin(router);
  };

  const busy = status === 'busy';
  const error =
    status === 'invalid'
      ? _('This link does not work. Start again from the AI app.')
      : status === 'failed'
        ? _('Please check your connection and try again.')
        : '';

  return (
    <div className='bg-base-100 full-height flex flex-col overflow-y-auto'>
      <main className='mx-auto my-auto flex w-full max-w-[480px] flex-col gap-6 px-4 py-10'>
        <Image
          src={getAppIconSrc(appService?.isEink)}
          alt=''
          width={56}
          height={56}
          className='eink-bordered mx-auto rounded-xl'
        />
        {app && (
          <>
            <div className='flex flex-col gap-2 text-center'>
              <h1 className='text-balance break-words text-xl font-semibold tracking-tight'>
                {_('Let {{app}} read your library?', { app: app.name })}
              </h1>
              <p className='text-base-content/70 text-balance text-sm leading-relaxed'>
                {_(
                  'It can read your book list, reading progress, highlights and notes, and sends them to its provider. It cannot change anything.',
                )}
              </p>
            </div>
            <BoxedList>
              {/* In full: what a long address ends with tells who it belongs to. */}
              <SettingsRow label={_('Takes you back to')}>
                <bdi className='text-base-content/65 min-w-0 break-all py-2 text-end text-[0.8em]'>
                  {app.host}
                </bdi>
              </SettingsRow>
              {user && (
                <SettingsRow label={_('Account')}>
                  <bdi className='text-base-content/65 min-w-0 break-all py-2 text-end text-[0.8em]'>
                    {user.email}
                  </bdi>
                </SettingsRow>
              )}
            </BoxedList>
            <p className='text-base-content/70 text-balance text-center text-sm leading-relaxed'>
              {app.local && `${_('The answer goes to an app on this device.')} `}
              {_('Only allow it if you started this yourself in that app.')}
            </p>
          </>
        )}
        {error && (
          <p role='alert' className='text-error text-balance text-center text-sm'>
            {error}
          </p>
        )}
        {!app && busy && <span className='loading loading-spinner loading-md mx-auto' />}
        {!app && status === 'failed' && (
          <button type='button' className='btn btn-contrast' onClick={load}>
            {_('Try Again')}
          </button>
        )}
        {app && (
          <div className='flex flex-col gap-2'>
            <button
              type='button'
              className='btn btn-contrast'
              disabled={busy}
              onClick={user ? allow : signIn}
            >
              {busy ? (
                <span className='loading loading-spinner loading-sm' />
              ) : user ? (
                _('Allow')
              ) : (
                _('Sign in to continue')
              )}
            </button>
            <button
              type='button'
              className='btn btn-ghost eink-bordered'
              disabled={busy}
              onClick={() => window.location.replace(app.cancel)}
            >
              {_('Cancel')}
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
