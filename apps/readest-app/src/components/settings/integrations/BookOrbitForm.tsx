import clsx from 'clsx';
import React, { useState, useEffect, useCallback } from 'react';
import { md5 } from 'js-md5';
import { type as osType } from '@tauri-apps/plugin-os';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';
import { MdCloudSync } from 'react-icons/md';
import { BookOrbitClient } from '@/services/bookorbit/BookOrbitClient';
import type { BookOrbitLibrary } from '@/services/bookorbit/client';
import { createBookOrbitClient } from '@/services/bookorbit/createClient';
import { revokeBookOrbitStream } from '@/services/bookorbit/mediaProxy';
import { removeBookOrbitLibraryBooks } from '@/services/bookorbit/librarySync';
import { isBookOrbitAudioFilePath } from '@/services/bookorbit/audiobookId';
import { ttsSessionManager } from '@/services/tts/TTSSessionManager';
import { useLibraryStore } from '@/store/libraryStore';
import type { BookOrbitSettings, KOSyncStrategy } from '@/types/settings';
import { debounce } from '@/utils/debounce';
import { getOSPlatform } from '@/utils/misc';
import {
  formatCustomHeadersInput,
  hasCustomHeaders,
  parseCustomHeadersInput,
} from '@/utils/customHeaders';
import SubPageHeader from '../SubPageHeader';
import {
  BoxedList,
  NavigationRow,
  SectionTitle,
  SettingsRow,
  SettingsSelect,
  SettingsSwitchRow,
  Tips,
} from '../primitives';
import { allowsSelfSignedCert } from '@/utils/tls';
import SelfSignedCertSwitch from './SelfSignedCertSwitch';

interface BookOrbitFormProps {
  onBack: () => void;
}

type BookOrbitToggleField = 'syncProgress' | 'syncNotes' | 'syncStats' | 'syncBookStates';

const BookOrbitForm: React.FC<BookOrbitFormProps> = ({ onBack }) => {
  const _ = useTranslation();
  const { settings, setSettings, saveSettings } = useSettingsStore();
  const { envConfig, appService } = useEnv();

  const [url, setUrl] = useState(settings.bookorbit.serverUrl || '');
  const [username, setUsername] = useState(settings.bookorbit.username || '');
  const [password, setPassword] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState<'connecting' | 'testing' | null>(null);
  const [editingCredentials, setEditingCredentials] = useState(false);
  const [deviceName, setDeviceName] = useState('');
  const [osName, setOsName] = useState('');
  const [customHeadersInput, setCustomHeadersInput] = useState(
    formatCustomHeadersInput(settings.bookorbit.customHeaders),
  );
  const [headerError, setHeaderError] = useState('');
  // A connection accepts self-signed certificates unless the user turns it off.
  const [allowSelfSignedCert, setAllowSelfSignedCert] = useState(
    allowsSelfSignedCert(settings.bookorbit),
  );
  const [libraries, setLibraries] = useState<BookOrbitLibrary[] | null>(null);
  const [libError, setLibError] = useState('');

  useEffect(() => {
    const formatOsName = (name: string): string => {
      if (!name) return '';
      if (name.toLowerCase() === 'macos') return 'macOS';
      if (name.toLowerCase() === 'ios') return 'iOS';
      return name.charAt(0).toUpperCase() + name.slice(1);
    };

    const getOsName = async () => {
      let name = '';
      if (appService?.appPlatform === 'tauri') {
        name = await osType();
      } else {
        const platform = getOSPlatform();
        if (platform !== 'unknown') {
          name = platform;
        }
      }
      setOsName(formatOsName(name));
    };
    getOsName();
  }, [appService]);

  useEffect(() => {
    const defaultName = osName ? `Readest (${osName})` : 'Readest';
    setDeviceName(settings.bookorbit.deviceName || defaultName);
  }, [settings.bookorbit.deviceName, osName]);

  // Progress, highlights and statistics use the KOReader API, which takes no API key.
  const hasLogin = !!settings.bookorbit.userkey;
  const isConfigured = hasLogin || !!settings.bookorbit.apiKey;
  const hasRestAuth = Boolean(settings.bookorbit.password || settings.bookorbit.apiKey);

  useEffect(() => {
    if (!isConfigured || !settings.bookorbit.syncLibrary || !hasRestAuth) return;
    let cancelled = false;
    setLibError('');
    const client = createBookOrbitClient();
    if (!client) return;
    client
      .getLibraries()
      .then((libs) => {
        if (!cancelled) setLibraries(libs);
      })
      .catch(() => {
        if (!cancelled) setLibError(_('Failed to load libraries from the server.'));
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isConfigured,
    settings.bookorbit.syncLibrary,
    settings.bookorbit.serverUrl,
    settings.bookorbit.username,
    settings.bookorbit.password,
    settings.bookorbit.apiKey,
  ]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const debouncedSaveDeviceName = useCallback(
    debounce((newDeviceName: string) => {
      // As they are now: Disconnect or a switch may have changed them since the edit.
      const { settings } = useSettingsStore.getState();
      const newSettings = {
        ...settings,
        bookorbit: { ...settings.bookorbit, deviceName: newDeviceName },
      };
      setSettings(newSettings);
      saveSettings(envConfig, newSettings);
    }, 500),
    [setSettings, saveSettings, envConfig],
  );

  const handleDeviceNameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newName = e.target.value;
    setDeviceName(newName);
    debouncedSaveDeviceName(newName);
  };

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const debouncedSaveCustomHeaders = useCallback(
    debounce((input: string) => {
      const parsed = parseCustomHeadersInput(input);
      if (parsed.error) {
        setHeaderError(parsed.error);
        return;
      }
      setHeaderError('');
      const { settings } = useSettingsStore.getState();
      const bookorbit = {
        ...settings.bookorbit,
        customHeaders: hasCustomHeaders(parsed.headers) ? parsed.headers : undefined,
      };
      const newSettings = { ...settings, bookorbit };
      setSettings(newSettings);
      saveSettings(envConfig, newSettings);
    }, 500),
    [setSettings, saveSettings, envConfig],
  );

  const handleCustomHeadersChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const newInput = e.target.value;
    setCustomHeadersInput(newInput);
    debouncedSaveCustomHeaders(newInput);
  };

  // While editing, a blank password keeps the saved one.
  const keptLogin = isConfigured && username ? settings.bookorbit : null;
  const canConnect = !!url && !!(apiKey.trim() || (username && (password || keptLogin?.password)));

  /** What the form would save, or null when the custom headers can't be read. */
  const getEnteredConfig = (): Partial<BookOrbitSettings> | null => {
    const key = apiKey.trim();
    const userkey = username && password ? md5(password) : keptLogin?.userkey || '';
    const credentials = {
      username: userkey ? username : '',
      userkey,
      // With an API key the REST API needs no password, so none is kept.
      password: key || !userkey ? '' : password || keptLogin?.password || '',
      apiKey: key,
    };
    if (isConfigured) return credentials;
    const parsedHeaders = parseCustomHeadersInput(customHeadersInput);
    if (parsedHeaders.error) {
      setHeaderError(parsedHeaders.error);
      return null;
    }
    setHeaderError('');
    return {
      ...credentials,
      serverUrl: url,
      deviceName,
      customHeaders: hasCustomHeaders(parsedHeaders.headers) ? parsedHeaders.headers : undefined,
      allowSelfSignedCert,
      enabled: true,
    };
  };

  const closeCredentials = () => {
    setEditingCredentials(false);
    setPassword('');
    setApiKey('');
  };

  const handleConnect = async ({ testOnly }: { testOnly: boolean }) => {
    const entered = getEnteredConfig();
    if (!entered) return;
    setBusy(testOnly ? 'testing' : 'connecting');
    const result = await new BookOrbitClient({ ...settings.bookorbit, ...entered }).connect();
    setBusy(null);

    if (!result.success) {
      eventDispatcher.dispatch('toast', {
        message: `${_('Failed to connect')}: ${_(result.message || 'Connection error')}`,
        type: 'error',
      });
    } else {
      if (!testOnly) {
        // A library sync may have saved its own fields while the server answered.
        const latest = useSettingsStore.getState().settings;
        // Disconnected meanwhile: nothing is left to edit.
        if (isConfigured && !latest.bookorbit.userkey && !latest.bookorbit.apiKey) return;
        const newSettings = { ...latest, bookorbit: { ...latest.bookorbit, ...entered } };
        setSettings(newSettings);
        closeCredentials();
        await saveSettings(envConfig, newSettings);
      }
      if (result.message) {
        eventDispatcher.dispatch('toast', { message: _(result.message), type: 'info' });
      } else if (testOnly) {
        eventDispatcher.dispatch('toast', { message: _('Connected'), type: 'success' });
      }
    }
  };

  const handleEditCredentials = () => {
    setUsername(settings.bookorbit.username);
    setPassword('');
    setApiKey(settings.bookorbit.apiKey || '');
    setEditingCredentials(true);
  };

  const handleDisconnect = async () => {
    debouncedSaveCustomHeaders.cancel();
    const bookorbit = {
      ...settings.bookorbit,
      userkey: '',
      password: '',
      apiKey: '',
      // They were for this server: the next one connected here must not get them.
      customHeaders: undefined,
      allowSelfSignedCert: undefined,
      enabled: false,
      syncLibrary: false,
      libraryIds: undefined,
      lastLibrarySyncAt: undefined,
    };
    const newSettings = { ...settings, bookorbit };
    setSettings(newSettings);
    setLibraries(null);
    setUsername('');
    setCustomHeadersInput('');
    setAllowSelfSignedCert(true);
    setHeaderError('');
    // A playing audiobook has a sign-in of its own, and would go on sending
    // its position to the server. A book it narrates would play to the end of
    // the track. Both stop before the first wait: the form is there to connect
    // again, and what plays then is not this server's.
    const active = ttsSessionManager.getActiveSession();
    const playing =
      active && useLibraryStore.getState().library.find((book) => book.hash === active.bookHash);
    const stopped =
      isBookOrbitAudioFilePath(playing?.filePath) || active?.controller.streamsBookOrbit
        ? ttsSessionManager.stopActive('deleted')
        : undefined;
    const revoked = revokeBookOrbitStream();
    await saveSettings(envConfig, newSettings);
    if (appService) await removeBookOrbitLibraryBooks(appService);
    await Promise.all([stopped, revoked]);
    eventDispatcher.dispatch('toast', { message: _('Disconnected'), type: 'info' });
  };

  const handleToggleSyncLibrary = async () => {
    const nextEnabled = !settings.bookorbit.syncLibrary;
    const bookorbit = { ...settings.bookorbit, syncLibrary: nextEnabled };
    const newSettings = { ...settings, bookorbit };
    setSettings(newSettings);
    await saveSettings(envConfig, newSettings);
    if (nextEnabled) {
      void eventDispatcher.dispatch('sync-bookorbit-library', {});
    } else if (appService) {
      await removeBookOrbitLibraryBooks(appService);
    }
  };

  const handleToggleAudiobooks = async () => {
    const syncAudiobooks = settings.bookorbit.syncAudiobooks === false;
    const newSettings = { ...settings, bookorbit: { ...settings.bookorbit, syncAudiobooks } };
    setSettings(newSettings);
    await saveSettings(envConfig, newSettings);
    void eventDispatcher.dispatch('sync-bookorbit-library', {});
  };

  const handleToggleLibraryId = async (libraryId: number) => {
    if (!libraries) return;
    const current = settings.bookorbit.libraryIds ?? libraries.map((lib) => lib.id);
    const next = current.includes(libraryId)
      ? current.filter((id) => id !== libraryId)
      : [...current, libraryId];
    const newSettings = { ...settings, bookorbit: { ...settings.bookorbit, libraryIds: next } };
    setSettings(newSettings);
    await saveSettings(envConfig, newSettings);
  };

  const handleToggleEnabled = async () => {
    const bookorbit = { ...settings.bookorbit, enabled: !settings.bookorbit.enabled };
    const newSettings = { ...settings, bookorbit };
    setSettings(newSettings);
    await saveSettings(envConfig, newSettings);
  };

  const handleToggleField = (field: BookOrbitToggleField) => async () => {
    const bookorbit = { ...settings.bookorbit, [field]: !settings.bookorbit[field] };
    const newSettings = { ...settings, bookorbit };
    setSettings(newSettings);
    await saveSettings(envConfig, newSettings);
  };

  const handleToggleSelfSignedCert = async () => {
    const bookorbit = {
      ...settings.bookorbit,
      allowSelfSignedCert: !allowsSelfSignedCert(settings.bookorbit),
    };
    const newSettings = { ...settings, bookorbit };
    setSettings(newSettings);
    await saveSettings(envConfig, newSettings);
  };

  const handleToggleAutoSync = async () => {
    const bookorbit = { ...settings.bookorbit, autoSync: settings.bookorbit.autoSync === false };
    const newSettings = { ...settings, bookorbit };
    setSettings(newSettings);
    await saveSettings(envConfig, newSettings);
  };

  const handleStrategyChange = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const bookorbit = { ...settings.bookorbit, strategy: e.target.value as KOSyncStrategy };
    const newSettings = { ...settings, bookorbit };
    setSettings(newSettings);
    await saveSettings(envConfig, newSettings);
  };

  const description: string = hasLogin
    ? _('Sync as {{userDisplayName}}', { userDisplayName: settings.bookorbit.username })
    : isConfigured
      ? _('Connected')
      : _('Connect to your BookOrbit server.');

  const credentialFields = (
    <>
      <div className='space-y-1.5'>
        <SectionTitle as='label' htmlFor='bookorbit-username' className='block'>
          {_('Username')}
        </SectionTitle>
        <input
          id='bookorbit-username'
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
        <SectionTitle as='label' htmlFor='bookorbit-password' className='block'>
          {_('Password')}
        </SectionTitle>
        <input
          id='bookorbit-password'
          type='password'
          placeholder={keptLogin?.userkey ? '••••••••' : _('Your Password')}
          className='input eink-bordered settings-content h-11 w-full focus:outline-hidden'
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete='current-password'
        />
      </div>

      <div className='space-y-1.5'>
        <SectionTitle as='label' htmlFor='bookorbit-api-key' className='block'>
          {_('API Key (optional)')}
        </SectionTitle>
        <input
          id='bookorbit-api-key'
          type='password'
          placeholder='bok_…'
          className='input eink-bordered settings-content h-11 w-full focus:outline-hidden'
          spellCheck='false'
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          autoComplete='off'
        />
      </div>
    </>
  );

  const tips = (
    <Tips>
      <li>
        {_(
          'With an API key alone, you can sync libraries and stream audiobooks. Progress, highlights and statistics also need a username and password.',
        )}
      </li>
      <li>
        {_(
          'Create KOReader credentials in BookOrbit under Settings > Integrations > KOReader, then enter them here with your server address.',
        )}
      </li>
      <li>
        {_(
          'On BookOrbit 3.8.0 or later, an API key from Settings > Account > API keys streams audiobooks without your account password. Choose Read and write so your listening position syncs.',
        )}
      </li>
    </Tips>
  );

  const formActions = (submitLabel: string) => (
    <div className='flex justify-end gap-2 pt-1'>
      <button
        type='button'
        disabled={!!busy || !canConnect}
        onClick={() => void handleConnect({ testOnly: true })}
        className={clsx(
          'eink-bordered btn btn-ghost',
          'h-10 min-h-10 rounded-lg px-4 text-sm font-medium',
        )}
      >
        {busy === 'testing' ? (
          <span className='loading loading-spinner loading-sm' />
        ) : (
          _('Test Connection')
        )}
      </button>
      <button
        type='submit'
        disabled={!!busy || !canConnect}
        className={clsx(
          'btn btn-contrast',
          'h-10 min-h-10 rounded-lg border-0 px-5 text-sm font-medium',
          'focus-visible:ring-primary/40 focus-visible:outline-hidden focus-visible:ring-2',
          busy === 'connecting' && 'opacity-60',
        )}
      >
        {busy === 'connecting' ? (
          <span className='loading loading-spinner loading-sm' />
        ) : (
          submitLabel
        )}
      </button>
    </div>
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void handleConnect({ testOnly: false });
  };

  if (editingCredentials) {
    return (
      <div className='w-full'>
        <SubPageHeader
          key='credentials'
          parentLabel={_('BookOrbit')}
          currentLabel={_('Credentials')}
          description={settings.bookorbit.serverUrl}
          onBack={closeCredentials}
        />
        <form className='space-y-4' onSubmit={handleSubmit}>
          {credentialFields}
          {tips}
          {formActions(_('Save'))}
        </form>
      </div>
    );
  }

  return (
    <div className='w-full'>
      <SubPageHeader
        key='connection'
        parentLabel={_('Integrations')}
        currentLabel={_('BookOrbit')}
        description={description}
        onBack={onBack}
      />

      {isConfigured ? (
        <div className='space-y-5'>
          <BoxedList
            description={
              hasLogin
                ? undefined
                : _(
                    'Progress, highlights and statistics also need a username and password. Add them under Credentials.',
                  )
            }
          >
            <SettingsSwitchRow
              label={_('Sync Server Connected')}
              checked={settings.bookorbit.enabled}
              onChange={handleToggleEnabled}
            />
            <NavigationRow title={_('Credentials')} onClick={handleEditCredentials} />
            {/* Off = manual sync (#6029): progress is only pushed from the
                book menu's "Push Progress" or the reader's Sync row, so the
                server's reading log isn't filled with debounce-sized
                updates. Pulls stay automatic. */}
            {hasLogin && (
              <SettingsSwitchRow
                label={_('Auto Sync')}
                checked={settings.bookorbit.autoSync !== false}
                onChange={handleToggleAutoSync}
              />
            )}
            <SettingsRow label={_('Sync Strategy')}>
              <SettingsSelect
                value={settings.bookorbit.strategy}
                onChange={handleStrategyChange}
                ariaLabel={_('Sync Strategy')}
                options={[
                  { value: 'prompt', label: _('Ask on conflict') },
                  { value: 'silent', label: _('Always use latest') },
                  { value: 'send', label: _('Send only') },
                  { value: 'receive', label: _('Receive only') },
                ]}
              />
            </SettingsRow>
            {hasLogin && (
              <>
                <SettingsSwitchRow
                  label={_('Sync Reading Progress')}
                  checked={settings.bookorbit.syncProgress}
                  onChange={handleToggleField('syncProgress')}
                />
                <SettingsSwitchRow
                  label={_('Sync Highlights and Bookmarks')}
                  checked={settings.bookorbit.syncNotes}
                  onChange={handleToggleField('syncNotes')}
                />
                <SettingsSwitchRow
                  label={_('Sync Reading Statistics')}
                  checked={settings.bookorbit.syncStats}
                  onChange={handleToggleField('syncStats')}
                />
              </>
            )}
            <SettingsSwitchRow
              label={_('Sync Reading Status')}
              checked={settings.bookorbit.syncBookStates}
              onChange={handleToggleField('syncBookStates')}
            />
            {hasRestAuth && (
              <SettingsSwitchRow
                label={_('Libraries to Sync')}
                checked={!!settings.bookorbit.syncLibrary}
                onChange={handleToggleSyncLibrary}
              />
            )}
            {hasRestAuth && settings.bookorbit.syncLibrary && (
              <SettingsSwitchRow
                label={_('Sync Audiobooks Without an Ebook')}
                checked={settings.bookorbit.syncAudiobooks !== false}
                onChange={handleToggleAudiobooks}
              />
            )}
            {hasLogin && (
              <SettingsRow label={_('Device Name')} className='-me-2'>
                <input
                  type='text'
                  placeholder={osName ? `Readest (${osName})` : 'Readest'}
                  className='input settings-content h-9 max-w-[60%] rounded-md border-0! bg-transparent! pe-3! ps-2! text-end hover:bg-transparent! focus:border-0! focus:bg-transparent! focus:shadow-none! focus:outline-hidden! focus:ring-0!'
                  value={deviceName}
                  onChange={handleDeviceNameChange}
                />
              </SettingsRow>
            )}
          </BoxedList>

          {hasRestAuth && settings.bookorbit.syncLibrary && (
            <div className='space-y-2'>
              <div className='flex items-center justify-between'>
                <SectionTitle>{_('Libraries to Sync')}</SectionTitle>
                <button
                  type='button'
                  onClick={() => void eventDispatcher.dispatch('sync-bookorbit-library', {})}
                  className='btn btn-ghost btn-sm h-8 min-h-8 gap-1.5'
                >
                  <MdCloudSync className='h-4 w-4' />
                  {_('Sync Now')}
                </button>
              </div>
              <p className='text-base-content/65 px-4 text-[0.85em]'>
                {settings.bookorbit.lastLibrarySyncAt
                  ? _('Last synced {{time}}', {
                      time: new Date(settings.bookorbit.lastLibrarySyncAt).toLocaleString(),
                    })
                  : _('Never synced')}
              </p>
              {libError ? (
                <p className='text-error px-4 text-[0.85em]'>{libError}</p>
              ) : libraries === null ? (
                <div className='flex justify-center py-4'>
                  <span className='loading loading-spinner loading-sm' />
                </div>
              ) : libraries.length === 0 ? (
                <p className='text-base-content/65 px-4 text-[0.85em]'>
                  {_('No book libraries found on this server.')}
                </p>
              ) : (
                <BoxedList>
                  {libraries.map((library) => {
                    const selected =
                      settings.bookorbit.libraryIds ?? libraries.map((lib) => lib.id);
                    return (
                      <SettingsSwitchRow
                        key={library.id}
                        label={library.name}
                        checked={selected.includes(library.id)}
                        onChange={() => void handleToggleLibraryId(library.id)}
                      />
                    );
                  })}
                </BoxedList>
              )}
            </div>
          )}

          <SelfSignedCertSwitch
            checked={allowsSelfSignedCert(settings.bookorbit)}
            onChange={handleToggleSelfSignedCert}
          />

          <div className='space-y-1.5'>
            <SectionTitle as='label' htmlFor='bookorbit-custom-headers' className='block'>
              {_('Custom Headers (optional)')}
            </SectionTitle>
            <textarea
              id='bookorbit-custom-headers'
              value={customHeadersInput}
              onChange={handleCustomHeadersChange}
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
        <div className='space-y-5'>
          <form className='space-y-4' onSubmit={handleSubmit}>
            <div className='space-y-1.5'>
              <SectionTitle as='label' htmlFor='bookorbit-server-url' className='block'>
                {_('Server URL')}
              </SectionTitle>
              <input
                id='bookorbit-server-url'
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

            {credentialFields}

            <div className='space-y-1.5'>
              <SectionTitle as='label' htmlFor='bookorbit-custom-headers' className='block'>
                {_('Custom Headers (optional)')}
              </SectionTitle>
              <textarea
                id='bookorbit-custom-headers'
                value={customHeadersInput}
                onChange={(e) => {
                  setCustomHeadersInput(e.target.value);
                  setHeaderError('');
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

            {tips}
            {formActions(_('Connect'))}
          </form>
        </div>
      )}
    </div>
  );
};

export default BookOrbitForm;
