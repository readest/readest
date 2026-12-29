import React, { useEffect } from 'react';
import { RiDeleteBin7Line } from 'react-icons/ri';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { canHaveNeuTTS } from '@/services/tts/providers/neutts';
import { useOnDeviceVoicesStore } from '@/store/onDeviceVoicesStore';
import { formatBytes } from '@/utils/book';
import { eventDispatcher } from '@/utils/event';
import { SettingsRow } from './primitives';

// Downloads and deletes the voices that run on this device. Not shown where
// there is no engine for it.
const OnDeviceVoicesRow: React.FC = () => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const { status, progress, refresh, download, cancelDownload, remove } = useOnDeviceVoicesStore();
  const canHaveVoices = canHaveNeuTTS(appService);

  useEffect(() => {
    if (canHaveVoices) void refresh();
  }, [canHaveVoices, refresh]);

  if (!canHaveVoices || !status?.supported) return null;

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
          {/* Its text ends where the rows' values do; in e-ink, its border does. */}
          <button
            type='button'
            onClick={cancelDownload}
            className='btn btn-ghost btn-sm touch-target eink-bordered eink:me-0 -me-[calc(0.75rem+1px)]'
          >
            {_('Cancel')}
          </button>
        </div>
      ) : status.installed ? (
        // Pulled out by the space around the icon, to end where the values do.
        <button
          type='button'
          onClick={handleDelete}
          title={_('Delete')}
          aria-label={_('Delete')}
          className='btn btn-ghost btn-sm touch-target -me-[9px] h-8 w-8 shrink-0 p-0'
        >
          <RiDeleteBin7Line className='h-4 w-4' />
        </button>
      ) : (
        <button
          type='button'
          onClick={handleDownload}
          className='btn btn-contrast btn-sm touch-target shrink-0'
        >
          {_('Download')}
        </button>
      )}
    </SettingsRow>
  );
};

export default OnDeviceVoicesRow;
