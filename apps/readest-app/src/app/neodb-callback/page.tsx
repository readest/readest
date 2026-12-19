'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useEnsureSettingsLoaded } from '@/hooks/useEnsureSettingsLoaded';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';
import { DEFAULT_NEODB_SETTINGS } from '@/services/constants';
import { NeoDBClient } from '@/services/neodb';
import { completeNeoDBWebSignIn } from '@/services/neodb/neodbOAuth';

/**
 * Where a NeoDB server sends the web app back after the reader approves it
 * (see `beginNeoDBWebSignIn`). Finishes the sign-in, then returns to the page
 * Sign In was pressed on, with Settings → Integrations → NeoDB open again.
 */
export default function NeoDBCallback() {
  const _ = useTranslation();
  const router = useRouter();
  const { envConfig } = useEnv();
  const settingsLoaded = useEnsureSettingsLoaded();
  // The stash can be read only once: finish the sign-in once per page load,
  // even when dev Strict Mode runs the effect again.
  const started = useRef(false);

  useEffect(() => {
    if (!settingsLoaded || started.current) return;
    started.current = true;
    let returnPath = '/library';
    void (async () => {
      try {
        const signIn = await completeNeoDBWebSignIn(window.location.search);
        returnPath = signIn.returnPath;
        const { server, accessToken, client } = signIn;
        const { username } = await new NeoDBClient({ server, accessToken }).getMe();
        const { settings, setSettings, saveSettings } = useSettingsStore.getState();
        const neodb = settings.neodb ?? DEFAULT_NEODB_SETTINGS;
        const newSettings = {
          ...settings,
          neodb: { ...neodb, enabled: true, server, accessToken, username, client },
        };
        await saveSettings(envConfig, newSettings);
        setSettings(newSettings);
      } catch (error) {
        console.error('[NeoDB] web sign-in failed', error);
        eventDispatcher.dispatch('toast', {
          message: _('Unable to sign in to NeoDB: {{error}}', {
            error: _(error instanceof Error ? error.message : String(error)),
          }),
          type: 'error',
        });
      }
      const { setRequestedPanel, setRequestedSubPage, setSettingsDialogOpen } =
        useSettingsStore.getState();
      setRequestedPanel('Integrations');
      setRequestedSubPage('neodb');
      setSettingsDialogOpen(true);
      // Only a path on this site: never follow a stored value off it.
      router.replace(
        returnPath.startsWith('/') && !returnPath.startsWith('//') ? returnPath : '/library',
      );
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsLoaded]);

  return (
    <div className='fixed inset-0 z-50 flex items-center justify-center'>
      <span className='loading loading-infinity loading-xl w-20' />
    </div>
  );
}
