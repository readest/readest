// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const publishMock = vi.fn();
vi.mock('@/services/sync/replicaPublish', () => ({
  publishReplicaUpsert: (...args: unknown[]) => publishMock(...args),
}));

let isUnlocked = true;
vi.mock('@/libs/crypto/session', () => ({
  cryptoSession: { isUnlocked: () => isUnlocked },
}));

// Default behavior: the gate "succeeds" by flipping isUnlocked to true
// (mimicking a successful passphrase setup/unlock). Individual tests
// override to simulate cancellation or a missing prompter.
const ensurePassphraseMock = vi.fn(async () => {
  isUnlocked = true;
});
vi.mock('@/services/sync/passphraseGate', () => ({
  ensurePassphraseUnlocked: () => ensurePassphraseMock(),
}));

const managerFlushMock = vi.fn(async () => {});
vi.mock('@/services/sync/replicaSync', () => ({
  getReplicaSync: () => ({ manager: { flush: managerFlushMock } }),
}));

import {
  __resetSettingsSyncForTests,
  applyRemoteSettings,
  flushSettingsPublish,
  initSettingsSync,
  publishConnectionForget,
  publishSettingsIfChanged,
} from '@/services/sync/replicaSettingsSync';
import { useBookDataStore, type BookData } from '@/store/bookDataStore';
import { useReaderStore, type ViewState } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { SystemSettings } from '@/types/settings';
import type { EnvConfigType } from '@/services/environment';
import type { CustomTheme } from '@/styles/themes';

const baseHighlight = {
  customThemes: [],
  customHighlightColors: { yellow: '#ffeb3b' },
  userHighlightColors: [],
  defaultHighlightLabels: {},
  customTtsHighlightColors: [],
};

const makeSettings = (overrides: Partial<SystemSettings> = {}): SystemSettings =>
  ({
    globalReadSettings: { ...baseHighlight },
    kosync: { serverUrl: '', username: '', userkey: '', password: '' },
    readwise: { accessToken: '' },
    hardcover: { accessToken: '' },
    notion: {
      enabled: false,
      accessToken: '',
      databaseId: '',
      lastSyncedAt: 0,
      includeChapterHeading: true,
    },
    webdav: { serverUrl: '', username: '', password: '', rootPath: '/' },
    ...overrides,
  }) as unknown as SystemSettings;

const makeEnvConfig = (): EnvConfigType => ({ getAppService: vi.fn() }) as unknown as EnvConfigType;

/**
 * Opt the current test into credential sync. Most tests in this file
 * exercise the encryption path (gate prompts, hash storage, etc.) which
 * is gated by the 'credentials' meta-toggle — and that toggle defaults
 * OFF. Call this before driving an encrypted-credential scenario.
 */
const enableCredentialsSync = (): void => {
  const current = useSettingsStore.getState().settings;
  useSettingsStore.setState({
    settings: { ...current, syncCategories: { credentials: true } } as never,
  } as never);
};

/**
 * Flip the 'dictionary' sync category for the current test. Dictionary
 * preferences (providerOrder / providerEnabled / webSearches / fontScale)
 * ride the bundled settings row but belong to the user-facing
 * "Dictionaries" toggle, not "App settings" — see issue #5465.
 */
const setDictionarySync = (enabled: boolean): void => {
  const current = useSettingsStore.getState().settings;
  useSettingsStore.setState({
    settings: {
      ...current,
      syncCategories: { ...current?.syncCategories, dictionary: enabled },
    } as never,
  } as never);
};

beforeEach(async () => {
  await __resetSettingsSyncForTests();
  publishMock.mockReset();
  ensurePassphraseMock.mockReset();
  ensurePassphraseMock.mockImplementation(async () => {
    isUnlocked = true;
  });
  isUnlocked = true;
  useSettingsStore.setState({
    settings: makeSettings(),
    setSettings: (s: SystemSettings) => useSettingsStore.setState({ settings: s }),
    saveSettings: vi.fn(),
    applyUILanguage: vi.fn(),
  } as unknown as ReturnType<typeof useSettingsStore.getState>);
});

afterEach(async () => {
  await __resetSettingsSyncForTests();
});

describe('publishSettingsIfChanged', () => {
  test.each([
    'startup',
    'published',
    'remote',
  ] as const)('publishes in-place custom theme changes after a %s snapshot', async (source) => {
    const settings = makeSettings();
    settings.globalReadSettings.customThemes = [];
    await publishSettingsIfChanged(settings);
    if (source === 'startup') {
      await __resetSettingsSyncForTests();
      initSettingsSync(settings);
    } else if (source === 'remote') {
      applyRemoteSettings(makeEnvConfig(), {
        name: 'singleton',
        patch: {
          globalReadSettings: { customThemes: [] },
        } as unknown as Partial<SystemSettings>,
      });
    }
    const current = source === 'remote' ? useSettingsStore.getState().settings : settings;
    await publishSettingsIfChanged(current);
    publishMock.mockClear();

    const theme: CustomTheme = {
      name: 'custom',
      label: 'Custom',
      colors: {
        light: { bg: '#ffffff', fg: '#000000', primary: '#0066cc' },
        dark: { bg: '#000000', fg: '#ffffff', primary: '#0066cc' },
      },
    };
    // saveCustomTheme pushes into the live array, then reuses that settings object.
    current.globalReadSettings.customThemes.push(theme);
    await publishSettingsIfChanged(current);
    expect(publishMock).toHaveBeenCalledTimes(1);
    expect(publishMock.mock.calls[0]![1].patch.globalReadSettings.customThemes).toEqual([theme]);
    publishMock.mockClear();

    theme.colors.dark.bg = '#112233';
    await publishSettingsIfChanged(current);
    expect(publishMock).toHaveBeenCalledTimes(1);
    expect(
      publishMock.mock.calls[0]![1].patch.globalReadSettings.customThemes[0].colors.dark.bg,
    ).toBe('#112233');
    publishMock.mockClear();

    current.globalReadSettings.customThemes.splice(0, 1);
    await publishSettingsIfChanged(current);
    expect(publishMock).toHaveBeenCalledTimes(1);
    expect(publishMock.mock.calls[0]![1].patch.globalReadSettings.customThemes).toEqual([]);
    publishMock.mockClear();

    await publishSettingsIfChanged(current);
    expect(publishMock).not.toHaveBeenCalled();
  });

  test('first call publishes every populated whitelisted field', async () => {
    await publishSettingsIfChanged(makeSettings());
    expect(publishMock).toHaveBeenCalledTimes(1);
    const [kind, record, replicaId] = publishMock.mock.calls[0]!;
    expect(kind).toBe('settings');
    expect(replicaId).toBe('singleton');
    const patch = (record as { patch: Partial<SystemSettings> }).patch;
    expect(patch.globalReadSettings?.customHighlightColors).toEqual(
      baseHighlight.customHighlightColors,
    );
  });

  test('second call with no changes is a no-op', async () => {
    await publishSettingsIfChanged(makeSettings());
    publishMock.mockReset();
    await publishSettingsIfChanged(makeSettings());
    expect(publishMock).not.toHaveBeenCalled();
  });

  test('publishes only changed fields on subsequent calls', async () => {
    await publishSettingsIfChanged(makeSettings());
    publishMock.mockReset();
    const next = makeSettings({
      globalReadSettings: {
        ...baseHighlight,
        userHighlightColors: [{ name: 'mint', color: '#a8e6cf' }],
      } as unknown as SystemSettings['globalReadSettings'],
    });
    await publishSettingsIfChanged(next);
    expect(publishMock).toHaveBeenCalledTimes(1);
    const patch = publishMock.mock.calls[0]![1].patch as Partial<SystemSettings>;
    expect(patch.globalReadSettings?.userHighlightColors).toEqual([
      { name: 'mint', color: '#a8e6cf' },
    ]);
    // Unchanged fields stay out of the diff
    expect(patch.globalReadSettings?.customHighlightColors).toBeUndefined();
    expect(patch.kosync).toBeUndefined();
  });

  test('detects nested changes (kosync.serverUrl)', async () => {
    await publishSettingsIfChanged(makeSettings());
    publishMock.mockReset();
    await publishSettingsIfChanged(
      makeSettings({
        kosync: {
          serverUrl: 'https://kosync.example',
          username: '',
          userkey: '',
          password: '',
        } as SystemSettings['kosync'],
      }),
    );
    expect(publishMock).toHaveBeenCalledTimes(1);
    const patch = publishMock.mock.calls[0]![1].patch as Partial<SystemSettings>;
    expect(patch.kosync?.serverUrl).toBe('https://kosync.example');
  });

  test('does NOT publish dictionarySettings.providerOrder by default (auto-mutation gate)', async () => {
    // providerOrder must only ship cross-device on explicit user
    // actions (drag-drop reorder, dict import, dict delete, web-search
    // add). Auto-mutations from applyRemoteDictionary, softDeleteByContentId,
    // loadCustomDictionaries reconciliation, and ordinary saveSettings
    // calls must NOT republish it — otherwise a fresh device's local
    // append-on-pull or orphan-rescue order would clobber the
    // authoritative cross-device order under per-field LWW.
    await publishSettingsIfChanged(
      makeSettings({
        dictionarySettings: {
          providerOrder: ['imp-new', 'builtin:wiktionary'],
          providerEnabled: { 'imp-new': true, 'builtin:wiktionary': true },
          webSearches: [],
        },
      } as Partial<SystemSettings>),
    );
    expect(publishMock).toHaveBeenCalledTimes(1);
    const patch = publishMock.mock.calls[0]![1].patch as Partial<SystemSettings>;
    // providerOrder excluded — gate closed, no explicit opt-in.
    expect(patch.dictionarySettings?.providerOrder).toBeUndefined();
    // providerEnabled is NOT gated — auto-publishes per usual diff.
    expect(patch.dictionarySettings?.providerEnabled).toBeDefined();
  });

  test('publishes dictionarySettings.providerOrder when markExplicitProviderOrderPublish was called', async () => {
    const { markExplicitProviderOrderPublish } = await import(
      '@/services/sync/replicaSettingsSync'
    );
    markExplicitProviderOrderPublish();
    await publishSettingsIfChanged(
      makeSettings({
        dictionarySettings: {
          providerOrder: ['imp-new', 'builtin:wiktionary'],
          providerEnabled: { 'imp-new': true, 'builtin:wiktionary': true },
          webSearches: [],
        },
      } as Partial<SystemSettings>),
    );
    expect(publishMock).toHaveBeenCalledTimes(1);
    const patch = publishMock.mock.calls[0]![1].patch as Partial<SystemSettings>;
    expect(patch.dictionarySettings?.providerOrder).toEqual(['imp-new', 'builtin:wiktionary']);
  });

  test('explicit-publish opt-in is consumed after one publish (no carryover)', async () => {
    const { markExplicitProviderOrderPublish } = await import(
      '@/services/sync/replicaSettingsSync'
    );
    markExplicitProviderOrderPublish();
    const settings1 = makeSettings({
      dictionarySettings: {
        providerOrder: ['a'],
        providerEnabled: { a: true },
        webSearches: [],
      },
    } as Partial<SystemSettings>);
    await publishSettingsIfChanged(settings1);
    expect(publishMock).toHaveBeenCalledTimes(1);
    publishMock.mockReset();

    // Second publish without re-marking — providerOrder change is gated.
    const settings2 = makeSettings({
      dictionarySettings: {
        providerOrder: ['b', 'a'],
        providerEnabled: { a: true, b: true },
        webSearches: [],
      },
    } as Partial<SystemSettings>);
    await publishSettingsIfChanged(settings2);
    // providerEnabled changed — that publishes. providerOrder is gated.
    expect(publishMock).toHaveBeenCalledTimes(1);
    const patch = publishMock.mock.calls[0]![1].patch as Partial<SystemSettings>;
    expect(patch.dictionarySettings?.providerOrder).toBeUndefined();
    expect(patch.dictionarySettings?.providerEnabled).toEqual({ a: true, b: true });
  });

  test('does NOT publish dictionarySettings when the dictionary category is OFF (issue #5465)', async () => {
    setDictionarySync(false);
    await publishSettingsIfChanged(
      makeSettings({
        dictionarySettings: {
          providerOrder: ['imp-new'],
          providerEnabled: { 'imp-new': true, 'builtin:systemDictionary': false },
          webSearches: [{ id: 'web:y', name: 'Y', urlTemplate: 'https://y/?q=%WORD%' }],
          fontScale: 1.2,
        },
      } as Partial<SystemSettings>),
    );
    expect(publishMock).toHaveBeenCalledTimes(1);
    const patch = publishMock.mock.calls[0]![1].patch as Partial<SystemSettings>;
    expect(patch.dictionarySettings).toBeUndefined();
    // Unrelated whitelisted settings ride the same row and still publish.
    expect(patch.globalReadSettings?.customHighlightColors).toEqual(
      baseHighlight.customHighlightColors,
    );
  });

  test('markExplicitProviderOrderPublish does not override the OFF gate', async () => {
    const { markExplicitProviderOrderPublish } = await import(
      '@/services/sync/replicaSettingsSync'
    );
    setDictionarySync(false);
    markExplicitProviderOrderPublish();
    await publishSettingsIfChanged(
      makeSettings({
        dictionarySettings: {
          providerOrder: ['imp-new', 'builtin:wiktionary'],
          providerEnabled: { 'imp-new': true },
          webSearches: [],
        },
      } as Partial<SystemSettings>),
    );
    expect(publishMock).toHaveBeenCalledTimes(1);
    const patch = publishMock.mock.calls[0]![1].patch as Partial<SystemSettings>;
    expect(patch.dictionarySettings).toBeUndefined();
  });

  test('triggers the passphrase gate when an encrypted field gets meaningful content while locked', async () => {
    enableCredentialsSync();
    isUnlocked = false;
    await publishSettingsIfChanged(
      makeSettings({
        kosync: {
          serverUrl: '',
          username: '',
          userkey: '',
          password: 'hunter2',
        } as SystemSettings['kosync'],
      }),
    );
    expect(ensurePassphraseMock).toHaveBeenCalledTimes(1);
    expect(publishMock).toHaveBeenCalledTimes(1);
  });

  describe('credentials category gate', () => {
    // The 'credentials' meta-toggle defaults OFF. When OFF, the settings
    // publisher must skip every ENCRYPTED_PATH (kosync.username/userkey/
    // password, readwise.accessToken, hardcover.accessToken) entirely:
    // no patch entry, no proactive passphrase prompt, no stored hash.
    // Non-credential plaintext settings still publish normally.
    const setCredentials = async (enabled: boolean | undefined): Promise<void> => {
      const { useSettingsStore } = await import('@/store/settingsStore');
      const map = enabled === undefined ? {} : { credentials: enabled };
      const current = useSettingsStore.getState().settings;
      useSettingsStore.setState({
        settings: { ...current, syncCategories: map } as never,
      } as never);
    };

    test('does NOT trigger the passphrase gate when credentials sync is OFF and a kosync password is set', async () => {
      await setCredentials(undefined); // default OFF
      isUnlocked = false;
      await publishSettingsIfChanged(
        makeSettings({
          kosync: {
            serverUrl: 'https://kosync.example',
            username: 'alice',
            userkey: 'secret-key',
            password: 'hunter2',
          } as SystemSettings['kosync'],
        }),
      );
      expect(ensurePassphraseMock).not.toHaveBeenCalled();
    });

    test('omits all credential paths from the patch when credentials sync is OFF', async () => {
      await setCredentials(undefined);
      isUnlocked = false;
      await publishSettingsIfChanged(
        makeSettings({
          kosync: {
            serverUrl: 'https://kosync.example',
            username: 'alice',
            userkey: 'secret-key',
            password: 'hunter2',
          } as SystemSettings['kosync'],
          readwise: {
            accessToken: 'rw-token',
            enabled: true,
            lastSyncedAt: 0,
          } as SystemSettings['readwise'],
          hardcover: {
            accessToken: 'hc-token',
            enabled: true,
            lastSyncedAt: 0,
          } as SystemSettings['hardcover'],
          notion: {
            enabled: true,
            accessToken: 'notion-token',
            databaseId: 'notion-database-id',
            lastSyncedAt: 0,
            includeChapterHeading: false,
          },
        }),
      );
      // Plaintext kosync.serverUrl still publishes — only the credential
      // sub-fields are gated.
      expect(publishMock).toHaveBeenCalledTimes(1);
      const patch = publishMock.mock.calls[0]![1].patch as Partial<SystemSettings>;
      expect(patch.kosync?.serverUrl).toBe('https://kosync.example');
      expect(patch.kosync?.username).toBeUndefined();
      expect(patch.kosync?.userkey).toBeUndefined();
      expect(patch.kosync?.password).toBeUndefined();
      expect(patch.readwise?.accessToken).toBeUndefined();
      expect(patch.hardcover?.accessToken).toBeUndefined();
      expect(patch.notion?.databaseId).toBe('notion-database-id');
      expect(patch.notion?.accessToken).toBeUndefined();
    });

    test('publishes credential paths normally when credentials sync is ON', async () => {
      await setCredentials(true);
      isUnlocked = true;
      await publishSettingsIfChanged(
        makeSettings({
          kosync: {
            serverUrl: '',
            username: '',
            userkey: '',
            password: 'hunter2',
          } as SystemSettings['kosync'],
          notion: {
            enabled: true,
            accessToken: 'notion-token',
            databaseId: 'notion-database-id',
            lastSyncedAt: 0,
            includeChapterHeading: false,
          },
        }),
      );
      expect(publishMock).toHaveBeenCalledTimes(1);
      const patch = publishMock.mock.calls[0]![1].patch as Partial<SystemSettings>;
      expect(patch.kosync?.password).toBe('hunter2');
      expect(patch.notion?.databaseId).toBe('notion-database-id');
      expect(patch.notion?.accessToken).toBe('notion-token');
    });

    test('omits WebDAV credentials but keeps serverUrl/rootPath when credentials sync is OFF (issue #4810)', async () => {
      await setCredentials(undefined); // default OFF
      isUnlocked = false;
      await publishSettingsIfChanged(
        makeSettings({
          webdav: {
            serverUrl: 'https://dav.example.com',
            username: 'alice',
            password: 'hunter2',
            rootPath: '/Books',
          } as SystemSettings['webdav'],
        }),
      );
      expect(publishMock).toHaveBeenCalledTimes(1);
      const patch = publishMock.mock.calls[0]![1].patch as Partial<SystemSettings>;
      // Plaintext connection metadata still ships.
      expect(patch.webdav?.serverUrl).toBe('https://dav.example.com');
      expect(patch.webdav?.rootPath).toBe('/Books');
      // Credentials are gated off.
      expect(patch.webdav?.username).toBeUndefined();
      expect(patch.webdav?.password).toBeUndefined();
    });

    test('publishes WebDAV credentials when credentials sync is ON (issue #4810)', async () => {
      await setCredentials(true);
      isUnlocked = true;
      await publishSettingsIfChanged(
        makeSettings({
          webdav: {
            serverUrl: 'https://dav.example.com',
            username: 'alice',
            password: 'hunter2',
            rootPath: '/Books',
          } as SystemSettings['webdav'],
        }),
      );
      expect(publishMock).toHaveBeenCalledTimes(1);
      const patch = publishMock.mock.calls[0]![1].patch as Partial<SystemSettings>;
      expect(patch.webdav?.serverUrl).toBe('https://dav.example.com');
      expect(patch.webdav?.username).toBe('alice');
      expect(patch.webdav?.password).toBe('hunter2');
      expect(patch.webdav?.rootPath).toBe('/Books');
    });

    test('omits S3 credentials but keeps endpoint/region/bucket when credentials sync is OFF', async () => {
      await setCredentials(undefined); // default OFF
      isUnlocked = false;
      await publishSettingsIfChanged(
        makeSettings({
          s3: {
            endpoint: 'https://acc.r2.cloudflarestorage.com',
            region: 'auto',
            bucket: 'readest',
            accessKeyId: 'AKIA',
            secretAccessKey: 'shh',
          } as SystemSettings['s3'],
        }),
      );
      expect(publishMock).toHaveBeenCalledTimes(1);
      const patch = publishMock.mock.calls[0]![1].patch as Partial<SystemSettings>;
      // Plaintext connection metadata still ships.
      expect(patch.s3?.endpoint).toBe('https://acc.r2.cloudflarestorage.com');
      expect(patch.s3?.region).toBe('auto');
      expect(patch.s3?.bucket).toBe('readest');
      // Access keys are gated off.
      expect(patch.s3?.accessKeyId).toBeUndefined();
      expect(patch.s3?.secretAccessKey).toBeUndefined();
    });

    test('publishes S3 credentials when credentials sync is ON', async () => {
      await setCredentials(true);
      isUnlocked = true;
      await publishSettingsIfChanged(
        makeSettings({
          s3: {
            endpoint: 'https://acc.r2.cloudflarestorage.com',
            region: 'auto',
            bucket: 'readest',
            accessKeyId: 'AKIA',
            secretAccessKey: 'shh',
          } as SystemSettings['s3'],
        }),
      );
      expect(publishMock).toHaveBeenCalledTimes(1);
      const patch = publishMock.mock.calls[0]![1].patch as Partial<SystemSettings>;
      expect(patch.s3?.endpoint).toBe('https://acc.r2.cloudflarestorage.com');
      expect(patch.s3?.accessKeyId).toBe('AKIA');
      expect(patch.s3?.secretAccessKey).toBe('shh');
    });

    test('skipping all of the only-credential changes is a clean no-op (no empty publish)', async () => {
      await setCredentials(undefined);
      isUnlocked = false;
      // Prime the snapshot so the first publish drains everything.
      await publishSettingsIfChanged(makeSettings());
      publishMock.mockReset();
      ensurePassphraseMock.mockReset();
      // Only encrypted-credential fields change; nothing plaintext does.
      await publishSettingsIfChanged(
        makeSettings({
          readwise: {
            accessToken: 'rw-token',
            enabled: true,
            lastSyncedAt: 0,
          } as SystemSettings['readwise'],
        }),
      );
      // No publish at all — credentials gate dropped the only diff.
      expect(publishMock).not.toHaveBeenCalled();
      expect(ensurePassphraseMock).not.toHaveBeenCalled();
    });
  });

  test('empty encrypted credential is dropped from publish entirely (no gate, no patch)', async () => {
    isUnlocked = false;
    // makeSettings has all kosync credentials as ''. Plaintext changes
    // (highlight palette) trigger the publish; encrypted empty fields
    // should NOT appear in the patch and should NOT trigger the gate.
    await publishSettingsIfChanged(makeSettings());
    expect(ensurePassphraseMock).not.toHaveBeenCalled();
    expect(publishMock).toHaveBeenCalledTimes(1);
    const patch = publishMock.mock.calls[0]![1].patch as Partial<SystemSettings>;
    expect(patch.kosync?.password).toBeUndefined();
    expect(patch.readwise?.accessToken).toBeUndefined();
    expect(patch.hardcover?.accessToken).toBeUndefined();
    expect(patch.notion?.accessToken).toBeUndefined();
  });

  test('initSettingsSync(initialSettings) primes the snapshot so structural disk defaults do not re-push', async () => {
    // Real-world bug: a fresh-install Device B's library boot calls
    // setSettings(disk_default) which fires publishSettingsIfChanged
    // with an empty lastPublishedFields snapshot. Every structural
    // whitelisted field looks "changed from undefined" and gets pushed
    // to the server with a fresh HLC, overwriting the cross-device
    // authoritative values another device set. Disk-priming via
    // initSettingsSync(initialSettings) seeds the snapshot from the
    // just-loaded disk so the same-value first publish skips them.
    //
    // Credential connection metadata (webdav.rootPath, kosync.serverUrl, ...)
    // is push-hash tracked, NOT disk-seeded, so it is intentionally exempt
    // from this priming — that exemption is what lets a configured-but-never-
    // published URL reach the other devices (#5141).
    const diskSettings = makeSettings({
      dictionarySettings: {
        providerOrder: ['builtin:wiktionary', 'builtin:wikipedia'],
        providerEnabled: { 'builtin:wiktionary': true, 'builtin:wikipedia': true },
        webSearches: [],
      },
    } as Partial<SystemSettings>);
    initSettingsSync(diskSettings);

    // The same disk_default replayed (typical library page initLibrary flow).
    await publishSettingsIfChanged(diskSettings);

    // Structural fields primed from disk stay out of the diff — only the
    // hash-tracked connection metadata (if any) may publish.
    const patch = publishMock.mock.calls[0]?.[1].patch as Partial<SystemSettings> | undefined;
    expect(patch?.dictionarySettings?.providerEnabled).toBeUndefined();
    expect(patch?.globalReadSettings).toBeUndefined();
  });

  test('initSettingsSync priming does not block legitimate user changes against the seeded baseline', async () => {
    const diskSettings = makeSettings({
      kosync: {
        serverUrl: '',
        username: '',
        userkey: '',
        password: '',
      } as SystemSettings['kosync'],
    });
    initSettingsSync(diskSettings);

    // User changes kosync.serverUrl after boot — must publish.
    await publishSettingsIfChanged(
      makeSettings({
        kosync: {
          serverUrl: 'https://kosync.example',
          username: '',
          userkey: '',
          password: '',
        } as SystemSettings['kosync'],
      }),
    );
    expect(publishMock).toHaveBeenCalledTimes(1);
    const patch = publishMock.mock.calls[0]![1].patch as Partial<SystemSettings>;
    expect(patch.kosync?.serverUrl).toBe('https://kosync.example');
  });

  test('re-publishes a disk-configured connection URL that was never synced, so it rejoins its credentials (issue #5141)', async () => {
    enableCredentialsSync();
    isUnlocked = true;
    // A device that configured WebDAV before serverUrl entered the sync
    // whitelist (#4810): the URL + credentials are on disk at boot, but were
    // never actually published to the server.
    const disk = makeSettings({
      webdav: {
        serverUrl: 'https://dav.example.com',
        username: 'alice',
        password: 'hunter2',
        rootPath: '/Books',
      } as SystemSettings['webdav'],
    });
    initSettingsSync(disk);

    // Any settings save re-runs the publisher. The credentials (no stored
    // push-hash) publish; the server URL and root path MUST ride along
    // rather than stay stranded on this device.
    await publishSettingsIfChanged(disk);
    expect(publishMock).toHaveBeenCalledTimes(1);
    const patch = publishMock.mock.calls[0]![1].patch as Partial<SystemSettings>;
    expect(patch.webdav?.username).toBe('alice');
    expect(patch.webdav?.password).toBe('hunter2');
    expect(patch.webdav?.serverUrl).toBe('https://dav.example.com');
    expect(patch.webdav?.rootPath).toBe('/Books');
  });

  test('does NOT trigger the gate when only plaintext settings change', async () => {
    isUnlocked = false;
    await publishSettingsIfChanged(
      makeSettings({
        globalReadSettings: {
          ...baseHighlight,
          userHighlightColors: [{ name: 'mint', color: '#a8e6cf' }],
        } as unknown as SystemSettings['globalReadSettings'],
      }),
    );
    expect(ensurePassphraseMock).not.toHaveBeenCalled();
    expect(publishMock).toHaveBeenCalledTimes(1);
  });

  test('user cancels the gate prompt → encrypted hash NOT stored, next save retries', async () => {
    enableCredentialsSync();
    isUnlocked = false;
    ensurePassphraseMock.mockImplementationOnce(async () => {
      throw new Error('user cancelled');
    });
    await publishSettingsIfChanged(
      makeSettings({
        kosync: {
          serverUrl: '',
          username: '',
          userkey: '',
          password: 'hunter2',
        } as SystemSettings['kosync'],
      }),
    );
    // Publish still fires — plaintext fields go through (none new this
    // call) plus the encrypted field whose ciphertext the middleware
    // will drop on the wire.
    expect(publishMock).toHaveBeenCalledTimes(1);
    publishMock.mockReset();

    // Session still locked, same settings. Hash wasn't stored because
    // we never unlocked, so the diff catches kosync.password again.
    await publishSettingsIfChanged(
      makeSettings({
        kosync: {
          serverUrl: '',
          username: '',
          userkey: '',
          password: 'hunter2',
        } as SystemSettings['kosync'],
      }),
    );
    expect(publishMock).toHaveBeenCalledTimes(1);
  });

  test('encrypted-field publish while unlocked records the value (no retry next save)', async () => {
    enableCredentialsSync();
    isUnlocked = true;
    await publishSettingsIfChanged(
      makeSettings({
        kosync: {
          serverUrl: '',
          username: '',
          userkey: '',
          password: 'hunter2',
        } as SystemSettings['kosync'],
      }),
    );
    publishMock.mockReset();
    await publishSettingsIfChanged(
      makeSettings({
        kosync: {
          serverUrl: '',
          username: '',
          userkey: '',
          password: 'hunter2',
        } as SystemSettings['kosync'],
      }),
    );
    expect(publishMock).not.toHaveBeenCalled();
  });
});

describe('applyRemoteSettings', () => {
  // Saved as the book's own, the old CSS kept the new one from the book.
  test('an open book leaves the CSS for all books that another device changed', () => {
    const viewSettings = { userStylesheet: '', lineHeight: 2 };
    const defaults = { userStylesheet: '', lineHeight: 1.4 };
    useReaderStore.setState({
      viewStates: {
        'book-1': { key: 'book-1', isPrimary: true, viewSettings, defaults } as ViewState,
      },
    });
    useBookDataStore.setState({
      booksData: { book: { id: 'book', config: { viewSettings } } as BookData },
    });
    const globalViewSettings = defaults as SystemSettings['globalViewSettings'];
    useSettingsStore.setState({ settings: makeSettings({ globalViewSettings }) });

    applyRemoteSettings(makeEnvConfig(), {
      name: 'singleton',
      patch: { globalViewSettings: { userStylesheet: 'p { color: teal }' } },
    } as unknown as Parameters<typeof applyRemoteSettings>[1]);

    const { config } = useBookDataStore.getState().booksData['book']!;
    expect(config?.viewSettings).toEqual({ lineHeight: 2 });
  });

  test('merges patch into useSettingsStore and persists', () => {
    const env = makeEnvConfig();
    const userColors = [{ name: 'mint', color: '#a8e6cf' }];
    applyRemoteSettings(env, {
      name: 'singleton',
      patch: {
        globalReadSettings: { userHighlightColors: userColors },
      } as unknown as Partial<SystemSettings>,
    });
    const merged = useSettingsStore.getState().settings;
    expect(merged.globalReadSettings.userHighlightColors).toEqual(userColors);
    // Existing globalReadSettings fields preserved by the deep merge.
    expect(merged.globalReadSettings.customHighlightColors).toEqual(
      baseHighlight.customHighlightColors,
    );
    expect(useSettingsStore.getState().saveSettings).toHaveBeenCalledTimes(1);
  });

  test('applying remote does NOT echo the remote field back on the next publish', async () => {
    await publishSettingsIfChanged(useSettingsStore.getState().settings);
    publishMock.mockReset();

    const env = makeEnvConfig();
    const userColors = [{ name: 'mint', color: '#a8e6cf' }];
    applyRemoteSettings(env, {
      name: 'singleton',
      patch: {
        globalReadSettings: { userHighlightColors: userColors },
      } as unknown as Partial<SystemSettings>,
    });
    publishMock.mockReset();

    await publishSettingsIfChanged(useSettingsStore.getState().settings);
    expect(publishMock).not.toHaveBeenCalled();
  });

  test('deep-merges webdav credentials without clobbering local per-device fields (issue #4810)', () => {
    const env = makeEnvConfig();
    useSettingsStore.setState({
      ...useSettingsStore.getState(),
      settings: makeSettings({
        webdav: {
          enabled: true,
          serverUrl: 'https://old.example.com',
          username: 'old',
          password: 'old-pass',
          rootPath: '/Old',
          deviceId: 'this-device',
          lastSyncedAt: 999,
          syncBooks: true,
        } as unknown as SystemSettings['webdav'],
      }),
    });
    applyRemoteSettings(env, {
      name: 'singleton',
      patch: {
        webdav: {
          serverUrl: 'https://dav.example.com',
          username: 'alice',
          password: 'hunter2',
          rootPath: '/Books',
        },
      } as unknown as Partial<SystemSettings>,
    });
    const merged = useSettingsStore.getState().settings.webdav;
    // Synced connection fields are applied.
    expect(merged.serverUrl).toBe('https://dav.example.com');
    expect(merged.username).toBe('alice');
    expect(merged.password).toBe('hunter2');
    expect(merged.rootPath).toBe('/Books');
    // Per-device fields the remote patch omits must survive the merge.
    expect(merged.enabled).toBe(true);
    expect(merged.deviceId).toBe('this-device');
    expect(merged.lastSyncedAt).toBe(999);
    expect(merged.syncBooks).toBe(true);
  });

  test('deep-merges Notion credentials without clobbering local sync state', () => {
    const env = makeEnvConfig();
    useSettingsStore.setState({
      ...useSettingsStore.getState(),
      settings: makeSettings({
        notion: {
          enabled: true,
          accessToken: 'old-token',
          databaseId: 'old-database',
          lastSyncedAt: 999,
          includeChapterHeading: false,
        },
      }),
    });

    applyRemoteSettings(env, {
      name: 'singleton',
      patch: {
        notion: {
          accessToken: 'new-token',
          databaseId: 'new-database',
        },
      } as unknown as Partial<SystemSettings>,
    });

    const merged = useSettingsStore.getState().settings.notion;
    expect(merged.accessToken).toBe('new-token');
    expect(merged.databaseId).toBe('new-database');
    expect(merged.enabled).toBe(true);
    expect(merged.lastSyncedAt).toBe(999);
    expect(merged.includeChapterHeading).toBe(false);
  });

  test('deep-merges S3 credentials without clobbering local per-device fields', () => {
    const env = makeEnvConfig();
    useSettingsStore.setState({
      ...useSettingsStore.getState(),
      settings: makeSettings({
        s3: {
          enabled: true,
          endpoint: 'https://old.r2.cloudflarestorage.com',
          region: 'auto',
          bucket: 'old-bucket',
          accessKeyId: 'OLD',
          secretAccessKey: 'old-secret',
          deviceId: 'this-device',
          lastSyncedAt: 999,
          providerSelectedAt: 111,
          syncBooks: true,
        } as unknown as SystemSettings['s3'],
      }),
    });
    applyRemoteSettings(env, {
      name: 'singleton',
      patch: {
        s3: {
          endpoint: 'https://acc.r2.cloudflarestorage.com',
          region: 'auto',
          bucket: 'readest',
          accessKeyId: 'AKIA',
          secretAccessKey: 'shh',
        },
      } as unknown as Partial<SystemSettings>,
    });
    const merged = useSettingsStore.getState().settings.s3;
    // Synced connection fields are applied.
    expect(merged.endpoint).toBe('https://acc.r2.cloudflarestorage.com');
    expect(merged.bucket).toBe('readest');
    expect(merged.accessKeyId).toBe('AKIA');
    expect(merged.secretAccessKey).toBe('shh');
    // Per-device fields the remote patch omits must survive the merge.
    expect(merged.enabled).toBe(true);
    expect(merged.deviceId).toBe('this-device');
    expect(merged.lastSyncedAt).toBe(999);
    expect(merged.providerSelectedAt).toBe(111);
    expect(merged.syncBooks).toBe(true);
  });

  test('empty patch is a no-op', () => {
    const env = makeEnvConfig();
    const before = useSettingsStore.getState().settings;
    applyRemoteSettings(env, { name: 'singleton', patch: {} });
    expect(useSettingsStore.getState().settings).toBe(before);
    expect(useSettingsStore.getState().saveSettings).not.toHaveBeenCalled();
  });

  test('propagates dictionarySettings into useCustomDictionaryStore mirror', async () => {
    const { useCustomDictionaryStore } = await import('@/store/customDictionaryStore');
    useCustomDictionaryStore.setState({
      ...useCustomDictionaryStore.getState(),
      settings: {
        providerOrder: ['local-x'],
        providerEnabled: { 'local-x': true },
        defaultProviderId: 'local-x',
        webSearches: [],
      },
    });
    const env = makeEnvConfig();
    applyRemoteSettings(env, {
      name: 'singleton',
      patch: {
        dictionarySettings: {
          providerOrder: ['remote-y'],
          providerEnabled: { 'remote-y': true },
          webSearches: [{ id: 'web:remote-y', name: 'Y', urlTemplate: 'https://y/?q=%WORD%' }],
        },
      } as unknown as Partial<SystemSettings>,
    });
    const dictMirror = useCustomDictionaryStore.getState().settings;
    expect(dictMirror.providerOrder).toEqual(['remote-y']);
    expect(dictMirror.providerEnabled).toEqual({ 'remote-y': true });
    expect(dictMirror.webSearches).toEqual([
      { id: 'web:remote-y', name: 'Y', urlTemplate: 'https://y/?q=%WORD%' },
    ]);
    expect(dictMirror.defaultProviderId).toBe('local-x');
  });

  test('does NOT apply remote dictionarySettings when the dictionary category is OFF (issue #5465)', async () => {
    const { useCustomDictionaryStore } = await import('@/store/customDictionaryStore');
    const localDict = {
      providerOrder: ['local-x'],
      providerEnabled: { 'local-x': true },
      defaultProviderId: 'local-x',
      webSearches: [],
    };
    useSettingsStore.setState({
      ...useSettingsStore.getState(),
      settings: makeSettings({ dictionarySettings: localDict } as Partial<SystemSettings>),
    });
    setDictionarySync(false);
    useCustomDictionaryStore.setState({
      ...useCustomDictionaryStore.getState(),
      settings: { ...localDict },
    });

    applyRemoteSettings(makeEnvConfig(), {
      name: 'singleton',
      patch: {
        dictionarySettings: {
          providerOrder: ['remote-y'],
          providerEnabled: { 'remote-y': true },
          webSearches: [{ id: 'web:remote-y', name: 'Y', urlTemplate: 'https://y/?q=%WORD%' }],
        },
        globalReadSettings: { userHighlightColors: [{ name: 'mint', color: '#a8e6cf' }] },
      } as unknown as Partial<SystemSettings>,
    });

    const merged = useSettingsStore.getState().settings;
    expect(merged.dictionarySettings.providerOrder).toEqual(['local-x']);
    expect(merged.dictionarySettings.providerEnabled).toEqual({ 'local-x': true });
    expect(merged.dictionarySettings.webSearches).toEqual([]);
    // Non-dictionary fields on the same row still apply.
    expect(merged.globalReadSettings.userHighlightColors).toEqual([
      { name: 'mint', color: '#a8e6cf' },
    ]);
    // The dictionary panel / reader popup mirror stays on the local values.
    expect(useCustomDictionaryStore.getState().settings.providerOrder).toEqual(['local-x']);
  });

  test('a dictionary-only remote patch is a no-op when the category is OFF', () => {
    useSettingsStore.setState({
      ...useSettingsStore.getState(),
      settings: makeSettings({
        dictionarySettings: {
          providerOrder: ['local-x'],
          providerEnabled: { 'local-x': true },
          webSearches: [],
        },
      } as Partial<SystemSettings>),
    });
    setDictionarySync(false);
    const before = useSettingsStore.getState().settings;
    applyRemoteSettings(makeEnvConfig(), {
      name: 'singleton',
      patch: {
        dictionarySettings: {
          providerOrder: ['remote-y'],
          providerEnabled: { 'remote-y': true },
          webSearches: [],
        },
      } as unknown as Partial<SystemSettings>,
    });
    expect(useSettingsStore.getState().settings).toBe(before);
    expect(useSettingsStore.getState().saveSettings).not.toHaveBeenCalled();
  });

  test('deep-merges dictionarySettings without clobbering local fields', () => {
    const env = makeEnvConfig();
    useSettingsStore.setState({
      ...useSettingsStore.getState(),
      settings: makeSettings({
        dictionarySettings: {
          providerOrder: ['local-x'],
          providerEnabled: { 'local-x': true },
          defaultProviderId: 'local-x',
          webSearches: [],
        },
      } as Partial<SystemSettings>),
    });
    applyRemoteSettings(env, {
      name: 'singleton',
      patch: {
        dictionarySettings: {
          providerOrder: ['remote-y'],
          providerEnabled: { 'remote-y': true },
          // defaultProviderId omitted — must NOT be cleared by the merge.
          webSearches: [{ id: 'web:remote-y', name: 'Y', urlTemplate: 'https://y/?q=%WORD%' }],
        },
      } as unknown as Partial<SystemSettings>,
    });
    const merged = useSettingsStore.getState().settings.dictionarySettings;
    expect(merged.providerOrder).toEqual(['remote-y']);
    expect(merged.providerEnabled).toEqual({ 'remote-y': true });
    expect(merged.webSearches).toEqual([
      { id: 'web:remote-y', name: 'Y', urlTemplate: 'https://y/?q=%WORD%' },
    ]);
    // defaultProviderId is per-device — preserved by the deep-merge even
    // when the remote patch omits it.
    expect(merged.defaultProviderId).toBe('local-x');
  });
});

describe('Forget a WebDAV / S3 connection (#7799)', () => {
  // The saved connection, and what the Integrations page's Forget resets it to.
  const connections = {
    webdav: {
      saved: {
        serverUrl: 'https://dav.example.com',
        username: 'alice',
        password: 'hunter2',
        rootPath: '/Books',
      },
      forgotten: { serverUrl: '', username: '', password: '', rootPath: '/' },
    },
    s3: {
      saved: {
        endpoint: 'https://s3.example.com',
        region: 'eu-west-1',
        bucket: 'books',
        accessKeyId: 'AKID',
        secretAccessKey: 'SECRET',
      },
      forgotten: { endpoint: '', region: 'auto', bucket: '', accessKeyId: '', secretAccessKey: '' },
    },
  } as const;
  const kinds = ['webdav', 's3'] as const;
  type Kind = (typeof kinds)[number];

  const withConnection = (kind: Kind, values: object, enabled = false): SystemSettings =>
    makeSettings({ [kind]: { enabled, ...values } } as Partial<SystemSettings>);

  const flushHashWrites = () => new Promise((resolve) => setTimeout(resolve, 0));

  beforeEach(() => {
    enableCredentialsSync();
  });

  const clearedLogin = {
    webdav: ['webdav.username', 'webdav.password'],
    s3: ['s3.accessKeyId', 's3.secretAccessKey'],
  };

  // What the Integrations page does: write the cleared connection, then publish it.
  const forget = async (kind: Kind, credentials = true) => {
    useSettingsStore.setState({
      ...useSettingsStore.getState(),
      settings: withConnection(kind, connections[kind].forgotten),
    });
    if (credentials) enableCredentialsSync();
    await publishConnectionForget(kind);
  };

  test.each(kinds)('Forget publishes the cleared %s connection, login included', async (kind) => {
    await publishSettingsIfChanged(withConnection(kind, connections[kind].saved));
    publishMock.mockClear();

    await forget(kind);

    expect(publishMock).toHaveBeenCalledTimes(1);
    const [, record, , , cleared] = publishMock.mock.calls[0]!;
    expect(record.patch[kind]).toEqual(connections[kind].forgotten);
    expect(cleared).toEqual(clearedLogin[kind]);

    // Recorded as published: the next save does not send it again.
    publishMock.mockClear();
    await publishSettingsIfChanged(useSettingsStore.getState().settings);
    expect(publishMock).not.toHaveBeenCalled();
  });

  test('Forget clears the login with credentials sync off and the session locked, without a passphrase prompt', async () => {
    isUnlocked = false;

    await forget('webdav', false);

    expect(ensurePassphraseMock).not.toHaveBeenCalled();
    expect(publishMock.mock.calls[0]![4]).toEqual(clearedLogin.webdav);
  });

  test('Forget waits for a publish pass already in flight, so the cleared values are stamped last', async () => {
    await publishSettingsIfChanged(withConnection('webdav', connections.webdav.saved));
    publishMock.mockClear();

    // A new password still on its way out when Forget is pressed.
    const inFlight = publishSettingsIfChanged(
      withConnection('webdav', { ...connections.webdav.saved, password: 'new-pass' }),
    );
    await forget('webdav');
    await inFlight;

    const webdavPatches = publishMock.mock.calls.map(([, record]) => record.patch.webdav);
    expect(webdavPatches[0]).toMatchObject({ password: 'new-pass' });
    expect(webdavPatches.at(-1)).toEqual(connections.webdav.forgotten);
  });

  test('Forget uploads the reset it saved, and a Connect saved while it waited publishes after it', async () => {
    await publishSettingsIfChanged(withConnection('webdav', connections.webdav.saved));
    publishMock.mockClear();
    useSettingsStore.setState({
      ...useSettingsStore.getState(),
      settings: withConnection('webdav', connections.webdav.forgotten),
    });
    enableCredentialsSync();

    const forgetting = publishConnectionForget('webdav');
    // Another server connected before the Forget's upload went out.
    const other = {
      serverUrl: 'https://other.example.com',
      username: 'bob',
      password: 'pw2',
      rootPath: '/Other',
    };
    useSettingsStore.setState({
      ...useSettingsStore.getState(),
      settings: withConnection('webdav', other, true),
    });
    enableCredentialsSync();
    await forgetting;

    await vi.waitFor(() => expect(publishMock).toHaveBeenCalledTimes(2));
    const [forgot, connected] = publishMock.mock.calls.map(([, record]) => record.patch.webdav);
    expect(forgot).toEqual(connections.webdav.forgotten);
    expect(connected).toMatchObject(other);
  });

  test('the reset between specs lets a pass still uploading finish first, so the next spec starts clean (#7845)', async () => {
    let release = () => {};
    publishMock.mockImplementationOnce(() => new Promise<void>((resolve) => (release = resolve)));
    const saved = withConnection('webdav', connections.webdav.saved);
    const uploading = publishSettingsIfChanged(saved);
    await vi.waitFor(() => expect(publishMock).toHaveBeenCalledTimes(1));

    const resetting = __resetSettingsSyncForTests();
    release();
    await Promise.all([uploading, resetting]);

    // Nothing the pass stamped survives the reset, so the connection publishes again.
    publishMock.mockClear();
    await publishSettingsIfChanged(saved);
    expect(publishMock.mock.calls[0]?.[1].patch.webdav).toMatchObject(connections.webdav.saved);
  });

  test.each(kinds)('a %s field cleared without Forget still stays local', async (kind) => {
    await publishSettingsIfChanged(withConnection(kind, connections[kind].saved));
    publishMock.mockClear();

    await publishSettingsIfChanged(withConnection(kind, connections[kind].forgotten));

    // Only the non-empty defaults (rootPath '/', region 'auto') diff and ship.
    const shipped = publishMock.mock.calls[0]?.[1].patch[kind] ?? {};
    expect(Object.values(shipped)).not.toContain('');
  });

  test('a Forget leaves no lasting permission to publish cleared fields', async () => {
    await forget('webdav');
    // Reconnect, then clear the fields some other way than Forget.
    await publishSettingsIfChanged(withConnection('webdav', connections.webdav.saved));
    publishMock.mockClear();

    await publishSettingsIfChanged(withConnection('webdav', connections.webdav.forgotten));

    const shipped = publishMock.mock.calls[0]?.[1].patch.webdav ?? {};
    expect(Object.values(shipped)).not.toContain('');
  });

  test.each(
    kinds,
  )('a device still connected to %s keeps its copy when another device forgets it', async (kind) => {
    const connected = withConnection(kind, connections[kind].saved, true);
    useSettingsStore.setState({ ...useSettingsStore.getState(), settings: connected });
    enableCredentialsSync();
    await publishSettingsIfChanged(useSettingsStore.getState().settings);
    publishMock.mockClear();

    applyRemoteSettings(makeEnvConfig(), {
      name: 'singleton',
      patch: { [kind]: connections[kind].forgotten } as Partial<SystemSettings>,
    });
    await flushHashWrites();

    expect(useSettingsStore.getState().settings[kind]).toMatchObject(connections[kind].saved);
    // Its copy is not mistaken for a new value and uploaded again.
    await publishSettingsIfChanged(useSettingsStore.getState().settings);
    expect(publishMock).not.toHaveBeenCalled();
  });

  test.each(kinds)('a device not connected to %s drops the forgotten connection', async (kind) => {
    const disconnected = withConnection(kind, connections[kind].saved, false);
    useSettingsStore.setState({ ...useSettingsStore.getState(), settings: disconnected });

    applyRemoteSettings(makeEnvConfig(), {
      name: 'singleton',
      patch: { [kind]: connections[kind].forgotten } as Partial<SystemSettings>,
    });

    expect(useSettingsStore.getState().settings[kind]).toMatchObject(connections[kind].forgotten);
  });
});

describe('flushSettingsPublish', () => {
  test('pushes a settings change still being published, for a caller about to reload', async () => {
    await publishSettingsIfChanged(makeSettings());
    const order: string[] = [];
    let releasePublish!: () => void;
    const publishHeld = new Promise<void>((resolve) => (releasePublish = resolve));
    publishMock.mockImplementation(async () => {
      await publishHeld;
      order.push('queued');
    });
    managerFlushMock.mockImplementation(async () => {
      order.push('pushed');
    });
    const next = makeSettings({
      globalReadSettings: {
        ...baseHighlight,
        userHighlightColors: [{ name: 'mint', color: '#a8e6cf' }],
      } as unknown as SystemSettings['globalReadSettings'],
    });
    void publishSettingsIfChanged(next);
    const flushed = flushSettingsPublish();
    setTimeout(releasePublish, 10);
    await flushed;
    expect(order).toEqual(['queued', 'pushed']);
  });
});
