import clsx from 'clsx';
import React, { useState } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';
import { isWebAppPlatform } from '@/services/environment';
import { DEFAULT_ANILIST_SETTINGS } from '@/services/constants';
import { connectAniList, saveAniListSettings } from '@/services/anilist';
import { assertAniListAvailable } from '@/services/anilist/AniListClient';
import { beginAniListWebSignIn, signInToAniList } from '@/services/anilist/anilistOAuth';
import SubPageHeader from '../SubPageHeader';
import { BoxedList, SettingsSwitchRow, Tips } from '../primitives';

interface AniListFormProps {
  onBack: () => void;
}

const AniListForm: React.FC<AniListFormProps> = ({ onBack }) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const { settings } = useSettingsStore();
  const [busy, setBusy] = useState(false);

  const anilist = settings.anilist ?? DEFAULT_ANILIST_SETTINGS;

  const handleSignIn = async () => {
    setBusy(true);
    try {
      await assertAniListAvailable();
      if (isWebAppPlatform()) {
        // The page leaves for AniList; /anilist-callback finishes the sign-in.
        const returnPath = window.location.pathname + window.location.search;
        window.location.assign(beginAniListWebSignIn(returnPath));
        return;
      }
      await connectAniList(envConfig, await signInToAniList());
    } catch (error) {
      eventDispatcher.dispatch('toast', {
        message: _('Unable to sign in to AniList: {{error}}', {
          error: _(error instanceof Error ? error.message : String(error)),
        }),
        type: 'error',
      });
    }
    setBusy(false);
  };

  const handleDisconnect = async () => {
    await saveAniListSettings(envConfig, DEFAULT_ANILIST_SETTINGS);
    eventDispatcher.dispatch('toast', { message: _('Disconnected from AniList'), type: 'info' });
  };

  const description: string = anilist.accessToken
    ? _('Connected to {{server}} as {{user}}. Last synced {{time}}.', {
        server: 'AniList',
        user: anilist.username,
        time: anilist.lastSyncedAt ? new Date(anilist.lastSyncedAt).toLocaleString() : _('Never'),
      })
    : _('Connect your AniList account to update your manga list as you finish chapters.');

  return (
    <div className='w-full'>
      <SubPageHeader
        parentLabel={_('Integrations')}
        currentLabel={_('AniList')}
        description={description}
        onBack={onBack}
      />

      {anilist.accessToken ? (
        <div className='space-y-5'>
          <BoxedList>
            <SettingsSwitchRow
              label={_('Sync Enabled')}
              checked={anilist.enabled}
              onChange={() => saveAniListSettings(envConfig, { enabled: !anilist.enabled })}
            />
          </BoxedList>

          <div className='flex justify-end'>
            <button
              type='button'
              onClick={handleDisconnect}
              className={clsx(
                'touch-target eink-bordered',
                'h-10 rounded-lg px-4 text-sm font-medium',
                'text-error hover:bg-error/10',
                'transition-colors duration-150',
                'focus-visible:ring-error/40 focus-visible:outline-hidden focus-visible:ring-2',
              )}
            >
              {_('Disconnect')}
            </button>
          </div>

          <Tips>
            <li>
              {_(
                'To track a series, open one of its chapters and choose AniList Sync, then Link Series, in the book menu.',
              )}
            </li>
          </Tips>
        </div>
      ) : (
        <div className='flex justify-center'>
          <button
            type='button'
            disabled={busy}
            onClick={handleSignIn}
            className={clsx(
              'touch-target btn btn-primary',
              'h-10 min-h-10 rounded-lg border-0 px-5 text-sm font-medium',
              'focus-visible:ring-primary/40 focus-visible:outline-hidden focus-visible:ring-2',
              busy && 'opacity-60',
            )}
          >
            {busy ? <span className='loading loading-spinner loading-sm' /> : _('Sign In')}
          </button>
        </div>
      )}
    </div>
  );
};

export default AniListForm;
