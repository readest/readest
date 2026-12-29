// @vitest-environment happy-dom
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SystemSettings } from '@/types/settings';

const h = vi.hoisted(() => ({ isTauri: true, openUrl: vi.fn(async () => {}) }));

vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: h.openUrl }));
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  isTauriAppPlatform: () => h.isTauri,
}));

import { useSettingsStore } from '@/store/settingsStore';
import { openExternalUrl, openReadingLink } from '@/utils/open';

const setOpenLinksInApp = (openLinksInApp: boolean) =>
  useSettingsStore.setState({ settings: { openLinksInApp } as SystemSettings });

// #9518
describe('openReadingLink', () => {
  beforeEach(() => {
    h.isTauri = true;
    h.openUrl.mockClear();
    setOpenLinksInApp(true);
  });

  it('opens a web link in the in-app browser when Open Links in App is on', () => {
    openReadingLink('https://example.com/a');
    openReadingLink('http://example.com/b');
    expect(h.openUrl.mock.calls).toEqual([
      ['https://example.com/a', 'inAppBrowser'],
      ['http://example.com/b', 'inAppBrowser'],
    ]);
  });

  it('opens it in the system browser when the setting is off', () => {
    setOpenLinksInApp(false);
    openReadingLink('https://example.com/a');
    expect(h.openUrl.mock.calls).toEqual([['https://example.com/a', undefined]]);
  });

  // SFSafariViewController raises an exception on any other scheme.
  it('leaves mail and phone links to their own apps', () => {
    openReadingLink('mailto:author@example.com');
    openReadingLink('tel:+123');
    expect(h.openUrl.mock.calls).toEqual([
      ['mailto:author@example.com', undefined],
      ['tel:+123', undefined],
    ]);
  });

  it('keeps opening a new tab on the web', () => {
    h.isTauri = false;
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    openReadingLink('https://example.com/a');
    expect(open).toHaveBeenCalledWith('https://example.com/a', '_blank', 'noopener,noreferrer');
    expect(h.openUrl).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it('does not change the links that are not part of the reading', () => {
    openExternalUrl('https://example.com/sign-in');
    expect(h.openUrl.mock.calls).toEqual([['https://example.com/sign-in', undefined]]);
  });
});

// The opener's default scope has no `app`, which matches only calls without an
// `openWith`: without entries of its own the in-app browser is refused.
it('is allowed to open web links in the in-app browser, and nothing else', () => {
  const { permissions } = JSON.parse(
    readFileSync(resolve(process.cwd(), 'src-tauri/capabilities/default.json'), 'utf-8'),
  ) as { permissions: (string | { identifier: string; allow?: Record<string, string>[] })[] };
  const allowed = permissions
    .flatMap((entry) =>
      typeof entry !== 'string' && entry.identifier === 'opener:allow-open-url'
        ? (entry.allow ?? [])
        : [],
    )
    .filter((scope) => scope['app'] === 'inAppBrowser');
  expect(allowed.map((scope) => scope['url'])).toEqual(['http://*', 'https://*']);
});
