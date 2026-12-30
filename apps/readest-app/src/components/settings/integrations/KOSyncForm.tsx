import clsx from 'clsx';
import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { md5 } from 'js-md5';
import { type as osType } from '@tauri-apps/plugin-os';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';
import { KOSyncClient } from '@/services/sync/KOSyncClient';
import { KOSyncChecksumMethod, KOSyncFilenameFormat, KOSyncStrategy } from '@/types/settings';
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
  SectionTitle,
  SettingsRow,
  SettingsSelect,
  SettingsSwitchRow,
  Tips,
} from '../primitives';
import { allowsSelfSignedCert } from '@/utils/tls';
import SelfSignedCertSwitch from './SelfSignedCertSwitch';

interface KOSyncFormProps {
  onBack: () => void;
}

const KOSyncForm: React.FC<KOSyncFormProps> = ({ onBack }) => {
  const _ = useTranslation();
  const { settings, setSettings, saveSettings } = useSettingsStore();
  const { envConfig, appService } = useEnv();

  const [url, setUrl] = useState(settings.kosync.serverUrl || '');
  const [username, setUsername] = useState(settings.kosync.username || '');
  const [password, setPassword] = useState('');
  const [isConnecting, setIsConnecting] = useState(false);
  const [deviceName, setDeviceName] = useState('');
  const [osName, setOsName] = useState('');
  const [customHeadersInput, setCustomHeadersInput] = useState(
    formatCustomHeadersInput(settings.kosync.customHeaders),
  );
  const [headerError, setHeaderError] = useState('');
  // A connection accepts self-signed certificates unless the user turns it off.
  const [allowSelfSignedCert, setAllowSelfSignedCert] = useState(
    allowsSelfSignedCert(settings.kosync),
  );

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
    setDeviceName(settings.kosync.deviceName || defaultName);
  }, [settings.kosync.deviceName, osName]);

  const isConfigured = useMemo(() => !!settings.kosync.userkey, [settings.kosync.userkey]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const debouncedSaveDeviceName = useCallback(
    debounce((newDeviceName: string) => {
      // As they are now: Disconnect or a switch may have changed them since the edit.
      const { settings } = useSettingsStore.getState();
      const newSettings = {
        ...settings,
        kosync: { ...settings.kosync, deviceName: newDeviceName },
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
      const kosync = {
        ...settings.kosync,
        customHeaders: hasCustomHeaders(parsed.headers) ? parsed.headers : undefined,
      };
      const newSettings = { ...settings, kosync };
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

  const handleConnect = async () => {
    const parsedHeaders = parseCustomHeadersInput(customHeadersInput);
    if (parsedHeaders.error) {
      setHeaderError(parsedHeaders.error);
      return;
    }
    setHeaderError('');
    setIsConnecting(true);
    const config = {
      ...settings.kosync,
      serverUrl: url,
      username,
      userkey: md5(password),
      password,
      deviceName,
      customHeaders: hasCustomHeaders(parsedHeaders.headers) ? parsedHeaders.headers : undefined,
      allowSelfSignedCert,
      enabled: true,
    };
    const client = new KOSyncClient(config);
    const result = await client.connect(username, password);

    if (result.success) {
      const newSettings = { ...settings, kosync: config };
      setSettings(newSettings);
      await saveSettings(envConfig, newSettings);
    } else {
      eventDispatcher.dispatch('toast', {
        message: `${_('Failed to connect')}: ${_(result.message || 'Connection error')}`,
        type: 'error',
      });
    }
    setIsConnecting(false);
    setPassword('');
  };

  const handleDisconnect = async () => {
    debouncedSaveCustomHeaders.cancel();
    const kosync = {
      ...settings.kosync,
      userkey: '',
      // They were for this server: the next one connected here must not get them.
      customHeaders: undefined,
      allowSelfSignedCert: undefined,
      enabled: false,
    };
    const newSettings = { ...settings, kosync };
    setSettings(newSettings);
    setUsername('');
    setCustomHeadersInput('');
    setAllowSelfSignedCert(true);
    setHeaderError('');
    await saveSettings(envConfig, newSettings);
    eventDispatcher.dispatch('toast', { message: _('Disconnected'), type: 'info' });
  };

  const handleToggleEnabled = async () => {
    const kosync = { ...settings.kosync, enabled: !settings.kosync.enabled };
    const newSettings = { ...settings, kosync };
    setSettings(newSettings);
    await saveSettings(envConfig, newSettings);
  };

  const handleStrategyChange = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const kosync = { ...settings.kosync, strategy: e.target.value as KOSyncStrategy };
    const newSettings = { ...settings, kosync };
    setSettings(newSettings);
    await saveSettings(envConfig, newSettings);
  };

  const handleChecksumMethodChange = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const kosync = {
      ...settings.kosync,
      checksumMethod: e.target.value as KOSyncChecksumMethod,
    };
    const newSettings = { ...settings, kosync };
    setSettings(newSettings);
    await saveSettings(envConfig, newSettings);
  };

  const handleFilenameFormatChange = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const kosync = {
      ...settings.kosync,
      filenameFormat: e.target.value as KOSyncFilenameFormat,
    };
    const newSettings = { ...settings, kosync };
    setSettings(newSettings);
    await saveSettings(envConfig, newSettings);
  };

  const handleToggleSelfSignedCert = async () => {
    const kosync = {
      ...settings.kosync,
      allowSelfSignedCert: !allowsSelfSignedCert(settings.kosync),
    };
    const newSettings = { ...settings, kosync };
    setSettings(newSettings);
    await saveSettings(envConfig, newSettings);
  };

  const handleToggleSendMetadata = async () => {
    const kosync = { ...settings.kosync, sendMetadata: !settings.kosync.sendMetadata };
    const newSettings = { ...settings, kosync };
    setSettings(newSettings);
    await saveSettings(envConfig, newSettings);
  };

  const description: string = isConfigured
    ? _('Sync as {{userDisplayName}}', { userDisplayName: settings.kosync.username })
    : _('Connect to your KOReader Sync server.');

  return (
    <div className='w-full'>
      <SubPageHeader
        parentLabel={_('Integrations')}
        currentLabel={_('KOReader Sync')}
        description={description}
        onBack={onBack}
      />

      {isConfigured ? (
        <div className='space-y-5'>
          <BoxedList>
            <SettingsSwitchRow
              label={_('Sync Server Connected')}
              checked={settings.kosync.enabled}
              onChange={handleToggleEnabled}
            />
            <SettingsRow label={_('Sync Strategy')}>
              <SettingsSelect
                value={settings.kosync.strategy}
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
            <SettingsRow label={_('Checksum Method')}>
              <SettingsSelect
                value={settings.kosync.checksumMethod}
                onChange={handleChecksumMethodChange}
                ariaLabel={_('Checksum Method')}
                options={[
                  { value: 'binary', label: _('File Content') },
                  { value: 'filename', label: _('File Name') },
                ]}
              />
            </SettingsRow>
            {settings.kosync.checksumMethod === 'filename' && (
              <SettingsRow label={_('File Name Format')}>
                <SettingsSelect
                  value={settings.kosync.filenameFormat ?? 'original'}
                  onChange={handleFilenameFormatChange}
                  ariaLabel={_('File Name Format')}
                  options={[
                    { value: 'original', label: _('Original') },
                    { value: 'author-title', label: _('Author - Title') },
                    { value: 'title-author', label: _('Title - Author') },
                  ]}
                />
              </SettingsRow>
            )}
            {/* Mirrors KOReader's "Send document metadata" setting: include
                filename/title/authors in progress uploads so custom sync
                servers can tell which book a document hash is. Off by
                default, like KOReader. */}
            <SettingsSwitchRow
              label={_('Send Document Metadata')}
              checked={settings.kosync.sendMetadata ?? false}
              onChange={handleToggleSendMetadata}
            />
            <SettingsRow label={_('Device Name')} className='-me-2'>
              <input
                type='text'
                placeholder={osName ? `Readest (${osName})` : 'Readest'}
                className='input settings-content h-9 max-w-[60%] rounded-md border-0! bg-transparent! pe-3! ps-2! text-end hover:bg-transparent! focus:border-0! focus:bg-transparent! focus:shadow-none! focus:outline-hidden! focus:ring-0!'
                value={deviceName}
                onChange={handleDeviceNameChange}
              />
            </SettingsRow>
          </BoxedList>

          {settings.kosync.checksumMethod === 'filename' && (
            <Tips>
              <li>
                {(settings.kosync.filenameFormat ?? 'original') === 'original'
                  ? _('File Name uses the original filename, including its extension.')
                  : _(
                      'File Name Format builds the name from the title and authors, like KOReader names OPDS downloads.',
                    )}
              </li>
              <li>{_("Set a single book's file name in the reader's Sync Info.")}</li>
            </Tips>
          )}

          <SelfSignedCertSwitch
            checked={allowsSelfSignedCert(settings.kosync)}
            onChange={handleToggleSelfSignedCert}
          />

          <div className='space-y-1.5'>
            <SectionTitle as='label' htmlFor='kosync-custom-headers' className='block'>
              {_('Custom Headers (optional)')}
            </SectionTitle>
            <textarea
              id='kosync-custom-headers'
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
          <form
            className='space-y-4'
            onSubmit={(e) => {
              e.preventDefault();
              handleConnect();
            }}
          >
            <div className='space-y-1.5'>
              <SectionTitle as='label' htmlFor='kosync-server-url' className='block'>
                {_('Server URL')}
              </SectionTitle>
              <input
                id='kosync-server-url'
                type='text'
                placeholder='https://koreader.sync.server'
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
              <SectionTitle as='label' htmlFor='kosync-username' className='block'>
                {_('Username')}
              </SectionTitle>
              <input
                id='kosync-username'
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
              <SectionTitle as='label' htmlFor='kosync-password' className='block'>
                {_('Password')}
              </SectionTitle>
              <input
                id='kosync-password'
                type='password'
                placeholder={_('Your Password')}
                className='input eink-bordered settings-content h-11 w-full focus:outline-hidden'
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete='current-password'
              />
            </div>

            <div className='space-y-1.5'>
              <SectionTitle as='label' htmlFor='kosync-custom-headers' className='block'>
                {_('Custom Headers (optional)')}
              </SectionTitle>
              <textarea
                id='kosync-custom-headers'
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

            <div className='flex justify-end pt-1'>
              <button
                type='submit'
                disabled={isConnecting || !url || !username || !password}
                className={clsx(
                  'btn btn-primary',
                  'h-10 min-h-10 rounded-lg border-0 px-5 text-sm font-medium',
                  'focus-visible:ring-primary/40 focus-visible:outline-hidden focus-visible:ring-2',
                  isConnecting && 'opacity-60',
                )}
              >
                {isConnecting ? (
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

export default KOSyncForm;
