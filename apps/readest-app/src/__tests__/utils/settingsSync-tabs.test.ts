// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from 'vitest';
import { DEFAULT_SYSTEM_SETTINGS } from '@/services/constants';
import type { SystemSettings } from '@/types/settings';

// Two tabs of the web app share one settings.json, as two desktop windows do:
// a save in one has to reach the other, or the other's next save undoes it.

vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  isTauriAppPlatform: () => false,
  isWebAppPlatform: () => true,
}));

const settings = {
  ...DEFAULT_SYSTEM_SETTINGS,
  webdav: { ...DEFAULT_SYSTEM_SETTINGS.webdav, enabled: true, password: 'secret' },
} as unknown as SystemSettings;

// Each tab has its own copy of the module.
const openTab = async () => {
  vi.resetModules();
  const { broadcastGlobalSettings, subscribeSettingsSync } = await import('@/utils/settingsSync');
  const received = vi.fn();
  const unsubscribe = await subscribeSettingsSync(received);
  closers.push(unsubscribe);
  return { save: broadcastGlobalSettings, received, unsubscribe };
};
const closers: (() => void)[] = [];
afterEach(() => closers.splice(0).forEach((close) => close()));

const delivery = () => new Promise((resolve) => setTimeout(resolve, 50));

test('a save in one web tab reaches the other tabs, not its own', async () => {
  const first = await openTab();
  const second = await openTab();

  await first.save(settings);
  await delivery();
  expect(second.received).toHaveBeenCalledTimes(1);
  expect(first.received).not.toHaveBeenCalled();
  // like the desktop event, it names no setting
  expect(second.received.mock.calls[0]![0].cloudSyncProviders).toBeUndefined();

  await first.save(settings, { includeCloudSyncProviders: true });
  await delivery();
  const payload = second.received.mock.calls[1]![0];
  expect(payload.cloudSyncProviders.webdav.enabled).toBe(true);
  expect(JSON.stringify(payload)).not.toContain('secret');
});

test('a closed page stops listening', async () => {
  const first = await openTab();
  const second = await openTab();
  second.unsubscribe();

  await first.save(settings);
  await delivery();
  expect(second.received).not.toHaveBeenCalled();
});
