'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useEnsureSettingsLoaded } from '@/hooks/useEnsureSettingsLoaded';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';
import { connectAniList } from '@/services/anilist';
import { completeAniListWebSignIn } from '@/services/anilist/anilistOAuth';

/**
 * Where AniList sends the web app back after the reader approves it (see
 * `beginAniListWebSignIn`). Finishes the sign-in, then returns to the page
 * Sign In was pressed on, with Settings → Integrations → AniList open again.
 */
export default function AniListCallback() {
  const _ = useTranslation();
  const router = useRouter();
  const { envConfig } = useEnv();
  const settingsLoaded = useEnsureSettingsLoaded();
  // The address holds the access token itself. Take it out before anything can
  // record the address, as analytics does with its first page view.
  const redirectUrl = useRef('');
  useEffect(() => {
    if (redirectUrl.current) return;
    redirectUrl.current = window.location.href;
    window.history.replaceState(null, '', window.location.pathname);
  }, []);

  // The stash can be read only once: finish the sign-in once per page load,
  // even when dev Strict Mode runs the effect again.
  const started = useRef(false);

  useEffect(() => {
    if (!settingsLoaded || started.current) return;
    started.current = true;
    let returnPath = '/library';
    void (async () => {
      try {
        const signIn = completeAniListWebSignIn(redirectUrl.current);
        returnPath = signIn.returnPath;
        await connectAniList(envConfig, signIn.accessToken);
      } catch (error) {
        console.error('[AniList] web sign-in failed', error);
        eventDispatcher.dispatch('toast', {
          message: _('Unable to sign in to AniList: {{error}}', {
            error: _(error instanceof Error ? error.message : String(error)),
          }),
          type: 'error',
        });
      }
      const { setRequestedPanel, setRequestedSubPage, setSettingsDialogOpen } =
        useSettingsStore.getState();
      setRequestedPanel('Integrations');
      setRequestedSubPage('anilist');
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
