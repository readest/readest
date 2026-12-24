// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

const h = vi.hoisted(() => ({ settingsLoaded: false, connect: vi.fn(), replace: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: h.replace }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {} }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/hooks/useEnsureSettingsLoaded', () => ({
  useEnsureSettingsLoaded: () => h.settingsLoaded,
}));
vi.mock('@/services/anilist', () => ({ connectAniList: h.connect }));

import AniListCallback from '@/app/anilist-callback/page';

afterEach(cleanup);

test('takes the token out of the address at once: analytics records it when the settings load', async () => {
  const pending = { state: 's1', returnPath: '/reader?ids=1' };
  sessionStorage.setItem('anilist_web_oauth_pending', JSON.stringify(pending));
  history.replaceState(null, '', '/anilist-callback#access_token=secret&state=s1');

  const page = render(<AniListCallback />);
  expect(location.href).toMatch(/\/anilist-callback$/);
  expect(h.connect).not.toHaveBeenCalled();

  h.settingsLoaded = true;
  await act(async () => page.rerender(<AniListCallback />));
  expect(h.connect).toHaveBeenCalledWith({}, 'secret');
  expect(h.replace).toHaveBeenCalledWith('/reader?ids=1');
});
