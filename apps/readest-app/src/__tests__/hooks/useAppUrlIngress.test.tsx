// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { eventDispatcher } from '@/utils/event';

const h = vi.hoisted(() => ({
  open: undefined as undefined | ((urls: string[]) => void),
  listeners: {} as Record<string, (event: { payload: unknown }) => void>,
}));
vi.mock('@tauri-apps/plugin-deep-link', () => ({
  onOpenUrl: async (listener: (urls: string[]) => void) => {
    h.open = listener;
    return () => {};
  },
}));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    listen: async (event: string, handler: (event: { payload: unknown }) => void) => {
      h.listeners[event] = handler;
      return () => {};
    },
  }),
}));
vi.mock('@tauri-apps/api/core', () => ({ addPluginListener: vi.fn(), invoke: vi.fn() }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: {} }) }));
vi.mock('@/services/environment', async (original) => ({
  ...(await original<typeof import('@/services/environment')>()),
  isTauriAppPlatform: () => true,
}));

import { useAppUrlIngress } from '@/hooks/useAppUrlIngress';

const incoming = vi.fn();
beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  eventDispatcher.on('app-incoming-url', incoming);
});
afterEach(() => {
  cleanup();
  eventDispatcher.off('app-incoming-url', incoming);
  vi.restoreAllMocks();
  incoming.mockReset();
});

test('the answer to a sign-in is neither logged nor opened, a book link is', async () => {
  renderHook(() => useAppUrlIngress());
  await act(async () => h.open!(['readest://grimmory-auth?code=secret&state=s']));
  await act(async () => h.open!(['Readest://grimmory-auth/?code=secret&state=s']));
  await act(async () => h.open!(['readest://anilist-auth#access_token=secret&state=s']));
  // Windows can relaunch the app with the scheme in another case.
  await act(async () => h.open!(['Readest://anilist-auth/#access_token=secret&state=s']));
  expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain('secret');
  expect(incoming).not.toHaveBeenCalled();

  await act(async () => h.open!(['readest://book/abc']));
  expect(incoming).toHaveBeenCalledTimes(1);
});

test('single-instance forwards every non-flag argument after argv[0]', async () => {
  renderHook(() => useAppUrlIngress());
  await act(async () =>
    h.listeners['single-instance']!({
      payload: {
        args: ['readest', '--autostart', 'file:///books/a.epub', 'file:///books/b.epub', ''],
        cwd: '/books',
      },
    }),
  );
  expect(incoming).toHaveBeenCalledTimes(1);
  expect(incoming.mock.calls[0]?.[0]?.detail).toEqual({
    urls: ['file:///books/a.epub', 'file:///books/b.epub'],
    action: undefined,
  });
});
