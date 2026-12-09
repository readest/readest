import clsx from 'clsx';
import React, { useState } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';
import { isWebAppPlatform } from '@/services/environment';
import { DEFAULT_NEODB_SETTINGS } from '@/services/constants';
import { NeoDBClient, normalizeNeoDBServer } from '@/services/neodb';
import { beginNeoDBWebSignIn, revokeNeoDBToken, signInToNeoDB } from '@/services/neodb/neodbOAuth';
import type { NeoDBSettings } from '@/types/settings';
import SubPageHeader from '../SubPageHeader';
import { SectionTitle, SettingLabel } from '../primitives';
import { Toggle } from '@/components/primitives/toggle';

interface NeoDBFormProps {
  onBack: () => void;
}

const NeoDBForm: React.FC<NeoDBFormProps> = ({ onBack }) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const { settings, setSettings, saveSettings } = useSettingsStore();

  const neodb = settings.neodb ?? DEFAULT_NEODB_SETTINGS;
  const isConfigured = !!neodb.accessToken;

  const [serverInput, setServerInput] = useState(() => neodb.server.replace(/^https?:\/\//, ''));
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState<'oauth' | 'token' | null>(null);

  const save = async (next: NeoDBSettings) => {
    const newSettings = { ...settings, neodb: next };
    setSettings(newSettings);
    await saveSettings(envConfig, newSettings);
  };

  const fail = (error: unknown) =>
    eventDispatcher.dispatch('toast', {
      message: _('Unable to sign in to NeoDB: {{error}}', {
        error: error instanceof Error ? error.message : String(error),
      }),
      type: 'error',
    });

  const connect = async (
    method: 'oauth' | 'token',
    signIn: (server: string) => Promise<{ accessToken: string; client?: NeoDBSettings['client'] }>,
  ) => {
    const server = normalizeNeoDBServer(serverInput);
    if (!server) {
      eventDispatcher.dispatch('toast', {
        message: _('Enter a valid server address'),
        type: 'error',
      });
      return;
    }
    setBusy(method);
    try {
      const { accessToken, client } = await signIn(server);
      const { username } = await new NeoDBClient({ server, accessToken }).getMe();
      await save({ ...neodb, enabled: true, server, accessToken, username, client });
    } catch (error) {
      fail(error);
    } finally {
      setBusy(null);
      setToken('');
    }
  };

  const handleSignIn = () =>
    connect('oauth', async (server) => {
      if (!isWebAppPlatform()) return signInToNeoDB(server);
      // The page leaves for the server; /neodb-callback finishes the sign-in.
      const returnPath = window.location.pathname + window.location.search;
      window.location.assign(await beginNeoDBWebSignIn(server, returnPath));
      return new Promise<never>(() => {});
    });

  const handleToken = () => connect('token', async () => ({ accessToken: token.trim() }));

  const handleDisconnect = async () => {
    const { server, client, accessToken } = neodb;
    await save({ ...DEFAULT_NEODB_SETTINGS, server });
    // Not awaited: signing out must not wait on the network.
    if (client) void revokeNeoDBToken(server, client, accessToken);
    eventDispatcher.dispatch('toast', { message: _('Disconnected from NeoDB'), type: 'info' });
  };

  const lastSyncedLabel = neodb.lastSyncedAt
    ? new Date(neodb.lastSyncedAt).toLocaleString()
    : _('Never');

  const description: string = isConfigured
    ? _('Connected to {{server}} as {{user}}. Last synced {{time}}.', {
        server: neodb.server.replace(/^https?:\/\//, ''),
        user: neodb.username,
        time: lastSyncedLabel,
      })
    : _('Connect your NeoDB account to sync reading progress and notes');

  const developerUrl = `${normalizeNeoDBServer(serverInput) || neodb.server}/developer`;

  return (
    <div className='w-full'>
      <SubPageHeader
        parentLabel={_('Integrations')}
        currentLabel={_('NeoDB')}
        description={description}
        onBack={onBack}
      />

      {isConfigured ? (
        <div className='space-y-5'>
          <div className='card eink-bordered border-base-200 bg-base-100 overflow-hidden border'>
            <div className='divide-base-200 divide-y'>
              <label className='flex min-h-14 items-center justify-between px-4'>
                <SettingLabel>{_('Sync Enabled')}</SettingLabel>
                <Toggle
                  checked={neodb.enabled}
                  onChange={() => save({ ...neodb, enabled: !neodb.enabled })}
                />
              </label>
              <label className='flex min-h-14 items-center justify-between px-4'>
                <SettingLabel>{_('Auto Sync')}</SettingLabel>
                <Toggle
                  checked={neodb.autoSync === true}
                  onChange={() => save({ ...neodb, autoSync: neodb.autoSync !== true })}
                />
              </label>
            </div>
          </div>

          <div className='flex justify-end'>
            <button
              type='button'
              onClick={handleDisconnect}
              className={clsx(
                'eink-bordered',
                'h-10 rounded-lg px-4 text-sm font-medium',
                'text-error hover:bg-error/10',
                'transition-colors duration-150',
                'focus-visible:ring-error/40 focus-visible:outline-hidden focus-visible:ring-2',
              )}
            >
              {_('Disconnect')}
            </button>
          </div>
        </div>
      ) : (
        <div className='space-y-6'>
          <form
            className='space-y-5'
            onSubmit={(event) => {
              event.preventDefault();
              void handleSignIn();
            }}
          >
            <div className='space-y-1.5'>
              <SectionTitle as='label' htmlFor='neodb-server' className='block'>
                {_('Server URL')}
              </SectionTitle>
              <input
                id='neodb-server'
                type='text'
                inputMode='url'
                autoCapitalize='off'
                autoCorrect='off'
                className='input eink-bordered h-11 w-full text-sm focus:outline-hidden'
                spellCheck='false'
                placeholder='neodb.social'
                value={serverInput}
                onChange={(e) => setServerInput(e.target.value)}
              />
            </div>
            <div className='flex justify-end'>
              <button
                type='submit'
                disabled={!!busy || !serverInput.trim()}
                className={clsx(
                  'btn btn-primary',
                  'h-10 min-h-10 rounded-lg border-0 px-5 text-sm font-medium',
                  'focus-visible:ring-primary/40 focus-visible:outline-hidden focus-visible:ring-2',
                  busy === 'oauth' && 'opacity-60',
                )}
              >
                {busy === 'oauth' ? (
                  <span className='loading loading-spinner loading-sm' />
                ) : (
                  _('Sign In')
                )}
              </button>
            </div>
          </form>

          <form
            className='space-y-1.5'
            onSubmit={(event) => {
              event.preventDefault();
              void handleToken();
            }}
          >
            <SectionTitle as='label' htmlFor='neodb-token' className='block'>
              {_('Access Token')}
            </SectionTitle>
            <p className='text-base-content/70 text-sm'>
              {_('Get your access token at')}{' '}
              <a href={developerUrl} target='_blank' rel='noopener noreferrer' className='link'>
                {developerUrl.replace(/^https?:\/\//, '')}
              </a>
            </p>
            <div className='flex gap-2 pt-1'>
              <input
                id='neodb-token'
                type='password'
                autoComplete='off'
                className='input eink-bordered h-10 min-w-0 flex-1 text-sm focus:outline-hidden'
                spellCheck='false'
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
              <button
                type='submit'
                disabled={!!busy || !token.trim() || !serverInput.trim()}
                className='btn btn-contrast h-10 min-h-10 shrink-0 rounded-lg px-4 text-sm'
              >
                {busy === 'token' ? (
                  <span className='loading loading-spinner loading-sm' />
                ) : (
                  _('Connect')
                )}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

export default NeoDBForm;
