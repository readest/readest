'use client';

import Image from 'next/image';
import { useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { MdCheck, MdClose } from 'react-icons/md';
import { useAuth } from '@/context/AuthContext';
import { useEnv } from '@/context/EnvContext';
import { useTheme } from '@/hooks/useTheme';
import { useTranslation } from '@/hooks/useTranslation';
import { getAPIBaseUrl } from '@/services/environment';
import { getAppIconSrc } from '@/utils/appIcon';
import { fetchWithAuth } from '@/utils/fetch';
import { navigateToLogin } from '@/utils/nav';
import { forgetSignInReturn } from '@/utils/signInReturn';

const CONNECT_PAUSE_MS = 500;

interface AppRequest {
  name: string;
  host: string;
  path: string;
  local: boolean;
  problem: string | null;
  cancel: string;
}

/**
 * Asks the user whether an AI app may read their library, in the middle of
 * connecting that app to the MCP server (docs/mcp.md). Any app can register
 * under any name, so the page shows where its answer goes: the whole address, as
 * on some hosts anyone can put a page.
 */
export default function AuthorizeApp() {
  const _ = useTranslation();
  const router = useRouter();
  const { user } = useAuth();
  const { appService } = useEnv();
  const endpoint = `${getAPIBaseUrl()}/mcp/authorize?${useSearchParams()?.toString() ?? ''}`;
  const [app, setApp] = useState<AppRequest | null>(null);
  const [status, setStatus] = useState<'busy' | 'idle' | 'failed' | 'invalid'>('busy');
  const [paused, setPaused] = useState(true);
  useTheme({ systemUIVisible: false });

  const load = async () => {
    setStatus('busy');
    try {
      const response = await fetch(endpoint);
      const body = await response.json();
      if (response.ok) setApp(body);
      setStatus(response.ok && !body.problem ? 'idle' : 'invalid');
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

  const busy = status === 'busy';
  const valid = app && !app.problem;
  const canConnect = !!valid && !!user;

  // Another page can ask for a double click and close its window, which covers
  // this one, on the first press. The second must not land on Connect.
  useEffect(() => {
    if (!canConnect) return;
    let timer: ReturnType<typeof setTimeout>;
    const pause = () => {
      setPaused(true);
      clearTimeout(timer);
      timer = setTimeout(() => setPaused(false), CONNECT_PAUSE_MS);
    };
    pause();
    window.addEventListener('focus', pause);
    document.addEventListener('visibilitychange', pause);
    return () => {
      setPaused(true);
      clearTimeout(timer);
      window.removeEventListener('focus', pause);
      document.removeEventListener('visibilitychange', pause);
    };
  }, [canConnect]);

  const abilities: [boolean, string][] = [
    [true, _('See your books and reading progress')],
    [true, _('See your highlights, notes and notebooks')],
    [false, _('Change anything in your library')],
    [false, _('Read the full text of your books')],
    [false, _('See your email, plan or payments')],
  ];
  const error =
    status === 'invalid'
      ? _('This link does not work. Start again from the AI app.')
      : status === 'failed'
        ? _('Please check your connection and try again.')
        : '';

  return (
    <div className='bg-base-100 full-height flex flex-col overflow-y-auto'>
      <main className='mx-auto my-auto flex w-full max-w-[480px] flex-col gap-6 px-4 py-10'>
        <div className='flex items-center justify-center gap-3'>
          {/* A letter and no logo: any app can take any name. */}
          {valid && (
            <>
              <span
                aria-hidden
                className='bg-base-200 eink-bordered flex h-14 w-14 items-center justify-center rounded-xl text-2xl font-semibold'
              >
                {[...app.name][0]!.toUpperCase()}
              </span>
              <span aria-hidden className='border-base-content/50 w-9 border-t-2 border-dashed' />
            </>
          )}
          <Image
            src={getAppIconSrc(appService?.isEink)}
            alt=''
            width={56}
            height={56}
            className='eink-bordered rounded-xl'
          />
        </div>
        {valid && (
          <>
            <h1 className='text-balance break-words text-center text-xl font-semibold tracking-tight'>
              {_('Connect {{app}} to Readest', { app: app.name })}
            </h1>
            <ul className='flex flex-col gap-2 text-sm leading-relaxed'>
              {abilities.map(([can, text]) => {
                const Mark = can ? MdCheck : MdClose;
                return (
                  <li key={text} className='flex gap-2.5'>
                    <Mark
                      role='img'
                      aria-label={can ? _('Yes') : _('No')}
                      className={`mt-0.5 h-[1.35em] w-[1.35em] shrink-0 ${can ? '' : 'text-base-content/60'}`}
                    />
                    {text}
                  </li>
                );
              })}
            </ul>
          </>
        )}
        {error && (
          <p role='alert' className='text-error text-balance text-center text-sm'>
            {error}
          </p>
        )}
        {app && (
          <div className='text-base-content/70 flex flex-col gap-3 text-center text-sm leading-relaxed'>
            {valid && user && <bdi className='break-all'>{user.email}</bdi>}
            <p>
              {_('Takes you back to')}
              {/* In full: what an address ends with, and its path, tell who it belongs to. */}
              <bdi className='block break-all'>
                <span className='text-base-content font-medium'>{app.host}</span>
                {app.path}
              </bdi>
            </p>
            {valid && (
              <p className='text-balance'>
                {_('It sends what it reads to its provider.')}{' '}
                {app.local && `${_('The answer goes to an app on this device.')} `}
                {_('Only connect it if you started this yourself in that app.')}
              </p>
            )}
          </div>
        )}
        {!app && busy && <span className='loading loading-spinner loading-md mx-auto' />}
        {!app && status === 'failed' && (
          <button type='button' className='btn btn-contrast' onClick={load}>
            {_('Try Again')}
          </button>
        )}
        {app && (
          <div className='flex flex-col gap-2'>
            {valid && (
              <button
                type='button'
                className='btn btn-contrast disabled:opacity-50'
                disabled={busy || (canConnect && paused)}
                onClick={user ? allow : () => navigateToLogin(router)}
              >
                {busy ? (
                  <span className='loading loading-spinner loading-sm' />
                ) : user ? (
                  _('Connect')
                ) : (
                  _('Sign in to continue')
                )}
              </button>
            )}
            <button
              type='button'
              className='btn btn-ghost eink-bordered'
              disabled={busy}
              onClick={() => window.location.replace(app.cancel)}
            >
              {valid ? _('Cancel') : _('Go Back')}
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
