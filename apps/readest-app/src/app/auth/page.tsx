'use client';
import clsx from 'clsx';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';

import { IoArrowBack } from 'react-icons/io5';

import { useAuth } from '@/context/AuthContext';
import { useAppShellVisible } from '@/context/AppShellContext';
import { supabase } from '@/utils/supabase';
import { useEnv } from '@/context/EnvContext';
import { useTheme } from '@/hooks/useTheme';
import { useThemeStore } from '@/store/themeStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useEnsureSettingsLoaded } from '@/hooks/useEnsureSettingsLoaded';
import { useTranslation } from '@/hooks/useTranslation';
import { useTrafficLightStore } from '@/store/trafficLightStore';
import { useReaderStore } from '@/store/readerStore';
import { getBaseUrl, isTauriAppPlatform } from '@/services/environment';
import { rememberSignInReturn } from '@/utils/signInReturn';
import type { Session } from '@supabase/supabase-js';
import { onOpenUrl } from '@tauri-apps/plugin-deep-link';
import { start, cancel, onUrl, onInvalidUrl } from '@fabianlars/tauri-plugin-oauth';
import { openUrl } from '@tauri-apps/plugin-opener';
import { invoke } from '@tauri-apps/api/core';
import { handleAuthCallback, parseOAuthCallbackUrl } from '@/helpers/auth';
import { getUserProfilePlan } from '@/utils/access';
import { getHorizontalInsetStyle } from '@/utils/insets';
import { notifyLaunchReady } from '@/utils/launchReady';
import { checkSignInDeviceLimit, hasDeviceLimit, signOutSyncDevice } from '@/libs/syncDevices';
import type { SyncDevice, SyncDevicesResponse } from '@/utils/syncDevices';
import { getAppleIdAuth, Scope } from './utils/appleIdAuth';
import { authWithCustomTab, authWithSafari } from './utils/nativeAuth';
import WindowButtons from '@/components/WindowButtons';
import type { OAuthProvider } from './components/ProviderLogin';
import AuthPanel from './components/AuthPanel';
import DeviceLimitPanel from './components/DeviceLimitPanel';

interface SingleInstancePayload {
  args: string[];
  cwd: string;
}

const WEB_AUTH_CALLBACK = `${getBaseUrl()}/auth/callback`;
const DEEPLINK_CALLBACK = 'readest://auth-callback';
const USE_APPLE_SIGN_IN = process.env['NEXT_PUBLIC_USE_APPLE_SIGN_IN'] === 'true';

// A book stays open in the reader beneath while the login page sits over it
// (the reader keeps its books when a page opens on top, #6607).
const isReaderBeneath = () => Object.keys(useReaderStore.getState().viewStates).length > 0;

export default function AuthPage() {
  const _ = useTranslation();
  const router = useRouter();
  const { login } = useAuth();
  const { envConfig, appService } = useEnv();
  const { safeAreaInsets, isRoundedWindow, isIPhoneDuo } = useThemeStore();
  const { isTrafficLightVisible } = useTrafficLightStore();
  const { settings, setSettings, saveSettings } = useSettingsStore();
  const [port, setPort] = useState<number | null>(null);
  const [isMounted, setIsMounted] = useState(false);
  const isOAuthServerRunning = useRef(false);
  const useCustomeOAuth = useRef(false);
  // Go Back waits for a save: a second press meanwhile must not go back
  // twice, and a sign-in that has already left takes precedence.
  const isLeaving = useRef(false);
  const signedInAndLeft = useRef(false);
  // A sign-in over the Free plan's device limit: the session exists, but this
  // device isn't signed in until another one signs out.
  const [heldSignIn, setHeldSignIn] = useState<(SyncDevicesResponse & { session: Session }) | null>(
    null,
  );
  // A Free plan sign-in whose device check is running, or that is held.
  const pendingSignIn = useRef(false);
  // Counts abandoned sign-ins (Cancel, Go Back, sign-out, leaving the page), so
  // a device check, device sign-out or link callback that answers afterwards
  // can't sign in or hold the session they ended.
  const abandonedSignIns = useRef(0);
  // The newest session this page heard of: a device check answers only for
  // it, and a held sign-in finishes with it, after a token refresh too.
  const latestSession = useRef<Session | null>(null);
  // Where a held deep-link sign-in goes once let in, as the callback would
  // have gone under the limit: the recovery form for a password reset link.
  // Kept when the link arrives, since the device list can show first.
  const heldDestination = useRef<string | null>(null);

  const headerRef = useRef<HTMLDivElement>(null);

  useTheme({ systemUIVisible: false });
  const appShellVisible = useAppShellVisible();
  // The OAuth return and any deep link land here cold; hydrate before the
  // Readest Cloud opt-in or handleGoBack's keepLogin write reads the store.
  const settingsLoaded = useEnsureSettingsLoaded();

  const getTauriRedirectTo = (isOAuth: boolean) => {
    // For custom OAuth mode, use a local server to handle the OAuth callback
    // This is useful for development or some sandboxed environments like Flatpak
    // where custom URL schemes are not supported
    if (
      !useCustomeOAuth.current &&
      (process.env.NODE_ENV === 'production' || appService?.isMobileApp || USE_APPLE_SIGN_IN)
    ) {
      if (appService?.isMobileApp) {
        return isOAuth ? DEEPLINK_CALLBACK : WEB_AUTH_CALLBACK;
      }
      return DEEPLINK_CALLBACK;
    }
    // For development env on Desktop, use a custom OAuth callback server
    // it's possible to register a custom URL scheme for the app
    // but this is not supported by macOS, so we use a local server instead
    return `http://localhost:${port}`;
  };

  const getWebRedirectTo = () => {
    return process.env.NODE_ENV === 'production'
      ? WEB_AUTH_CALLBACK
      : `${window.location.origin}/auth/callback`;
  };

  const tauriSignInApple = async () => {
    if (!supabase) {
      throw new Error('No backend connected');
    }
    supabase.auth.signOut();
    const request = {
      scope: ['fullName', 'email'] as Scope[],
    };
    if (appService?.isIOSApp || USE_APPLE_SIGN_IN) {
      const appleAuthResponse = await getAppleIdAuth(request);
      if (appleAuthResponse.identityToken) {
        const { error } = await supabase.auth.signInWithIdToken({
          provider: 'apple',
          token: appleAuthResponse.identityToken,
        });
        if (error) {
          console.error('Authentication error:', error);
        }
      }
    } else {
      console.log('Sign in with Apple on this platform is not supported yet');
    }
  };

  const tauriSignIn = async (provider: OAuthProvider) => {
    if (!supabase) {
      throw new Error('No backend connected');
    }
    supabase.auth.signOut();
    const redirectTo = getTauriRedirectTo(true);
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider,
      options: {
        skipBrowserRedirect: true,
        redirectTo,
      },
    });

    if (error) {
      console.error('Authentication error:', error);
      return;
    }
    // Open the OAuth URL in a ASWebAuthenticationSession on iOS to comply with Apple's guidelines
    // for other platforms, open the OAuth URL in the default browser
    if (appService?.isIOSApp || appService?.isMacOSApp) {
      const res = await authWithSafari({ authUrl: data.url });
      if (res) {
        handleOAuthUrl(res.redirectUrl);
      }
    } else if (appService?.isAndroidApp) {
      const res = await authWithCustomTab({ authUrl: data.url, callbackUrl: redirectTo });
      if (res) {
        handleOAuthUrl(res.redirectUrl);
      }
    } else {
      await openUrl(data.url);
    }
  };

  const tauriProviderSignIn = async (provider: OAuthProvider) => {
    if (provider === 'apple' && (appService?.isIOSApp || USE_APPLE_SIGN_IN)) {
      return tauriSignInApple();
    }
    return tauriSignIn(provider);
  };

  const webProviderSignIn = async (provider: OAuthProvider) => {
    if (!supabase) {
      throw new Error('No backend connected');
    }
    rememberSignInReturn(new URLSearchParams(window.location.search).get('redirect'));
    const { error } = await supabase.auth.signInWithOAuth({
      provider,
      options: { redirectTo: getWebRedirectTo() },
    });
    if (error) {
      console.error('Authentication error:', error);
    }
  };

  const handleOAuthUrl = async (url: string) => {
    const { accessToken, refreshToken, type, next, error, errorCode, errorDescription } =
      parseOAuthCallbackUrl(url);
    if (error) {
      console.error('OAuth callback error:', error, errorCode, errorDescription);
      handleAuthCallback({ error, errorCode, errorDescription, login, navigate: router.push });
      return;
    }
    if (accessToken) {
      let nextPath = next ?? '/';
      if (getUserProfilePlan(accessToken) === 'free') {
        nextPath = '/user';
      }
      heldDestination.current = type === 'recovery' ? '/auth/recovery' : nextPath;
      const attempt = abandonedSignIns.current;
      const isLive = () => attempt === abandonedSignIns.current;
      handleAuthCallback({
        accessToken,
        refreshToken,
        type,
        next: nextPath,
        // A link abandoned while its own device check ran doesn't sign in.
        login: (token, user) => {
          if (isLive()) login(token, user);
        },
        navigate: (path) => {
          if (isLive()) router.push(path);
        },
        // This page hears the session too, and lists the devices.
        onDeviceLimit: () => {},
      });
    }
  };

  const startTauriOAuth = async () => {
    try {
      if (
        !useCustomeOAuth.current &&
        (process.env.NODE_ENV === 'production' || appService?.isMobileApp || USE_APPLE_SIGN_IN)
      ) {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        const currentWindow = getCurrentWindow();
        currentWindow.listen('single-instance', ({ payload }) => {
          const { args } = payload as SingleInstancePayload;
          if (args?.[1]) {
            handleOAuthUrl(args[1]);
          }
        });
        await onOpenUrl((urls) => {
          urls.forEach((url) => {
            handleOAuthUrl(url);
          });
        });
      } else {
        const port = await start();
        setPort(port);
        console.log(`OAuth server started on port ${port}`);

        await onUrl(handleOAuthUrl);
        await onInvalidUrl((url) => {
          console.log('Received invalid OAuth URL:', url);
        });
      }
    } catch (error) {
      console.error('Error starting OAuth server:', error);
    }
  };

  const stopTauriOAuth = async () => {
    try {
      if (port) {
        await cancel(port);
        console.log('OAuth server stopped');
      }
    } catch (error) {
      console.error('Error stopping OAuth server:', error);
    }
  };

  const endSignIn = () => {
    abandonedSignIns.current += 1;
    latestSession.current = null;
    pendingSignIn.current = false;
    heldDestination.current = null;
    setHeldSignIn(null);
  };

  const abandonSignIn = () => {
    endSignIn();
    void supabase.auth.signOut({ scope: 'local' });
  };

  const handleGoBack = async () => {
    if (isLeaving.current) return;
    isLeaving.current = true;
    if (pendingSignIn.current) abandonSignIn();
    // Keep login false to avoid infinite loop to redirect to the login page.
    // Leave only once it is saved: the library reads settings from disk when it
    // mounts, and an unfinished write opened this page once more (#7726).
    // On a cold load the store is still an empty object, so read through to
    // disk first: persisting that would overwrite the real settings file with
    // a lone `keepLogin`. Building a new object rather than mutating in place
    // also keeps the settingsStore subscriber's identity check meaningful.
    try {
      const appService = await envConfig.getAppService();
      const current = settingsLoaded ? settings : await appService.loadSettings();
      const next = { ...current, keepLogin: false };
      setSettings(next);
      await saveSettings(envConfig, next);
    } catch (error) {
      console.error('Failed to clear keepLogin:', error);
    }
    isLeaving.current = false;
    if (signedInAndLeft.current) return;
    const redirectTo = new URLSearchParams(window.location.search).get('redirect');
    // Go back to the reader rather than pushing the redirect over /auth: a
    // pushed entry leaves /auth in the history, and the reader's Android back
    // key reopens the login page from it (#7567). Replace when nothing is open
    // beneath, e.g. a cold-loaded /auth?redirect=...
    if (redirectTo && !isReaderBeneath()) {
      router.replace(redirectTo);
    } else {
      router.back();
    }
  };

  useEffect(() => {
    if (!isTauriAppPlatform()) return;
    if (isOAuthServerRunning.current) return;
    isOAuthServerRunning.current = true;

    invoke('get_environment_variable', { name: 'USE_CUSTOM_OAUTH' }).then((value) => {
      if (value === 'true') {
        useCustomeOAuth.current = true;
      }
    });

    startTauriOAuth();
    return () => {
      isOAuthServerRunning.current = false;
      stopTauriOAuth();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const finishSignIn = (session: Session, destination: string | null = null) => {
    // A check still running for it has nothing left to decide.
    latestSession.current = null;
    heldDestination.current = null;
    pendingSignIn.current = false;
    setHeldSignIn(null);
    login(session.access_token, session.user);
    // AuthProvider never published a sign-in that was held, so keep the
    // refresh token here, which an offline launch needs to stay signed in.
    localStorage.setItem('refresh_token', session.refresh_token);
    const redirectTo = new URLSearchParams(window.location.search).get('redirect');
    const lastRedirectAtKey = 'lastRedirectAt';
    const lastRedirectAt = parseInt(localStorage.getItem(lastRedirectAtKey) || '0', 10);
    const now = Date.now();
    localStorage.setItem(lastRedirectAtKey, now.toString());
    if (now - lastRedirectAt > 3000) {
      signedInAndLeft.current = true;
      // Same as handleGoBack: never leave /auth on the history stack.
      if (destination) {
        router.replace(destination);
      } else if (redirectTo && isReaderBeneath()) {
        router.back();
      } else {
        router.replace(redirectTo ?? '/library');
      }
    }
  };

  const handleSignOutDevice = async (device: SyncDevice) => {
    if (!heldSignIn) return;
    const attempt = abandonedSignIns.current;
    const next = await signOutSyncDevice(heldSignIn.session.access_token, device.id);
    // The answer is for the account that asked, refreshed or not.
    const session = latestSession.current;
    if (attempt !== abandonedSignIns.current || session?.user.id !== heldSignIn.session.user.id) {
      return;
    }
    if (next.blocked) {
      setHeldSignIn({ ...next, session });
    } else {
      finishSignIn(session, heldDestination.current);
    }
  };

  useEffect(() => {
    const { data: subscription } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!session?.access_token || !session.user) {
        endSignIn();
        return;
      }
      latestSession.current = session;
      // Paid plans have no device limit: sign in at once, as before.
      if (!hasDeviceLimit(session.access_token)) {
        finishSignIn(session);
        return;
      }
      pendingSignIn.current = true;
      const attempt = abandonedSignIns.current;
      void checkSignInDeviceLimit(session.access_token).then((blocked) => {
        if (attempt !== abandonedSignIns.current || latestSession.current !== session) return;
        if (!blocked) {
          finishSignIn(session);
          return;
        }
        setHeldSignIn({ ...blocked, session });
      });
    });

    return () => {
      subscription?.subscription.unsubscribe();
      abandonedSignIns.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router]);

  useEffect(() => {
    setIsMounted(true);
  }, []);

  useEffect(() => {
    if (appShellVisible) notifyLaunchReady();
  }, [appShellVisible]);

  if (!isMounted) {
    return null;
  }

  // For tauri app development, use a custom OAuth server to handle the OAuth callback
  // For tauri app production, use deeplink to handle the OAuth callback
  // For web app, use the built-in OAuth callback page /auth/callback
  return isTauriAppPlatform() ? (
    <div
      className={clsx(
        'bg-base-100 full-height inset-0 flex select-none flex-col items-center overflow-hidden',
        appService?.hasRoundedWindow && isRoundedWindow && 'window-border rounded-window',
      )}
    >
      <div
        className={clsx('flex h-full w-full flex-col items-center overflow-y-auto')}
        style={{
          paddingTop: `${safeAreaInsets?.top || 0}px`,
          ...getHorizontalInsetStyle(safeAreaInsets, isIPhoneDuo),
        }}
      >
        <div
          ref={headerRef}
          className={clsx(
            'fixed z-30 flex w-full items-center justify-between py-2 pe-6 ps-4',
            appService?.hasTrafficLight && 'pt-11',
          )}
          style={{
            top: `${safeAreaInsets?.top || 0}px`,
            // Fixed, so it does not inherit the wrapper's inset; keep the
            // Back button clear of iPhone Duo's side status strip (#6307).
            // Pin it to the viewport edge: its static position is centred in
            // the inset-padded wrapper, which puts it half a strip off-centre.
            ...(isIPhoneDuo
              ? {
                  left: 0,
                  paddingLeft: `${(safeAreaInsets?.left || 0) + 16}px`,
                  paddingRight: `${(safeAreaInsets?.right || 0) + 24}px`,
                }
              : {}),
          }}
        >
          <button
            aria-label={_('Go Back')}
            onClick={handleGoBack}
            className={clsx('btn btn-ghost h-12 min-h-12 w-12 p-0 sm:h-8 sm:min-h-8 sm:w-8')}
          >
            <IoArrowBack className='text-base-content rtl:-scale-x-100' />
          </button>

          {appService?.hasWindowBar && (
            <WindowButtons
              className='[--window-edge-gap:24px]'
              headerRef={headerRef}
              showMinimize={!isTrafficLightVisible}
              showMaximize={!isTrafficLightVisible}
              showClose={!isTrafficLightVisible}
              onClose={handleGoBack}
            />
          )}
        </div>
        <div
          className={clsx(
            'z-20 flex w-full flex-col items-center px-6 pb-12',
            appService?.hasTrafficLight ? 'mt-24' : 'mt-16',
          )}
        >
          {heldSignIn ? (
            <DeviceLimitPanel
              devices={heldSignIn.devices}
              limit={heldSignIn.limit ?? 0}
              onSignOut={handleSignOutDevice}
              onCancel={abandonSignIn}
            />
          ) : (
            <AuthPanel
              supabaseClient={supabase}
              magicLink={true}
              redirectTo={getTauriRedirectTo(false)}
              onProviderSignIn={tauriProviderSignIn}
            />
          )}
        </div>
      </div>
    </div>
  ) : (
    <div className='bg-base-100 flex min-h-screen flex-col items-center overflow-y-auto px-6 pb-12 pt-20'>
      {appService?.appPlatform === 'web' && appService.hasSafeAreaInset && (
        <div className='bg-base-100 fixed inset-x-0 top-0 z-10 h-20' />
      )}
      <button
        aria-label={_('Go Back')}
        onClick={handleGoBack}
        className='btn btn-ghost fixed start-6 top-6 z-20 h-8 min-h-8 w-8 p-0'
      >
        <IoArrowBack className='text-base-content rtl:-scale-x-100' />
      </button>
      {heldSignIn ? (
        <DeviceLimitPanel
          devices={heldSignIn.devices}
          limit={heldSignIn.limit ?? 0}
          onSignOut={handleSignOutDevice}
          onCancel={abandonSignIn}
        />
      ) : (
        <AuthPanel
          supabaseClient={supabase}
          magicLink={true}
          redirectTo={getWebRedirectTo()}
          onProviderSignIn={webProviderSignIn}
        />
      )}
    </div>
  );
}
