import clsx from 'clsx';
import React, { useEffect, useState } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';
import { isTauriAppPlatform } from '@/services/environment';
import {
  GrimmoryClient,
  grimmoryAccountKey,
  grimmoryConnection,
  normalizeGrimmoryServerUrl,
} from '@/services/grimmory/GrimmoryClient';
import {
  clearGrimmorySession,
  GRIMMORY_OIDC_REDIRECT_URI,
  loadGrimmorySession,
} from '@/services/grimmory/grimmoryOidc';
import { removeGrimmoryLibraryBooks } from '@/services/grimmory/librarySync';
import type { GrimmorySettings, KOSyncStrategy, SystemSettings } from '@/types/settings';
import { debounce } from '@/utils/debounce';
import {
  formatCustomHeadersInput,
  hasCustomHeaders,
  parseCustomHeadersInput,
} from '@/utils/customHeaders';
import { allowsSelfSignedCert } from '@/utils/tls';
import SubPageHeader from '../SubPageHeader';
import {
  BoxedList,
  SectionTitle,
  SettingsRow,
  SettingsSelect,
  SettingsSwitchRow,
  Tips,
} from '../primitives';
import LibrariesToSync from './LibrariesToSync';
import SelfSignedCertSwitch from './SelfSignedCertSwitch';

interface GrimmoryFormProps {
  onBack: () => void;
}

type GrimmorySignIn = 'password' | 'oidc';
type GrimmoryToggleField = 'syncProgress' | 'syncNotes' | 'syncStats' | 'syncBookStates';

const GrimmoryForm: React.FC<GrimmoryFormProps> = ({ onBack }) => {
  const _ = useTranslation();
  const { settings, setSettings, saveSettings } = useSettingsStore();
  const { envConfig, appService } = useEnv();
  const grimmory = settings.grimmory;

  const [url, setUrl] = useState(grimmory.oidc?.serverUrl || grimmory.serverUrl || '');
  const [username, setUsername] = useState(grimmory.username || '');
  const [password, setPassword] = useState('');
  const [connecting, setConnecting] = useState<GrimmorySignIn | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [customHeadersInput, setCustomHeadersInput] = useState(
    formatCustomHeadersInput(grimmory.customHeaders),
  );
  const [headerError, setHeaderError] = useState('');
  const [allowSelfSignedCert, setAllowSelfSignedCert] = useState(allowsSelfSignedCert(grimmory));

  const account = grimmoryConnection(grimmory);

  useEffect(() => {
    if (!grimmory.oidc) return;
    loadGrimmorySession(grimmoryAccountKey(grimmory.oidc)).then(
      (session) => setSessionExpired(!session),
      (error) => console.warn('[Grimmory] Failed to read the session', error),
    );
  }, [grimmory.oidc]);

  const save = async (patch: Partial<GrimmorySettings>) => {
    const { settings } = useSettingsStore.getState();
    const newSettings = { ...settings, grimmory: { ...settings.grimmory, ...patch } };
    setSettings(newSettings);
    await saveSettings(envConfig, newSettings);
  };

  const [saveCustomHeaders] = useState(() =>
    debounce((input: string) => {
      const parsed = parseCustomHeadersInput(input);
      if (parsed.error) {
        setHeaderError(parsed.error);
        return;
      }
      setHeaderError('');
      void save({ customHeaders: hasCustomHeaders(parsed.headers) ? parsed.headers : undefined });
    }, 500),
  );

  const handleConnect = async (method: GrimmorySignIn) => {
    const parsedHeaders = parseCustomHeadersInput(customHeadersInput);
    if (parsedHeaders.error) {
      setHeaderError(parsedHeaders.error);
      return;
    }
    setHeaderError('');
    setConnecting(method);
    const serverUrl = normalizeGrimmoryServerUrl(url);
    const options = {
      customHeaders: hasCustomHeaders(parsedHeaders.headers) ? parsedHeaders.headers : undefined,
      // While connected (Reconnect), the switch changes the setting itself.
      allowSelfSignedCert: account ? allowsSelfSignedCert(grimmory) : allowSelfSignedCert,
    };
    const signIn = async (): Promise<Partial<GrimmorySettings>> => {
      if (method === 'oidc') {
        const client = new GrimmoryClient({ serverUrl, username: '', password: '', ...options });
        return { ...options, oidc: { serverUrl, username: await client.signInWithOidc() } };
      }
      const config = { serverUrl, username: username.trim(), password, ...options };
      const result = await new GrimmoryClient(config).connect();
      if (!result.success) throw new Error(result.message || _('Connection error'));
      return config;
    };
    const fail = (message: string) =>
      eventDispatcher.dispatch('toast', {
        message: `${_('Failed to connect')}: ${message}`,
        type: 'error',
      });
    try {
      const signedIn = await signIn();
      const connected = (s: SystemSettings) => ({
        ...s,
        grimmory: { ...s.grimmory, ...signedIn, enabled: true },
      });
      const before = useSettingsStore.getState().settings;
      // Show the connection only once it is stored, so a failed save leaves
      // nothing to undo.
      await saveSettings(envConfig, connected(before));
      // Keep, and store, anything else that changed during the write.
      const latest = useSettingsStore.getState().settings;
      setSettings(connected(latest));
      if (latest !== before) await saveSettings(envConfig, connected(latest));
    } catch (error) {
      fail(_(error instanceof Error ? error.message : String(error)));
    } finally {
      setConnecting(null);
      setPassword('');
    }
  };

  const handleDisconnect = async () => {
    if (grimmory.oidc) {
      try {
        await clearGrimmorySession();
      } catch (error) {
        console.warn('[Grimmory] Failed to forget the session', error);
        eventDispatcher.dispatch('toast', { message: _('Failed to disconnect'), type: 'error' });
        return;
      }
    }
    saveCustomHeaders.cancel();
    setUsername('');
    setCustomHeadersInput('');
    setAllowSelfSignedCert(true);
    setHeaderError('');
    await save({
      password: '',
      oidc: undefined,
      // They were for this server: the next one connected here must not get them.
      customHeaders: undefined,
      allowSelfSignedCert: undefined,
      enabled: false,
      syncLibrary: false,
      libraryIds: undefined,
      lastLibrarySyncAt: undefined,
    });
    if (appService) await removeGrimmoryLibraryBooks(appService);
    eventDispatcher.dispatch('toast', { message: _('Disconnected'), type: 'info' });
  };

  const toggle = (field: GrimmoryToggleField | 'enabled') => () =>
    save({ [field]: !grimmory[field] });

  const syncLibraryNow = () => void eventDispatcher.dispatch('sync-grimmory-library', {});

  const handleToggleSyncLibrary = async () => {
    const syncLibrary = !grimmory.syncLibrary;
    await save({ syncLibrary });
    if (syncLibrary) syncLibraryNow();
    else if (appService) await removeGrimmoryLibraryBooks(appService);
  };

  const customHeadersField = (onChange: (value: string) => void) => (
    <div className='space-y-1.5'>
      <SectionTitle as='label' htmlFor='grimmory-custom-headers' className='block'>
        {_('Custom Headers (optional)')}
      </SectionTitle>
      <textarea
        id='grimmory-custom-headers'
        value={customHeadersInput}
        onChange={(e) => {
          setCustomHeadersInput(e.target.value);
          onChange(e.target.value);
        }}
        placeholder={formatCustomHeadersInput({
          'CF-Access-Client-Id': 'your-client-id',
          'CF-Access-Client-Secret': 'your-client-secret',
        })}
        className='textarea eink-bordered w-full font-mono text-sm placeholder:text-xs'
        rows={4}
        spellCheck={false}
      />
      <span className='text-xs text-base-content/60'>
        {_('Add one header per line using "Header-Name: value".')}
      </span>
      {headerError && (
        <div className='pt-0.5'>
          <span className='text-xs text-error'>{headerError}</span>
        </div>
      )}
    </div>
  );

  // The redirect goes to the app's own scheme, which the website doesn't have.
  const canUseOidc = isTauriAppPlatform();
  const oidcButton = (label: string) => (
    <button
      type='button'
      onClick={() => handleConnect('oidc')}
      disabled={!!connecting || !url}
      className={clsx(
        'btn btn-ghost eink-bordered',
        'h-10 min-h-10 rounded-lg px-4 text-sm font-medium',
        'focus-visible:ring-base-content/15 focus-visible:outline-hidden focus-visible:ring-2',
        connecting === 'oidc' && 'opacity-60',
      )}
    >
      {connecting === 'oidc' ? <span className='loading loading-spinner loading-sm' /> : label}
    </button>
  );

  const description = account
    ? _('Sync as {{userDisplayName}}', { userDisplayName: account.username })
    : _('Connect to your Grimmory server.');

  return (
    <div className='w-full'>
      <SubPageHeader
        parentLabel={_('Integrations')}
        currentLabel={_('Grimmory')}
        description={description}
        onBack={onBack}
      />

      {account ? (
        <div className='space-y-5'>
          <BoxedList>
            <SettingsSwitchRow
              label={_('Sync Server Connected')}
              checked={grimmory.enabled}
              onChange={toggle('enabled')}
            />
            <SettingsRow label={_('Sync Strategy')}>
              <SettingsSelect
                value={grimmory.strategy}
                onChange={(e) => save({ strategy: e.target.value as KOSyncStrategy })}
                ariaLabel={_('Sync Strategy')}
                options={[
                  { value: 'prompt', label: _('Ask on conflict') },
                  { value: 'silent', label: _('Always use latest') },
                  { value: 'send', label: _('Send only') },
                  { value: 'receive', label: _('Receive only') },
                ]}
              />
            </SettingsRow>
            <SettingsSwitchRow
              label={_('Sync Reading Progress')}
              checked={grimmory.syncProgress}
              onChange={toggle('syncProgress')}
            />
            <SettingsSwitchRow
              label={_('Sync Highlights and Bookmarks')}
              checked={grimmory.syncNotes}
              onChange={toggle('syncNotes')}
            />
            <SettingsSwitchRow
              label={_('Sync Reading Statistics')}
              checked={grimmory.syncStats}
              onChange={toggle('syncStats')}
            />
            <SettingsSwitchRow
              label={_('Sync Reading Status')}
              checked={grimmory.syncBookStates}
              onChange={toggle('syncBookStates')}
            />
            <SettingsSwitchRow
              label={_('Libraries to Sync')}
              checked={!!grimmory.syncLibrary}
              onChange={handleToggleSyncLibrary}
            />
          </BoxedList>

          {grimmory.syncLibrary && (
            <LibrariesToSync
              // The settings sync can bring another server or account while this is open.
              key={JSON.stringify(account)}
              loadLibraries={() => new GrimmoryClient(account).getLibraries()}
              selectedIds={grimmory.libraryIds}
              lastSyncedAt={grimmory.lastLibrarySyncAt}
              onSelect={(libraryIds) => void save({ libraryIds }).then(syncLibraryNow)}
              onSyncNow={syncLibraryNow}
            />
          )}

          <SelfSignedCertSwitch
            checked={allowsSelfSignedCert(grimmory)}
            onChange={() => save({ allowSelfSignedCert: !allowsSelfSignedCert(grimmory) })}
          />

          {customHeadersField(saveCustomHeaders)}

          <div className='flex flex-wrap justify-end gap-2'>
            {grimmory.oidc && sessionExpired && oidcButton(_('Reconnect'))}
            <button
              type='button'
              onClick={handleDisconnect}
              disabled={!!connecting}
              className={clsx(
                'eink-bordered disabled:opacity-60',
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
        <div className='space-y-5'>
          <form
            className='space-y-4'
            onSubmit={(e) => {
              e.preventDefault();
              handleConnect('password');
            }}
          >
            <div className='space-y-1.5'>
              <SectionTitle as='label' htmlFor='grimmory-server-url' className='block'>
                {_('Server URL')}
              </SectionTitle>
              <input
                id='grimmory-server-url'
                type='text'
                placeholder='https://books.example.com'
                dir='ltr'
                className='input eink-bordered settings-content h-11 w-full focus:outline-hidden rtl:text-right'
                spellCheck='false'
                value={url}
                onChange={(e) => setUrl(e.target.value)}
              />
            </div>

            <SelfSignedCertSwitch
              checked={allowSelfSignedCert}
              onChange={() => setAllowSelfSignedCert(!allowSelfSignedCert)}
            />

            <div className='space-y-1.5'>
              <SectionTitle as='label' htmlFor='grimmory-username' className='block'>
                {_('Username')}
              </SectionTitle>
              <input
                id='grimmory-username'
                type='text'
                placeholder={_('Your Username')}
                className='input eink-bordered settings-content h-11 w-full focus:outline-hidden'
                spellCheck='false'
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoComplete='username'
              />
            </div>

            <div className='space-y-1.5'>
              <SectionTitle as='label' htmlFor='grimmory-password' className='block'>
                {_('Password')}
              </SectionTitle>
              <input
                id='grimmory-password'
                type='password'
                placeholder={_('Your Password')}
                className='input eink-bordered settings-content h-11 w-full focus:outline-hidden'
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete='current-password'
              />
            </div>

            {customHeadersField(() => setHeaderError(''))}

            <Tips>
              <li>{_('Sign in with your Grimmory account.')}</li>
              <li>
                {_(
                  'Books are matched by file: a book syncs when the same file is in your Grimmory library.',
                )}
              </li>
              {canUseOidc && (
                <li>
                  {_(
                    'For OIDC, add {{uri}} to the Mobile Redirect URIs in Grimmory and to the redirect URIs at your identity provider.',
                    { uri: GRIMMORY_OIDC_REDIRECT_URI },
                  )}
                </li>
              )}
            </Tips>

            <div className='flex flex-wrap justify-end gap-2 pt-1'>
              {canUseOidc && oidcButton(_('Sign in with {{provider}}', { provider: 'OIDC' }))}
              <button
                type='submit'
                disabled={!!connecting || !url || !username || !password}
                className={clsx(
                  'btn btn-contrast',
                  'h-10 min-h-10 rounded-lg border-0 px-5 text-sm font-medium',
                  'focus-visible:ring-primary/40 focus-visible:outline-hidden focus-visible:ring-2',
                  connecting === 'password' && 'opacity-60',
                )}
              >
                {connecting === 'password' ? (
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

export default GrimmoryForm;
