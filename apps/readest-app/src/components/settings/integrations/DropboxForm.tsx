import clsx from 'clsx';
import React, { useState } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { isWebAppPlatform } from '@/services/environment';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';
import {
  runDropboxConnect,
  runDropboxDisconnect,
} from '@/services/sync/providers/dropbox/dropboxConnect';
import { hasValidWebDropboxToken } from '@/services/sync/providers/dropbox/webAuthCodeFlow';
import { Tips } from '../primitives';
import FileSyncForm from './FileSyncForm';
import { persistCloudProviderEnabled } from './cloudSync';

const disconnectButtonClass = clsx(
  'eink-bordered',
  'h-10 rounded-lg px-4 text-sm font-medium',
  'text-error hover:bg-error/10',
  'transition-colors duration-150',
  'focus-visible:ring-error/40 focus-visible:outline-hidden focus-visible:ring-2',
);

const primaryButtonClass = clsx(
  'btn btn-contrast',
  'h-10 min-h-10 rounded-lg border-0 px-5 text-sm font-medium',
  'focus-visible:ring-base-content/40 focus-visible:outline-hidden focus-visible:ring-2',
);

/**
 * Dropbox panel in the Integrations Dropbox sub-page, with the same three
 * states as OneDrive's: active (sync controls + Disconnect), signed in but
 * switched off ("Use Dropbox" without a new sign-in), and not connected.
 */
const DropboxForm: React.FC = () => {
  const _ = useTranslation();
  const { settings, setSettings, saveSettings } = useSettingsStore();
  const { envConfig } = useEnv();

  const stored = settings.dropbox;
  const isActive = !!stored?.enabled;
  const isConfigured = !!stored?.accountLabel;
  const [isConnecting, setIsConnecting] = useState(false);

  // Web keeps the token in sessionStorage, so a new tab has none: offer
  // Reconnect instead of Disconnect, and hold off Sync now.
  const sessionExpired = isActive && isWebAppPlatform() && !hasValidWebDropboxToken();

  const persistDropbox = async (patch: Partial<typeof stored>) => {
    const latest = useSettingsStore.getState().settings;
    const next = { ...latest, dropbox: { ...latest.dropbox, ...patch } };
    setSettings(next);
    await saveSettings(envConfig, next);
  };

  const activate = (accountLabel?: string) =>
    persistCloudProviderEnabled(envConfig, 'dropbox', true, (s) =>
      accountLabel === undefined ? s : { ...s, dropbox: { ...s.dropbox, accountLabel } },
    );

  const handleConnect = async () => {
    if (isConnecting) return;
    setIsConnecting(true);
    try {
      const { accountLabel } = await runDropboxConnect();
      await activate(accountLabel ?? undefined);
      eventDispatcher.dispatch('toast', { type: 'info', message: _('Connected') });
    } catch (e) {
      console.warn('[dropbox] connect failed', e);
      eventDispatcher.dispatch('toast', { type: 'error', message: _('Failed to connect') });
    } finally {
      setIsConnecting(false);
    }
  };

  const handleActivate = async () => {
    await activate();
    eventDispatcher.dispatch('toast', { type: 'info', message: _('Connected') });
  };

  const handleDisconnect = async () => {
    try {
      await runDropboxDisconnect();
    } catch (e) {
      console.warn('[dropbox] disconnect failed', e);
      eventDispatcher.dispatch('toast', { type: 'error', message: _('Failed to disconnect') });
      return;
    }
    await persistCloudProviderEnabled(envConfig, 'dropbox', false, (s) => ({
      ...s,
      dropbox: { ...s.dropbox, accountLabel: undefined },
    }));
    eventDispatcher.dispatch('toast', { type: 'info', message: _('Disconnected') });
  };

  const connectButton = (label: string) => (
    <button
      type='button'
      onClick={handleConnect}
      disabled={isConnecting}
      className={clsx(primaryButtonClass, isConnecting && 'opacity-60')}
    >
      {isConnecting ? (
        <>
          <span className='loading loading-spinner loading-sm' />
          {_('Waiting for sign-in…')}
        </>
      ) : (
        label
      )}
    </button>
  );

  const disconnectButton = (
    <button type='button' onClick={handleDisconnect} className={disconnectButtonClass}>
      {_('Disconnect')}
    </button>
  );

  if (isActive) {
    return (
      <div className='space-y-5'>
        <FileSyncForm
          kind='dropbox'
          stored={stored}
          persist={persistDropbox}
          syncNowDisabled={sessionExpired}
        />
        <div className='flex justify-end'>
          {sessionExpired ? connectButton(_('Reconnect')) : disconnectButton}
        </div>
      </div>
    );
  }

  if (isConfigured) {
    return (
      <div className='space-y-5'>
        <div className='flex justify-end gap-2'>
          {disconnectButton}
          <button type='button' onClick={handleActivate} className={primaryButtonClass}>
            {_('Use Dropbox')}
          </button>
        </div>
        <Tips>
          <li>
            {_('Connected as {{account}}. Turn {{provider}} on to start syncing.', {
              account: stored.accountLabel,
              provider: 'Dropbox',
            })}
          </li>
        </Tips>
      </div>
    );
  }

  return (
    <div className='space-y-5'>
      <div className='flex justify-end pt-1'>{connectButton(_('Connect'))}</div>
      <Tips>
        <li>{_('Sign-in opens in your browser.')}</li>
        <li>{_('Readest only accesses the files it creates in your Dropbox.')}</li>
      </Tips>
    </div>
  );
};

export default DropboxForm;
