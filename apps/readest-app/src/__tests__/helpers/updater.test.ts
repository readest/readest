// @vitest-environment happy-dom
import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import semver from 'semver';

// ── Mocks for Tauri and internal modules ─────────────────────────
const mockCheck = vi.fn();
const mockOsType = vi.fn();
const mockOsArch = vi.fn();
const mockTauriFetch = vi.fn();

vi.mock('@tauri-apps/plugin-updater', () => ({
  check: (...args: unknown[]) => mockCheck(...args),
}));

vi.mock('@tauri-apps/plugin-os', () => ({
  type: () => mockOsType(),
  arch: () => mockOsArch(),
}));

vi.mock('@tauri-apps/plugin-http', () => ({
  fetch: (...args: unknown[]) => mockTauriFetch(...args),
}));

// WebviewWindow is used with `new`, so the mock must be a constructor
const mockWebviewWindowOnce = vi.fn();
const MockWebviewWindowLastArgs: unknown[][] = [];
vi.mock('@tauri-apps/api/webviewWindow', () => {
  return {
    WebviewWindow: class MockWebviewWindow {
      once = mockWebviewWindowOnce;
      constructor(...args: unknown[]) {
        MockWebviewWindowLastArgs.push(args);
      }
    },
  };
});

const mockSetUpdaterWindowVisible = vi.fn();
vi.mock('@/components/UpdaterWindow', () => ({
  setUpdaterWindowVisible: (...args: unknown[]) => mockSetUpdaterWindowVisible(...args),
}));

let mockIsTauriAppPlatform = false;
vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => mockIsTauriAppPlatform,
}));

let mockAppVersion = '1.0.0';
vi.mock('@/utils/version', async () => {
  const actual = await vi.importActual<typeof import('@/utils/version')>('@/utils/version');
  return {
    ...actual,
    getAppVersion: () => mockAppVersion,
  };
});

vi.mock('@/services/constants', () => ({
  CHECK_UPDATE_INTERVAL_SEC: 86400,
  READEST_UPDATER_FILE: 'https://example.com/latest.json',
  READEST_CHANGELOG_FILE: 'https://example.com/release-notes.json',
  READEST_NIGHTLY_UPDATER_FILE: 'https://example.com/nightly/latest.json',
}));

import {
  checkForAppUpdates,
  checkAppReleaseNotes,
  setLastShownReleaseNotesVersion,
  getLastShownReleaseNotesVersion,
  resolveNightlyUpdate,
  getNightlyPlatformKey,
} from '@/helpers/updater';
import {
  buildNightlyManifest,
  buildStableManifest,
  baseVersion,
} from '../../../scripts/nightly-verify-harness/serve.mjs';

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mockIsTauriAppPlatform = false;
  mockAppVersion = '1.0.0';
  MockWebviewWindowLastArgs.length = 0;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ── Helper to create a dummy TranslationFunc ─────────────────────
const dummyTranslate = (key: string) => key;

describe('updater', () => {
  // ── setLastShownReleaseNotesVersion / getLastShownReleaseNotesVersion ──
  describe('release notes version tracking', () => {
    test('getLastShownReleaseNotesVersion returns empty string when not set', () => {
      expect(getLastShownReleaseNotesVersion()).toBe('');
    });

    test('setLastShownReleaseNotesVersion stores value in localStorage', () => {
      setLastShownReleaseNotesVersion('2.0.0');
      expect(getLastShownReleaseNotesVersion()).toBe('2.0.0');
    });

    test('overwrites previous value', () => {
      setLastShownReleaseNotesVersion('1.0.0');
      setLastShownReleaseNotesVersion('2.0.0');
      expect(getLastShownReleaseNotesVersion()).toBe('2.0.0');
    });
  });

  // ── checkForAppUpdates ─────────────────────────────────────────
  describe('checkForAppUpdates', () => {
    test('skips check when auto-check and interval has not elapsed', async () => {
      const now = Date.now();
      localStorage.setItem('lastAppUpdateCheck', now.toString());

      const result = await checkForAppUpdates(dummyTranslate, true);

      expect(result).toBe(false);
      expect(mockCheck).not.toHaveBeenCalled();
    });

    test('proceeds with check when interval has elapsed', async () => {
      const pastTime = Date.now() - 86400 * 1000 - 1000;
      localStorage.setItem('lastAppUpdateCheck', pastTime.toString());

      mockOsType.mockReturnValue('macos');
      mockCheck.mockResolvedValue(null);

      const result = await checkForAppUpdates(dummyTranslate, true);

      expect(result).toBe(false);
      expect(mockCheck).toHaveBeenCalled();
    });

    test('proceeds when no previous check timestamp', async () => {
      mockOsType.mockReturnValue('macos');
      mockCheck.mockResolvedValue(null);

      const result = await checkForAppUpdates(dummyTranslate, true);

      expect(result).toBe(false);
      expect(mockCheck).toHaveBeenCalled();
    });

    test('always checks when isAutoCheck is false', async () => {
      const now = Date.now();
      localStorage.setItem('lastAppUpdateCheck', now.toString());

      mockOsType.mockReturnValue('macos');
      mockCheck.mockResolvedValue(null);

      const result = await checkForAppUpdates(dummyTranslate, false);

      expect(result).toBe(false);
      expect(mockCheck).toHaveBeenCalled();
    });

    test('returns true and shows update window when update available on macOS', async () => {
      mockOsType.mockReturnValue('macos');
      mockCheck.mockResolvedValue({ version: '2.0.0' });

      const result = await checkForAppUpdates(dummyTranslate, false);

      expect(result).toBe(true);
      expect(MockWebviewWindowLastArgs).toHaveLength(1);
      expect(MockWebviewWindowLastArgs[0]![0]).toBe('updater');
      expect(MockWebviewWindowLastArgs[0]![1]).toEqual(
        expect.objectContaining({
          url: '/updater?latestVersion=2.0.0',
          title: 'Software Update',
        }),
      );
    });

    test('handles windows platform', async () => {
      mockOsType.mockReturnValue('windows');
      mockCheck.mockResolvedValue(null);

      const result = await checkForAppUpdates(dummyTranslate, false);
      expect(result).toBe(false);
    });

    test('handles linux platform', async () => {
      mockOsType.mockReturnValue('linux');
      mockCheck.mockResolvedValue({ version: '3.0.0' });

      const result = await checkForAppUpdates(dummyTranslate, false);
      expect(result).toBe(true);
    });

    test('checks Android update via fetch when OS is android', async () => {
      mockOsType.mockReturnValue('android');
      mockOsArch.mockReturnValue('aarch64');
      mockAppVersion = '1.0.0';

      mockTauriFetch.mockResolvedValue({
        json: () =>
          Promise.resolve({
            version: '2.0.0',
            platforms: { 'android-arm64': {} },
          }),
      });

      const result = await checkForAppUpdates(dummyTranslate, false);

      expect(result).toBe(true);
      expect(mockSetUpdaterWindowVisible).toHaveBeenCalledWith(true, '2.0.0', '1.0.0');
    });

    test('Android check with android-armv7 platform on an armv7 device', async () => {
      mockOsType.mockReturnValue('android');
      mockOsArch.mockReturnValue('arm');
      mockAppVersion = '1.0.0';

      mockTauriFetch.mockResolvedValue({
        json: () =>
          Promise.resolve({
            version: '2.0.0',
            platforms: { 'android-armv7': {} },
          }),
      });

      const result = await checkForAppUpdates(dummyTranslate, false);

      expect(result).toBe(true);
      expect(mockSetUpdaterWindowVisible).toHaveBeenCalled();
    });

    test('Android arm64 device is offered the update from a per-ABI manifest', async () => {
      mockOsType.mockReturnValue('android');
      mockOsArch.mockReturnValue('aarch64');
      mockAppVersion = '1.0.0';

      mockTauriFetch.mockResolvedValue({
        json: () =>
          Promise.resolve({
            version: '2.0.0',
            platforms: {
              'android-arm64': {},
              'android-armv7': {},
              'android-legacy': {},
              'android-universal': {},
            },
          }),
      });

      const result = await checkForAppUpdates(dummyTranslate, false);

      expect(result).toBe(true);
      expect(mockSetUpdaterWindowVisible).toHaveBeenCalledWith(true, '2.0.0', '1.0.0');
    });

    test('Android shows no update when the manifest lacks this ABI', async () => {
      mockOsType.mockReturnValue('android');
      mockOsArch.mockReturnValue('x86_64');
      mockAppVersion = '1.0.0';

      mockTauriFetch.mockResolvedValue({
        json: () =>
          Promise.resolve({
            version: '2.0.0',
            platforms: { 'android-arm64': {}, 'android-armv7': {} },
          }),
      });

      await checkForAppUpdates(dummyTranslate, false);

      expect(mockSetUpdaterWindowVisible).not.toHaveBeenCalled();
    });

    test('Android returns false when version is not newer', async () => {
      mockOsType.mockReturnValue('android');
      mockAppVersion = '2.0.0';

      mockTauriFetch.mockResolvedValue({
        json: () =>
          Promise.resolve({
            version: '1.0.0',
            platforms: { 'android-arm64': {} },
          }),
      });

      const result = await checkForAppUpdates(dummyTranslate, false);

      expect(result).toBe(false);
      expect(mockSetUpdaterWindowVisible).not.toHaveBeenCalled();
    });

    test('Android fetch failure throws error', async () => {
      mockOsType.mockReturnValue('android');

      mockTauriFetch.mockRejectedValue(new Error('Network error'));

      await expect(checkForAppUpdates(dummyTranslate, false)).rejects.toThrow(
        'Failed to fetch Android update info',
      );
    });

    test('auto-check swallows Android update failure (READEST-22)', async () => {
      mockOsType.mockReturnValue('android');
      mockTauriFetch.mockRejectedValue(new Error('Network error'));

      // Auto-check runs fire-and-forget on mount; a network failure must resolve
      // false, not reject (which would become an unhandled rejection).
      await expect(checkForAppUpdates(dummyTranslate, true)).resolves.toBe(false);
    });

    test('auto-check swallows desktop update failure (READEST-J)', async () => {
      mockOsType.mockReturnValue('macos');
      mockCheck.mockRejectedValue(
        new Error('error sending request for url (releases/latest/download/latest.json)'),
      );

      await expect(checkForAppUpdates(dummyTranslate, true)).resolves.toBe(false);
    });

    test('returns false for unsupported OS types', async () => {
      mockOsType.mockReturnValue('ios');

      const result = await checkForAppUpdates(dummyTranslate, false);

      expect(result).toBe(false);
    });

    test('stores check timestamp in localStorage', async () => {
      mockOsType.mockReturnValue('macos');
      mockCheck.mockResolvedValue(null);

      const before = Date.now();
      await checkForAppUpdates(dummyTranslate, false);
      const after = Date.now();

      const stored = parseInt(localStorage.getItem('lastAppUpdateCheck')!, 10);
      expect(stored).toBeGreaterThanOrEqual(before);
      expect(stored).toBeLessThanOrEqual(after);
    });

    test('nightly channel resolves and opens the updater window', async () => {
      const past = Date.now() - 86400 * 1000 - 1000;
      localStorage.setItem('lastAppUpdateCheck', past.toString());
      mockOsType.mockReturnValue('macos');
      mockOsArch.mockReturnValue('aarch64');
      mockAppVersion = '0.11.4';
      mockTauriFetch.mockImplementation(async (url: string) =>
        url.includes('nightly')
          ? {
              ok: true,
              json: async () => ({
                version: '0.11.4-2026061406',
                platforms: { 'darwin-aarch64': { url: 'u', signature: 's' } },
              }),
            }
          : {
              ok: true,
              json: async () => ({
                version: '0.11.4',
                platforms: { 'darwin-aarch64': { url: 'u', signature: 's' } },
              }),
            },
      );
      mockIsTauriAppPlatform = true;

      const result = await checkForAppUpdates(dummyTranslate, false, 'nightly');

      expect(result).toBe(true);
      expect(mockCheck).not.toHaveBeenCalled(); // isolated from Tauri check()
      expect(mockSetUpdaterWindowVisible).toHaveBeenCalled();
    });
  });

  // ── checkAppReleaseNotes ───────────────────────────────────────
  describe('checkAppReleaseNotes', () => {
    test('shows release notes when current version is newer than last shown', async () => {
      mockAppVersion = '2.0.0';
      setLastShownReleaseNotesVersion('1.0.0');

      const mockFetchFn = vi.fn().mockResolvedValue({ ok: true });
      vi.stubGlobal('fetch', mockFetchFn);

      const result = await checkAppReleaseNotes(true);

      expect(result).toBe(true);
      expect(mockSetUpdaterWindowVisible).toHaveBeenCalledWith(true, '2.0.0', '1.0.0', false);
    });

    test('returns false when current version equals last shown', async () => {
      mockAppVersion = '1.0.0';
      setLastShownReleaseNotesVersion('1.0.0');

      const result = await checkAppReleaseNotes(true);

      expect(result).toBe(false);
    });

    test('sets current version as last shown when no previous version recorded', async () => {
      mockAppVersion = '1.5.0';

      const result = await checkAppReleaseNotes(true);

      expect(result).toBe(false);
      expect(getLastShownReleaseNotesVersion()).toBe('1.5.0');
    });

    test('shows release notes when isAutoCheck is false regardless of version comparison', async () => {
      mockAppVersion = '1.0.0';
      setLastShownReleaseNotesVersion('1.0.0');

      const mockFetchFn = vi.fn().mockResolvedValue({ ok: true });
      vi.stubGlobal('fetch', mockFetchFn);

      const result = await checkAppReleaseNotes(false);

      expect(result).toBe(true);
      expect(mockSetUpdaterWindowVisible).toHaveBeenCalled();
    });

    test('returns false when fetch fails', async () => {
      mockAppVersion = '2.0.0';
      setLastShownReleaseNotesVersion('1.0.0');

      const mockFetchFn = vi.fn().mockRejectedValue(new Error('Network error'));
      vi.stubGlobal('fetch', mockFetchFn);

      const result = await checkAppReleaseNotes(true);

      expect(result).toBe(false);
    });

    test('returns false when fetch response is not ok', async () => {
      mockAppVersion = '2.0.0';
      setLastShownReleaseNotesVersion('1.0.0');

      const mockFetchFn = vi.fn().mockResolvedValue({ ok: false });
      vi.stubGlobal('fetch', mockFetchFn);

      const result = await checkAppReleaseNotes(true);

      expect(result).toBe(false);
    });

    test('uses tauri fetch when on tauri platform', async () => {
      mockIsTauriAppPlatform = true;
      mockAppVersion = '2.0.0';
      setLastShownReleaseNotesVersion('1.0.0');

      mockTauriFetch.mockResolvedValue({ ok: true });

      const result = await checkAppReleaseNotes(true);

      expect(result).toBe(true);
      expect(mockTauriFetch).toHaveBeenCalledWith('https://example.com/release-notes.json');
    });
  });

  // ── semver usage validation ────────────────────────────────────
  describe('semver gt (sanity checks for the logic used)', () => {
    test('2.0.0 is greater than 1.0.0', () => {
      expect(semver.gt('2.0.0', '1.0.0')).toBe(true);
    });

    test('1.0.0 is not greater than 2.0.0', () => {
      expect(semver.gt('1.0.0', '2.0.0')).toBe(false);
    });

    test('equal versions return false', () => {
      expect(semver.gt('1.0.0', '1.0.0')).toBe(false);
    });
  });
});

describe('getNightlyPlatformKey', () => {
  test('android', () => {
    expect(getNightlyPlatformKey('android', 'aarch64', false, false)).toBe('android-arm64');
    expect(getNightlyPlatformKey('android', 'arm', false, false)).toBe('android-armv7');
    expect(getNightlyPlatformKey('android', 'x86_64', false, false)).toBe('android-legacy');
    expect(getNightlyPlatformKey('android', 'x86', false, false)).toBe('android-legacy');
  });
  test('windows nsis vs portable', () => {
    expect(getNightlyPlatformKey('windows', 'x86_64', false, false)).toBe('windows-x86_64');
    expect(getNightlyPlatformKey('windows', 'x86_64', true, false)).toBe('windows-x86_64-portable');
  });
  test('linux appimage vs deb', () => {
    expect(getNightlyPlatformKey('linux', 'x86_64', false, true)).toBe('linux-x86_64-appimage');
    expect(getNightlyPlatformKey('linux', 'x86_64', false, false)).toBeNull();
  });
  test('macos', () => {
    expect(getNightlyPlatformKey('macos', 'aarch64', false, false)).toBe('darwin-aarch64');
  });
  test('windows/linux aarch64 still map to their arm keys', () => {
    expect(getNightlyPlatformKey('windows', 'aarch64', false, false)).toBe('windows-aarch64');
    expect(getNightlyPlatformKey('windows', 'aarch64', true, false)).toBe(
      'windows-aarch64-portable',
    );
    expect(getNightlyPlatformKey('linux', 'aarch64', false, true)).toBe('linux-aarch64-appimage');
  });
  test('an unknown / 32-bit arch yields no nightly (no aarch64 mis-route)', () => {
    expect(getNightlyPlatformKey('windows', 'i686', false, false)).toBeNull();
    expect(getNightlyPlatformKey('windows', 'i686', true, false)).toBeNull();
    expect(getNightlyPlatformKey('linux', 'i686', false, true)).toBeNull();
  });
});

describe('resolveNightlyUpdate', () => {
  const mkRes = (body: unknown) => ({ ok: true, json: async () => body });
  const platformKey = 'darwin-aarch64';
  const entry = { url: 'https://x/app.tar.gz', signature: 'sig' };

  test('picks newer nightly over stable when stable is same-base', async () => {
    const fetchFn = vi.fn(async (url: string) =>
      url.includes('nightly')
        ? mkRes({ version: '0.11.4-2026061406', platforms: { [platformKey]: entry } })
        : mkRes({ version: '0.11.4', platforms: { [platformKey]: entry } }),
    );
    const r = await resolveNightlyUpdate('0.11.4', platformKey, fetchFn as never);
    expect(r?.version).toBe('0.11.4-2026061406');
    expect(r?.endpoint).toContain('nightly');
  });

  test('picks higher-base stable over older nightly', async () => {
    const fetchFn = vi.fn(async (url: string) =>
      url.includes('nightly')
        ? mkRes({ version: '0.11.4-2026061406', platforms: { [platformKey]: entry } })
        : mkRes({ version: '0.11.5', platforms: { [platformKey]: entry } }),
    );
    const r = await resolveNightlyUpdate('0.11.4-2026061406', platformKey, fetchFn as never);
    expect(r?.version).toBe('0.11.5');
    expect(r?.endpoint).not.toContain('nightly');
  });

  test('resolves the arm64 APK for an arm64 Android nightly', async () => {
    const key = getNightlyPlatformKey('android', 'aarch64', false, false)!;
    const apk = (abi: string) => ({
      url: `https://x/Readest_0.11.4-2026061406_${abi}.apk`,
      signature: abi,
    });
    const fetchFn = vi.fn(async (url: string) =>
      url.includes('nightly')
        ? mkRes({
            version: '0.11.4-2026061406',
            platforms: {
              'android-arm64': apk('arm64'),
              'android-armv7': apk('armv7'),
              'android-legacy': apk('legacy'),
              'android-universal': apk('armv7'),
            },
          })
        : mkRes({ version: '0.11.4', platforms: {} }),
    );
    const r = await resolveNightlyUpdate('0.11.4', key, fetchFn as never);
    expect(r?.platformKey).toBe('android-arm64');
    expect(r?.url).toBe('https://x/Readest_0.11.4-2026061406_arm64.apk');
    expect(r?.signature).toBe('arm64');
  });

  test('ignores a manifest missing the current platform key', async () => {
    const fetchFn = vi.fn(async (url: string) =>
      url.includes('nightly')
        ? mkRes({ version: '0.11.4-2026061406', platforms: { [platformKey]: entry } })
        : mkRes({ version: '0.11.5', platforms: {} }),
    );
    const r = await resolveNightlyUpdate('0.11.4', platformKey, fetchFn as never);
    expect(r?.version).toBe('0.11.4-2026061406');
  });

  test('returns null when nothing is newer than installed', async () => {
    const fetchFn = vi.fn(async () =>
      mkRes({ version: '0.11.4', platforms: { [platformKey]: entry } }),
    );
    const r = await resolveNightlyUpdate('0.11.4', platformKey, fetchFn as never);
    expect(r).toBeNull();
  });

  test('rejects when both manifests fail to fetch (a failed check, not "no update")', async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error('network');
    });
    await expect(resolveNightlyUpdate('0.11.4', platformKey, fetchFn as never)).rejects.toThrow(
      'Failed to fetch update manifests',
    );
  });

  test('rejects when both manifests answer with HTTP errors', async () => {
    const fetchFn = vi.fn(async () => ({ ok: false, json: async () => ({}) }));
    await expect(resolveNightlyUpdate('0.11.4', platformKey, fetchFn as never)).rejects.toThrow();
  });

  test('still resolves from the stable manifest when only the nightly fetch fails', async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (url.includes('nightly')) throw new Error('network');
      return mkRes({ version: '0.11.5', platforms: { [platformKey]: entry } });
    });
    const r = await resolveNightlyUpdate('0.11.4', platformKey, fetchFn as never);
    expect(r?.version).toBe('0.11.5');
    expect(r?.endpoint).not.toContain('nightly');
  });
});

// Readest Lite on an e-reader: its start script names the device's package.
describe('checkForAppUpdates on an e-reader', () => {
  const manifest = (version: string, folder: string) => ({
    version,
    platforms: {
      'linux-x86_64-appimage': { url: `https://dl/${folder}/app.AppImage`, signature: 'other' },
      kobo: { url: `https://dl/${folder}/Readest_${version}_beta-kobo.zip`, signature: folder },
    },
  });
  const serve = (stable: unknown, nightly: unknown) =>
    mockTauriFetch.mockImplementation(async (url: string) => ({
      ok: true,
      json: async () => (url.includes('/nightly/') ? nightly : stable),
    }));

  beforeEach(() => {
    window.__READEST_PACKAGE = 'kobo';
    mockOsType.mockReturnValue('linux');
    mockOsArch.mockReturnValue('arm');
  });
  afterEach(() => {
    delete window.__READEST_PACKAGE;
  });

  test('offers the stable package of the device in the page, and no nightly', async () => {
    serve(manifest('1.1.0', 'stable'), manifest('1.1.0-2026122706', 'nightly'));

    expect(await checkForAppUpdates(dummyTranslate, false, 'stable')).toBe(true);

    expect(mockCheck).not.toHaveBeenCalled();
    expect(MockWebviewWindowLastArgs).toEqual([]);
    expect(mockSetUpdaterWindowVisible).toHaveBeenCalledExactlyOnceWith(
      true,
      '1.1.0',
      '1.0.0',
      true,
      expect.objectContaining({
        platformKey: 'kobo',
        url: 'https://dl/stable/Readest_1.1.0_beta-kobo.zip',
        signature: 'stable',
      }),
    );
  });

  test('offers no nightly on the stable channel', async () => {
    serve(manifest('1.0.0', 'stable'), manifest('1.1.0-2026122706', 'nightly'));

    expect(await checkForAppUpdates(dummyTranslate, false, 'stable')).toBe(false);
    expect(mockSetUpdaterWindowVisible).not.toHaveBeenCalled();
  });

  test('offers the nightly on the nightly channel', async () => {
    serve(manifest('1.0.0', 'stable'), manifest('1.1.0-2026122706', 'nightly'));

    expect(await checkForAppUpdates(dummyTranslate, false, 'nightly')).toBe(true);
    expect(mockSetUpdaterWindowVisible.mock.calls[0]![4]).toMatchObject({
      version: '1.1.0-2026122706',
      signature: 'nightly',
    });
  });

  test('offers nothing when a release has no package for the device', async () => {
    window.__READEST_PACKAGE = 'kindle';
    serve(manifest('1.1.0', 'stable'), manifest('1.1.0-2026122706', 'nightly'));

    expect(await checkForAppUpdates(dummyTranslate, false, 'stable')).toBe(false);
  });
});

// Runs the REAL resolver against the local verify harness's own manifest
// builders (scripts/nightly-verify-harness/serve.mjs), so the harness and the
// production decision logic can't drift, and the "what would the app offer"
// decision for each scenario is asserted without the GUI.
describe('resolveNightlyUpdate — harness scenarios', () => {
  const platformKey = 'darwin-aarch64';
  const base = baseVersion();
  const [major, minor, patch] = base.split('.').map(Number) as [number, number, number];
  const mkFetch = (nightly: unknown, stable: unknown) =>
    vi.fn(async (url: string) => ({
      ok: true,
      json: async () => (url.includes('nightly') ? nightly : stable),
    }));

  test('offers the nightly when stable is same-base (Tier 2 detection)', async () => {
    const r = await resolveNightlyUpdate(
      base,
      platformKey,
      mkFetch(buildNightlyManifest(), buildStableManifest()) as never,
    );
    expect(r?.version).toBe(`${base}-2099010100`);
    expect(r?.endpoint).toContain('nightly');
  });

  test('offers stable when stable surpasses the nightly (cross-channel)', async () => {
    const r = await resolveNightlyUpdate(
      base,
      platformKey,
      mkFetch(buildNightlyManifest(), buildStableManifest(true)) as never,
    );
    expect(r?.version).toBe(`${major}.${minor}.${patch + 1}`);
    expect(r?.endpoint).not.toContain('nightly');
  });

  test('offers nothing when already on the harness nightly', async () => {
    const r = await resolveNightlyUpdate(
      `${base}-2099010100`,
      platformKey,
      mkFetch(buildNightlyManifest(), buildStableManifest()) as never,
    );
    expect(r).toBeNull();
  });
});
