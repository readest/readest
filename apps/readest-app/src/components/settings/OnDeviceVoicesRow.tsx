import React, { useEffect } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useOnDeviceVoicesStore } from '@/store/onDeviceVoicesStore';
import { formatBytes } from '@/utils/book';
import { eventDispatcher } from '@/utils/event';
import { SettingsRow } from './primitives';

// Downloads and deletes the voices that run on this computer. Not shown where
// there is no engine for it.
const OnDeviceVoicesRow: React.FC = () => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const { status, progress, refresh, download, cancelDownload, remove } = useOnDeviceVoicesStore();
  const isDesktop = !!appService?.isDesktopApp;

  useEffect(() => {
    if (isDesktop) void refresh();
  }, [isDesktop, refresh]);

  if (!isDesktop || !status?.supported) return null;

  const handleDownload = async () => {
    try {
      await download();
    } catch (error) {
      console.warn('Failed to download the on-device voices', error);
      eventDispatcher.dispatch('toast', { type: 'error', message: _('Download failed') });
    }
  };

  const handleDelete = async () => {
    try {
      await remove();
    } catch (error) {
      console.warn('Failed to delete the on-device voices', error);
      eventDispatcher.dispatch('toast', { type: 'error', message: _('Failed to delete files') });
    }
  };

  const secondary = 'btn btn-ghost btn-sm eink-bordered shrink-0';
  return (
    <SettingsRow
      label={_('On-Device Voices')}
      description={`${status.installed ? `${_('Downloaded')} · ` : ''}${formatBytes(status.size)}`}
      data-setting-id='settings.tts.onDeviceVoices'
    >
      {progress !== null ? (
        <div className='flex shrink-0 items-center gap-2'>
          <div
            className='radial-progress flex items-center justify-center'
            style={
              {
                '--value': progress,
                '--size': '2.25rem',
                fontSize: '0.6rem',
                lineHeight: '0.8rem',
              } as React.CSSProperties
            }
            aria-valuenow={progress}
            role='progressbar'
          >
            {progress}%
          </div>
          <button type='button' onClick={cancelDownload} className={secondary}>
            {_('Cancel')}
          </button>
        </div>
      ) : status.installed ? (
        <button type='button' onClick={handleDelete} className={secondary}>
          {_('Delete')}
        </button>
      ) : (
        <button type='button' onClick={handleDownload} className='btn btn-contrast btn-sm shrink-0'>
          {_('Download')}
        </button>
      )}
    </SettingsRow>
  );
};

export default OnDeviceVoicesRow;
