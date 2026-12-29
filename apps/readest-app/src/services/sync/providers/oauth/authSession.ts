import { type as osType } from '@tauri-apps/plugin-os';
import { authWithCustomTab, authWithSafari } from '@/app/auth/utils/nativeAuth';
import { openDesktopAuthSession } from './oauthDesktop';

/**
 * Opens `authUrl` in the system browser (or the platform's auth session) and
 * resolves with the redirect to `redirectUri`, an address of the app's own
 * `readest://` scheme, that the sign-in ends on.
 */
export const openAuthSession = async (authUrl: string, redirectUri: string): Promise<string> => {
  switch (osType()) {
    case 'android':
      return (await authWithCustomTab({ authUrl, callbackUrl: redirectUri })).redirectUrl;
    case 'ios':
      return (await authWithSafari({ authUrl, callbackScheme: 'readest' })).redirectUrl;
    default:
      return openDesktopAuthSession(authUrl, redirectUri);
  }
};
