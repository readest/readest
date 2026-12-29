// @vitest-environment happy-dom
import { journalBookshelfOperation } from '@/services/bookshelves/journal';
import { describe, it, expect } from 'vitest';
import {
  BACKUP_SETTINGS_BLACKLIST,
  BACKUP_SETTINGS_CREDENTIAL_FIELDS,
  sanitizeSettingsForBackup,
  mergeRestoredSettings,
} from '@/services/backupService';
import { createBookshelf } from '@/services/bookshelves/definitions';
import { readBookshelves } from '@/services/bookshelves/state';
import { hlcPack } from '@/libs/crdt';
import {
  DEFAULT_BOOKORBIT_SETTINGS,
  DEFAULT_GRIMMORY_SETTINGS,
  DEFAULT_S3_SETTINGS,
} from '@/services/constants';
import { SystemSettings } from '@/types/settings';

/**
 * Tests for global-settings backup support (issue #4098):
 * - sanitizeSettingsForBackup strips device-specific / sync-bookkeeping
 *   fields and (by default) credentials before writing settings.json.
 * - mergeRestoredSettings deep-merges a restored snapshot onto the
 *   current device settings, preserving stripped fields.
 */

/** Read an arbitrary (possibly stripped) field as a plain record. */
const rec = (value: unknown): Record<string, unknown> => value as Record<string, unknown>;

function makeSettings(overrides: Partial<SystemSettings> = {}): SystemSettings {
  return {
    version: 5,
    migrationVersion: 3,
    localBooksDir: '/Users/me/Books',
    customRootDir: '/Users/me/readest',
    externalLibraryFolders: ['/Users/me/Duokan', '/Users/me/Calibre'],
    fontFolders: ['/Users/me/Fonts'],
    keepLogin: true,
    screenBrightness: 0.7,
    autoScreenBrightness: false,
    lastOpenBooks: ['book-1', 'book-2'],
    savedBookCoverForLockScreen: 'cover',
    savedBookCoverForLockScreenPath: '/Users/me/cover.png',
    libraryViewMode: 'grid',
    librarySortBy: 'title',
    libraryColumns: 4,
    replicaDeviceId: 'device-uuid-aaa',
    deviceAnchor: 'device-anchor-aaa',
    lastSyncedAtBooks: 1234,
    lastSyncedAtConfigs: 1235,
    lastSyncedAtNotes: 1236,
    lastSyncedAtReplicas: { book: 'hlc-1' },
    opdsCatalogs: [
      {
        id: 'cat-1',
        title: 'Cat',
        url: 'https://example.com/opds',
        username: 'opds-user',
        password: 'opds-pass',
        customHeaders: { 'CF-Access-Client-Secret': 'opds-header-secret' },
      },
    ],
    customTranslators: [
      {
        id: 'tr-1',
        type: 'openai-compatible',
        name: 'My LLM',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'tr-secret',
        customHeaders: { 'X-Secret': 'tr-header' },
        addedAt: 1,
        updatedAt: 1,
      },
    ],
    customTTSServices: [
      {
        id: 'tts-1',
        name: 'My TTS',
        baseUrl: 'https://tts.example.com/v1',
        apiKey: 'tts-secret',
        customHeaders: { 'X-Secret': 'tts-header' },
        model: 'tts-1',
        addedAt: 1,
        updatedAt: 1,
      },
    ],
    kosync: {
      enabled: true,
      serverUrl: 'https://kosync.example',
      username: 'kuser',
      userkey: 'kkey',
      password: 'kpass',
      deviceId: 'kosync-device-id',
      deviceName: 'My Phone',
      checksumMethod: 'binary',
      strategy: 'prompt',
    },
    webdav: {
      enabled: true,
      serverUrl: 'https://dav.example',
      username: 'wuser',
      password: 'wpass',
      rootPath: '/',
      deviceId: 'webdav-device-id',
      lastSyncedAt: 666,
    },
    readwise: { enabled: true, accessToken: 'rw-token', lastSyncedAt: 999 },
    hardcover: { enabled: false, accessToken: 'hc-token', lastSyncedAt: 888 },
    notion: {
      enabled: true,
      accessToken: 'notion-token',
      databaseId: 'notion-database-id',
      lastSyncedAt: 777,
      includeChapterHeading: false,
    },
    googleDrive: {
      enabled: true,
      accountLabel: 'me@gmail.com',
      strategy: 'silent',
      deviceId: 'gdrive-device-id',
      lastSyncedAt: 777,
    },
    aiSettings: {
      enabled: true,
      provider: 'ollama',
      ollamaBaseUrl: 'http://localhost',
      aiGatewayApiKey: 'ai-secret-key',
      openrouterApiKey: 'or-secret-key',
      openrouterBaseUrl: 'https://openrouter.ai/api/v1',
    },
    globalReadSettings: {
      sideBarWidth: '20%',
      customThemes: [{ name: 'mytheme' }],
    },
    globalViewSettings: {
      userStylesheet: 'body { color: red }',
      uiLanguage: 'en',
    },
    ...overrides,
  } as unknown as SystemSettings;
}

it('exports local shelves independently of the originating device journal', () => {
  const shelf = createBookshelf('Anonymous backup');
  const t = hlcPack(100, 0, 'device');
  const row = {
    user_id: '',
    kind: 'bookshelf',
    replica_id: shelf.id,
    fields_jsonb: { definition: { v: shelf, t, s: 'device' } },
    updated_at_ts: t,
    deleted_at_ts: null,
    manifest_jsonb: null,
    reincarnation: null,
    schema_version: 1,
    localOnly: true as const,
  };
  journalBookshelfOperation(row);
  const settings = makeSettings({ bookshelves: { rows: { [shelf.id]: row } } });
  const backup = sanitizeSettingsForBackup(settings);
  localStorage.clear();
  expect(readBookshelves(backup).some((s) => s.id === shelf.id)).toBe(true);
  expect(settings.bookshelves?.rows[shelf.id]?.localOnly).toBe(true);
});

describe('sanitizeSettingsForBackup - blacklist', () => {
  it('strips device-specific filesystem paths', () => {
    const out = rec(sanitizeSettingsForBackup(makeSettings()));
    expect(out['localBooksDir']).toBeUndefined();
    expect(out['customRootDir']).toBeUndefined();
    expect(out['externalLibraryFolders']).toBeUndefined();
    expect(out['fontFolders']).toBeUndefined();
    expect(out['savedBookCoverForLockScreenPath']).toBeUndefined();
  });

  it("leaves out the groups of this device's watched folders, and keeps them on restore", () => {
    const here = { '/Users/me/Books': { 'Books/SciFi': 'Books/Space' } };
    const elsewhere = { 'C:\\Books': { Books: 'Library' } };
    const current = makeSettings({ autoImportFolderGroups: here });
    expect(rec(sanitizeSettingsForBackup(current))['autoImportFolderGroups']).toBeUndefined();
    const restored = mergeRestoredSettings(
      current,
      makeSettings({ autoImportFolderGroups: elsewhere }),
    );
    expect(restored.autoImportFolderGroups).toEqual(here);
  });

  it('strips the per-device Obsidian vault settings', () => {
    const out = rec(
      sanitizeSettingsForBackup(
        makeSettings({ obsidian: { enabled: true, folder: '/Users/me/Vault/Readest' } }),
      ),
    );
    expect(out['obsidian']).toBeUndefined();
  });

  it('strips per-device identity fields', () => {
    const out = rec(sanitizeSettingsForBackup(makeSettings()));
    expect(out['replicaDeviceId']).toBeUndefined();
    expect(out['deviceAnchor']).toBeUndefined();
    expect(rec(out['kosync'])['deviceId']).toBeUndefined();
    expect(rec(out['googleDrive'])['deviceId']).toBeUndefined();
    // Non-identity Drive settings still travel with the backup.
    expect(rec(out['googleDrive'])['strategy']).toBe('silent');
    // WebDAV device identity and cursor stay on the device; restoring
    // them onto a second device would duplicate WebDAV sync identity.
    expect(rec(out['webdav'])['deviceId']).toBeUndefined();
    expect(rec(out['webdav'])['lastSyncedAt']).toBeUndefined();
    // The server travels with its sign-in, when the backup has them.
    const full = sanitizeSettingsForBackup(makeSettings(), { includeCredentials: true });
    expect(rec(full.webdav)['deviceId']).toBeUndefined();
    expect(rec(full.webdav)['serverUrl']).toBe('https://dav.example');
  });

  it('strips sync cursors', () => {
    const out = rec(sanitizeSettingsForBackup(makeSettings()));
    expect(out['lastSyncedAtBooks']).toBeUndefined();
    expect(out['lastSyncedAtConfigs']).toBeUndefined();
    expect(out['lastSyncedAtNotes']).toBeUndefined();
    expect(out['lastSyncedAtReplicas']).toBeUndefined();
    expect(rec(out['readwise'])['lastSyncedAt']).toBeUndefined();
    expect(rec(out['hardcover'])['lastSyncedAt']).toBeUndefined();
    expect(rec(out['notion'])['lastSyncedAt']).toBeUndefined();
    expect(rec(out['googleDrive'])['lastSyncedAt']).toBeUndefined();
  });

  it('strips readestCloud.disabledAt but keeps readestCloud.enabled', () => {
    // disabledAt is device-local: it records when THIS device stopped
    // writing native sync rows, and anchors the mixed-fleet probe. A value
    // restored from another device's backup would corrupt that probe.
    // enabled must survive restore, matching the other providers' `enabled`
    // flags (see issue #5062).
    const out = sanitizeSettingsForBackup(
      makeSettings({ readestCloud: { enabled: false, disabledAt: 1234 } }),
    );
    expect(out.readestCloud?.disabledAt).toBeUndefined();
    expect(out.readestCloud?.enabled).toBe(false);
  });

  it('strips transient runtime state', () => {
    const out = rec(sanitizeSettingsForBackup(makeSettings()));
    expect(out['lastOpenBooks']).toBeUndefined();
    expect(out['screenBrightness']).toBeUndefined();
  });

  it('strips schema versioning fields', () => {
    const out = rec(sanitizeSettingsForBackup(makeSettings()));
    expect(out['version']).toBeUndefined();
    expect(out['migrationVersion']).toBeUndefined();
  });

  it('keeps preferences, layout and customization fields', () => {
    const out = sanitizeSettingsForBackup(makeSettings());
    expect(out.keepLogin).toBe(true);
    expect(out.libraryViewMode).toBe('grid');
    expect(out.libraryColumns).toBe(4);
    expect(out.kosync.strategy).toBe('prompt');
    expect(out.kosync.deviceName).toBe('My Phone');
    expect(out.globalReadSettings.customThemes).toEqual([{ name: 'mytheme' }]);
    expect(out.globalViewSettings.userStylesheet).toBe('body { color: red }');
  });

  it('does not mutate the input settings', () => {
    const input = makeSettings();
    const snapshot = JSON.stringify(input);
    sanitizeSettingsForBackup(input);
    expect(JSON.stringify(input)).toBe(snapshot);
  });

  it('every blacklisted path is a string', () => {
    expect(BACKUP_SETTINGS_BLACKLIST.every((p) => typeof p === 'string')).toBe(true);
  });

  it('blacklists icloud device-local fields', () => {
    expect(BACKUP_SETTINGS_BLACKLIST).toContain('icloud.deviceId');
    expect(BACKUP_SETTINGS_BLACKLIST).toContain('icloud.lastSyncedAt');
    expect(BACKUP_SETTINGS_BLACKLIST).toContain('icloud.providerSelectedAt');
  });

  it('leaves out whether Google Drive, OneDrive and Dropbox are signed in, credentials or not', () => {
    // Their sign-in stays in this device's keychain (or the web tab), never in a backup.
    const signedIn = { enabled: true, accountLabel: 'reader@example.com', syncBooks: false };
    const settings = makeSettings({
      googleDrive: signedIn,
      onedrive: signedIn,
      dropbox: signedIn,
    } as unknown as Partial<SystemSettings>);
    for (const includeCredentials of [false, true]) {
      const out = sanitizeSettingsForBackup(settings, { includeCredentials });
      for (const key of ['googleDrive', 'onedrive', 'dropbox'] as const) {
        expect(out[key]).toEqual({ syncBooks: false });
      }
    }
  });

  it('blacklists dropbox device-local fields', () => {
    expect(BACKUP_SETTINGS_BLACKLIST).toContain('dropbox.deviceId');
    expect(BACKUP_SETTINGS_BLACKLIST).toContain('dropbox.lastSyncedAt');
    expect(BACKUP_SETTINGS_BLACKLIST).toContain('dropbox.providerSelectedAt');
  });
});

describe('sanitizeSettingsForBackup - credentials', () => {
  it('strips credentials by default', () => {
    const out = sanitizeSettingsForBackup(makeSettings());
    expect(rec(out.kosync)['username']).toBeUndefined();
    expect(rec(out.kosync)['userkey']).toBeUndefined();
    expect(rec(out.kosync)['password']).toBeUndefined();
    expect(rec(out.readwise)['accessToken']).toBeUndefined();
    expect(rec(out.hardcover)['accessToken']).toBeUndefined();
    expect(rec(out.notion)['accessToken']).toBeUndefined();
    expect(rec(out.aiSettings)['aiGatewayApiKey']).toBeUndefined();
    expect(rec(out.aiSettings)['openrouterApiKey']).toBeUndefined();
    // non-credential aiSettings fields survive
    expect(rec(out.aiSettings)['ollamaBaseUrl']).toBe('http://localhost');
    expect(out.opdsCatalogs[0]!.username).toBeUndefined();
    expect(out.opdsCatalogs[0]!.password).toBeUndefined();
    expect(out.customTranslators![0]!.apiKey).toBeUndefined();
    expect(out.customTranslators![0]!.customHeaders).toBeUndefined();
    expect(out.customTranslators![0]!.baseUrl).toBe('https://api.example.com/v1');
    expect(out.customTTSServices![0]!.apiKey).toBeUndefined();
    expect(out.customTTSServices![0]!.customHeaders).toBeUndefined();
    expect(out.customTTSServices![0]!.baseUrl).toBe('https://tts.example.com/v1');
  });

  it('strips Grimmory custom headers, which can hold access secrets', () => {
    const settings = makeSettings();
    const out = sanitizeSettingsForBackup({
      ...settings,
      grimmory: {
        ...settings.grimmory,
        serverUrl: 'https://grimmory.example',
        password: 'gpass',
        customHeaders: { 'CF-Access-Client-Secret': 'secret' },
      },
    });
    expect(rec(out.grimmory)['password']).toBeUndefined();
    expect(rec(out.grimmory)['customHeaders']).toBeUndefined();
  });

  it('leaves out a Grimmory OIDC sign-in, whose tokens stay in the keychain', () => {
    const oidc = { serverUrl: 'https://grimmory.device', username: 'me' };
    const device = makeSettings({
      grimmory: { ...DEFAULT_GRIMMORY_SETTINGS, enabled: true, oidc },
    });
    const backup = sanitizeSettingsForBackup(device, { includeCredentials: true });
    expect(rec(backup.grimmory)['oidc']).toBeUndefined();
    // Restored on this device the sign-in is still there, on another it can't be.
    expect(mergeRestoredSettings(device, backup).grimmory).toMatchObject({ enabled: true, oidc });
    const fresh = makeSettings({ grimmory: DEFAULT_GRIMMORY_SETTINGS });
    const other = mergeRestoredSettings(fresh, backup);
    expect(other.grimmory.oidc).toBeUndefined();
    expect(other.grimmory.enabled).toBe(false);
  });

  it('strips each server address with the credentials sent to it', () => {
    const settings = makeSettings();
    const out = sanitizeSettingsForBackup({
      ...settings,
      kosync: { ...settings.kosync, customHeaders: { 'X-Secret': 'k' } },
      bookorbit: {
        ...settings.bookorbit,
        serverUrl: 'https://orbit.example',
        apiKey: 'bo-key',
        customHeaders: { 'X-Secret': 'b' },
      },
      grimmory: { ...settings.grimmory, serverUrl: 'https://grimmory.example' },
      readwise: { ...settings.readwise, baseUrl: 'https://rw.example' },
      s3: {
        ...settings.s3,
        endpoint: 'https://s3.example',
        region: 'eu-west-1',
        bucket: 'books',
        accessKeyId: 'ak',
        secretAccessKey: 'sk',
      },
    });
    expect(rec(out.kosync)['serverUrl']).toBeUndefined();
    expect(rec(out.kosync)['customHeaders']).toBeUndefined();
    expect(rec(out.bookorbit)['serverUrl']).toBeUndefined();
    expect(rec(out.bookorbit)['customHeaders']).toBeUndefined();
    expect(rec(out.grimmory)['serverUrl']).toBeUndefined();
    expect(rec(out.readwise)['baseUrl']).toBeUndefined();
    expect(rec(out.s3)['endpoint']).toBeUndefined();
    expect(rec(out.s3)['region']).toBeUndefined();
    expect(rec(out.s3)['bucket']).toBeUndefined();
    expect(rec(out.aiSettings)['openrouterBaseUrl']).toBeUndefined();
  });

  it('strips the WebDAV server with its sign-in, and whether it is switched on', () => {
    const webdav = rec(sanitizeSettingsForBackup(makeSettings()).webdav);
    expect(webdav['username']).toBeUndefined();
    expect(webdav['password']).toBeUndefined();
    expect(webdav['serverUrl']).toBeUndefined();
    expect(webdav['rootPath']).toBeUndefined();
    // Switched on without a sign-in, it would take over from Readest Cloud and sync nothing.
    expect(webdav['enabled']).toBeUndefined();
  });

  it('strips OPDS custom headers, which can hold access secrets', () => {
    const out = sanitizeSettingsForBackup(makeSettings());
    expect(out.opdsCatalogs[0]!.customHeaders).toBeUndefined();
  });

  // #8711: the token from a catalog's OPDS sign-in is a credential like its password.
  it('strips an OPDS sign-in token unless credentials are included', () => {
    const settings = makeSettings({
      opdsCatalogs: [
        { id: 'cat-1', name: 'Shelf', url: 'https://example.com/opds', accessToken: 'AT' },
      ],
    });
    expect(sanitizeSettingsForBackup(settings).opdsCatalogs[0]!.accessToken).toBeUndefined();
    expect(
      sanitizeSettingsForBackup(settings, { includeCredentials: true }).opdsCatalogs[0]!
        .accessToken,
    ).toBe('AT');
  });

  it('keeps non-credential OPDS catalog fields when stripping credentials', () => {
    const out = sanitizeSettingsForBackup(makeSettings());
    expect(out.opdsCatalogs[0]!.id).toBe('cat-1');
    expect(out.opdsCatalogs[0]!.url).toBe('https://example.com/opds');
  });

  it('keeps credentials when includeCredentials is true', () => {
    const out = sanitizeSettingsForBackup(makeSettings(), { includeCredentials: true });
    expect(out.kosync.password).toBe('kpass');
    expect(out.readwise.accessToken).toBe('rw-token');
    expect(out.hardcover.accessToken).toBe('hc-token');
    expect(out.notion.accessToken).toBe('notion-token');
    expect(rec(out.aiSettings)['aiGatewayApiKey']).toBe('ai-secret-key');
    expect(rec(out.aiSettings)['openrouterApiKey']).toBe('or-secret-key');
    expect(out.opdsCatalogs[0]!.username).toBe('opds-user');
    expect(out.opdsCatalogs[0]!.password).toBe('opds-pass');
    expect(out.customTranslators![0]!.apiKey).toBe('tr-secret');
    expect(out.customTTSServices![0]!.apiKey).toBe('tts-secret');
  });

  it('still strips blacklist fields even when credentials are included', () => {
    const out = rec(sanitizeSettingsForBackup(makeSettings(), { includeCredentials: true }));
    expect(out['localBooksDir']).toBeUndefined();
    expect(out['replicaDeviceId']).toBeUndefined();
    expect(rec(out['notion'])['lastSyncedAt']).toBeUndefined();
    expect(rec(out['notion'])['databaseId']).toBe('notion-database-id');
  });

  it('every credential path is a string', () => {
    expect(BACKUP_SETTINGS_CREDENTIAL_FIELDS.every((p) => typeof p === 'string')).toBe(true);
  });
});

describe('mergeRestoredSettings', () => {
  it('overrides current scalar values with the backup snapshot', () => {
    const current = makeSettings({ libraryViewMode: 'list', libraryColumns: 2 });
    const backup = sanitizeSettingsForBackup(makeSettings({ libraryViewMode: 'grid' }));
    const merged = mergeRestoredSettings(current, backup);
    expect(merged.libraryViewMode).toBe('grid');
    expect(merged.libraryColumns).toBe(4);
  });

  it('keeps a NeoDB token with the server that issued it', () => {
    const device = {
      enabled: true,
      server: 'https://neodb.social',
      accessToken: 'device-token',
      username: 'me',
      client: { clientId: 'cid', clientSecret: 'secret' },
      lastSyncedAt: 0,
    };
    const current = makeSettings({ neodb: device });
    const backup = sanitizeSettingsForBackup(
      makeSettings({
        neodb: { ...device, server: 'https://eggplant.place', accessToken: 'x', username: 'other' },
      }),
    );
    const merged = mergeRestoredSettings(current, backup);
    // A restored server would otherwise receive this device's token on the next sync.
    expect(merged.neodb).toMatchObject({
      server: 'https://neodb.social',
      accessToken: 'device-token',
      username: 'me',
    });
  });

  it('leaves the AniList sign-in out of a backup, and this device’s alone on restore', () => {
    const anilist = {
      enabled: true,
      accessToken: 'device-token',
      username: 'me',
      series: {},
      lastSyncedAt: 0,
    };
    const link = { mediaId: 30642, title: 'Vinland Saga' };
    const series = { 'Vinland Saga': { ...link, progress: 6 } };
    const backup = sanitizeSettingsForBackup(
      makeSettings({ anilist: { ...anilist, accessToken: 'x', username: 'other', series } }),
    );
    expect(JSON.stringify(backup.anilist)).not.toMatch(/"x"|other/);
    const merged = mergeRestoredSettings(makeSettings({ anilist }), backup);
    expect(merged.anilist).toMatchObject({
      accessToken: 'device-token',
      username: 'me',
      // Chapter 6 went to the other account: this one's list has to be asked.
      series: { 'Vinland Saga': { ...link, progress: 0 } },
    });
  });

  it('asks AniList about every linked series again after a restore', () => {
    const anilist = { enabled: true, username: 'me', lastSyncedAt: 0 };
    const own = { mediaId: 30642, title: 'Vinland Saga', progress: 6 };
    const theirs = { mediaId: 30002, title: 'Berserk', progress: 12 };
    const backup = sanitizeSettingsForBackup(
      makeSettings({ anilist: { ...anilist, accessToken: 'theirs', series: { Berserk: theirs } } }),
      { includeCredentials: true },
    );
    const merged = mergeRestoredSettings(
      makeSettings({
        anilist: { ...anilist, accessToken: 'mine', series: { 'Vinland Saga': own } },
      }),
      backup,
    );
    expect(merged.anilist).toMatchObject({
      accessToken: 'theirs',
      series: { 'Vinland Saga': { ...own, progress: 0 }, Berserk: { ...theirs, progress: 0 } },
    });
  });

  it('restores a NeoDB connection whole, never with this device’s app credentials', () => {
    const current = makeSettings({
      neodb: {
        enabled: true,
        server: 'https://neodb.social',
        accessToken: 'device-token',
        username: 'me',
        client: { clientId: 'cid', clientSecret: 'secret' },
        lastSyncedAt: 0,
      },
    });
    // A backup with credentials, from a device that pasted its token: no app.
    const backup = sanitizeSettingsForBackup(
      makeSettings({
        neodb: {
          enabled: true,
          server: 'https://eggplant.place',
          accessToken: 'pasted-token',
          username: 'other',
          lastSyncedAt: 0,
        },
      }),
      { includeCredentials: true },
    );
    const merged = mergeRestoredSettings(current, backup);
    // Disconnect would otherwise send this device's app secret to the restored server.
    expect(merged.neodb).toMatchObject({
      server: 'https://eggplant.place',
      accessToken: 'pasted-token',
    });
    expect(merged.neodb?.client).toBeUndefined();
  });

  it('keeps this device’s last sync time when restoring the same NeoDB account, not its app', () => {
    const device = {
      enabled: true,
      server: 'https://neodb.social',
      accessToken: 'device-token',
      username: 'me',
      client: { clientId: 'cid', clientSecret: 'secret' },
      lastSyncedAt: 1234,
    };
    const current = makeSettings({ neodb: device });
    // The same account, from a device that pasted its token: no app.
    const { client: _client, ...pasted } = device;
    const backup = sanitizeSettingsForBackup(
      makeSettings({ neodb: { ...pasted, accessToken: 'pasted-token', lastSyncedAt: 99 } }),
      { includeCredentials: true },
    );
    const merged = mergeRestoredSettings(current, backup);
    expect(merged.neodb).toMatchObject({ accessToken: 'pasted-token', lastSyncedAt: 1234 });
    // Disconnect would otherwise revoke the pasted token with this device's app.
    expect(merged.neodb?.client).toBeUndefined();
  });

  it("keeps this device's servers with its credentials when the backup has none", () => {
    const device = makeSettings({
      kosync: { ...makeSettings().kosync, customHeaders: { 'X-Secret': 'device' } },
      bookorbit: {
        ...DEFAULT_BOOKORBIT_SETTINGS,
        serverUrl: 'https://orbit.device',
        username: 'me',
        userkey: 'key',
        apiKey: 'device-key',
      },
      grimmory: {
        ...DEFAULT_GRIMMORY_SETTINGS,
        serverUrl: 'https://grimmory.device',
        username: 'me',
        password: 'pass',
      },
      readwise: { enabled: true, accessToken: 'rw-token', lastSyncedAt: 0 },
      s3: {
        ...DEFAULT_S3_SETTINGS,
        endpoint: 'https://s3.device',
        region: 'auto',
        bucket: 'mine',
        accessKeyId: 'ak',
        secretAccessKey: 'sk',
      },
    });
    const other = makeSettings({
      kosync: {
        ...makeSettings().kosync,
        serverUrl: 'https://kosync.other',
        customHeaders: { 'X-Secret': 'other' },
      },
      bookorbit: { ...DEFAULT_BOOKORBIT_SETTINGS, serverUrl: 'https://orbit.other' },
      grimmory: { ...DEFAULT_GRIMMORY_SETTINGS, serverUrl: 'https://grimmory.other' },
      readwise: { enabled: true, accessToken: 'x', lastSyncedAt: 0, baseUrl: 'https://rw.other' },
      s3: {
        ...DEFAULT_S3_SETTINGS,
        endpoint: 'https://s3.other',
        region: 'us-east-1',
        bucket: 'theirs',
      },
      aiSettings: { ...makeSettings().aiSettings, openrouterBaseUrl: 'https://llm.other/v1' },
    });
    const merged = mergeRestoredSettings(device, sanitizeSettingsForBackup(other));
    // The next sync would otherwise send this device's credentials to the backup's server.
    expect(merged.kosync).toMatchObject({
      serverUrl: 'https://kosync.example',
      userkey: 'kkey',
      customHeaders: { 'X-Secret': 'device' },
    });
    expect(merged.bookorbit).toMatchObject({
      serverUrl: 'https://orbit.device',
      apiKey: 'device-key',
    });
    expect(merged.grimmory).toMatchObject({
      serverUrl: 'https://grimmory.device',
      password: 'pass',
    });
    expect(merged.readwise.baseUrl).toBeUndefined();
    expect(merged.s3).toMatchObject({
      endpoint: 'https://s3.device',
      region: 'auto',
      bucket: 'mine',
    });
    expect(merged.aiSettings.openrouterBaseUrl).toBe('https://openrouter.ai/api/v1');
  });

  // Disconnect keeps the username, and KOReader Sync the password too, to fill
  // in the form again. A backup made after it has no account to restore.
  it.each([
    [
      'kosync',
      { ...makeSettings().kosync, serverUrl: 'https://device.example', username: 'me' },
      { userkey: '', enabled: false },
    ],
    [
      'bookorbit',
      {
        ...DEFAULT_BOOKORBIT_SETTINGS,
        enabled: true,
        serverUrl: 'https://device.example',
        username: 'me',
        userkey: 'key',
        password: 'pass',
      },
      { userkey: '', password: '', apiKey: '', enabled: false },
    ],
    [
      'grimmory',
      {
        ...DEFAULT_GRIMMORY_SETTINGS,
        enabled: true,
        serverUrl: 'https://device.example',
        username: 'me',
        password: 'pass',
      },
      { password: '', oidc: undefined, enabled: false },
    ],
  ] as const)('keeps this device’s %s account when the backup’s was disconnected', (service, account, disconnect) => {
    const device = makeSettings({ [service]: account });
    const other = makeSettings({
      [service]: {
        ...account,
        serverUrl: 'https://other.example',
        username: 'other',
        customHeaders: { 'X-Secret': 'other' },
        ...disconnect,
      },
    });
    const backup = sanitizeSettingsForBackup(other, { includeCredentials: true });
    expect(mergeRestoredSettings(device, backup)[service]).toEqual(account);
  });

  it("keeps this device's WebDAV server and sign-in when the backup has none", () => {
    const device = makeSettings();
    const other = makeSettings({
      webdav: {
        ...device.webdav,
        enabled: false,
        serverUrl: 'https://dav.other',
        rootPath: '/other',
      },
    });
    const merged = mergeRestoredSettings(device, sanitizeSettingsForBackup(other));
    expect(merged.webdav).toMatchObject({
      enabled: true,
      serverUrl: 'https://dav.example',
      username: 'wuser',
      password: 'wpass',
      rootPath: '/',
    });
  });

  it('restores a WebDAV server with its sign-in from a backup that has them', () => {
    const other = makeSettings({
      webdav: {
        ...makeSettings().webdav,
        serverUrl: 'https://dav.other',
        username: 'other',
        password: 'other-pass',
        rootPath: '/other',
      },
    });
    const backup = sanitizeSettingsForBackup(other, { includeCredentials: true });
    expect(mergeRestoredSettings(makeSettings(), backup).webdav).toMatchObject({
      enabled: true,
      serverUrl: 'https://dav.other',
      username: 'other',
      password: 'other-pass',
      rootPath: '/other',
    });
  });

  it('restores a server with its own credentials and none of this device’s', () => {
    const device = makeSettings({
      bookorbit: {
        ...DEFAULT_BOOKORBIT_SETTINGS,
        serverUrl: 'https://orbit.device',
        username: 'me',
        userkey: 'key',
        apiKey: 'device-key',
        customHeaders: { 'X-Secret': 'device' },
      },
      readwise: {
        enabled: true,
        accessToken: 'device-token',
        lastSyncedAt: 0,
        baseUrl: 'https://rw.device',
      },
    });
    // From a setup that signs in with a password and uses the official Readwise.
    const backup = sanitizeSettingsForBackup(
      makeSettings({
        bookorbit: {
          ...DEFAULT_BOOKORBIT_SETTINGS,
          serverUrl: 'https://orbit.other',
          username: 'other',
          userkey: 'other-key',
          password: 'other-pass',
        },
        readwise: { enabled: true, accessToken: 'other-token', lastSyncedAt: 0 },
      }),
      { includeCredentials: true },
    );
    const merged = mergeRestoredSettings(device, backup);
    expect(merged.bookorbit).toMatchObject({
      serverUrl: 'https://orbit.other',
      userkey: 'other-key',
    });
    expect(merged.bookorbit.apiKey).toBeUndefined();
    expect(merged.bookorbit.customHeaders).toBeUndefined();
    // And the backup's token never goes to this device's Readwise server.
    expect(merged.readwise.accessToken).toBe('other-token');
    expect(merged.readwise.baseUrl).toBeUndefined();
  });

  it('never signs this device in or out of Google Drive, OneDrive or Dropbox, even from an older backup', () => {
    // Backups made before these were left out still carry them.
    const other = { enabled: true, accountLabel: 'other@example.com', syncBooks: false };
    const backup = structuredClone(
      makeSettings({
        googleDrive: other,
        onedrive: other,
        dropbox: other,
      } as unknown as Partial<SystemSettings>),
    );
    const mine = { enabled: true, accountLabel: 'me@example.com', syncBooks: true };
    const device = makeSettings({
      googleDrive: { enabled: false },
      onedrive: mine,
    } as unknown as Partial<SystemSettings>);

    const merged = mergeRestoredSettings(device, backup);

    expect(merged.googleDrive).toEqual({ enabled: false, syncBooks: false });
    expect(merged.onedrive).toEqual({ ...mine, syncBooks: false });
    expect(merged.dropbox).toEqual({ syncBooks: false });
  });

  it('keeps every connection of this device when restoring a backup made before addresses were stripped', () => {
    const device = makeSettings({
      bookorbit: {
        ...DEFAULT_BOOKORBIT_SETTINGS,
        serverUrl: 'https://orbit.device',
        username: 'me',
        userkey: 'key',
        password: 'pass',
        apiKey: 'device-key',
      },
      s3: {
        ...DEFAULT_S3_SETTINGS,
        endpoint: 'https://s3.device',
        bucket: 'mine',
        accessKeyId: 'ak',
        secretAccessKey: 'sk',
      },
    });
    // What the old sanitizer wrote by default: its credential list stripped,
    // every address left in, including connections that were never set up.
    const legacy = rec(
      structuredClone(
        makeSettings({
          kosync: { ...makeSettings().kosync, serverUrl: 'https://kosync.other' },
          bookorbit: { ...DEFAULT_BOOKORBIT_SETTINGS, serverUrl: 'https://orbit.device' },
          s3: DEFAULT_S3_SETTINGS,
        }),
      ),
    );
    for (const path of [
      'kosync.username',
      'kosync.userkey',
      'kosync.password',
      'bookorbit.username',
      'bookorbit.userkey',
      'bookorbit.password',
      'bookorbit.apiKey',
      'grimmory.username',
      'grimmory.password',
      'grimmory.customHeaders',
      'readwise.accessToken',
      's3.accessKeyId',
      's3.secretAccessKey',
      'aiSettings.openrouterApiKey',
    ]) {
      const [group, field] = path.split('.') as [string, string];
      if (legacy[group]) delete rec(legacy[group])[field];
    }
    const merged = mergeRestoredSettings(device, legacy as Partial<SystemSettings>);
    expect(merged.kosync).toMatchObject({ serverUrl: 'https://kosync.example', userkey: 'kkey' });
    expect(merged.bookorbit).toMatchObject({
      serverUrl: 'https://orbit.device',
      password: 'pass',
      apiKey: 'device-key',
    });
    expect(merged.s3).toMatchObject({
      endpoint: 'https://s3.device',
      bucket: 'mine',
      accessKeyId: 'ak',
    });
    expect(merged.aiSettings.openrouterApiKey).toBe('or-secret-key');
  });

  it('preserves device-specific fields absent from the backup', () => {
    const current = makeSettings({
      localBooksDir: '/device/Books',
      version: 9,
      migrationVersion: 7,
    });
    const backup = sanitizeSettingsForBackup(makeSettings());
    const merged = mergeRestoredSettings(current, backup);
    expect(merged.localBooksDir).toBe('/device/Books');
    expect(merged.version).toBe(9);
    expect(merged.migrationVersion).toBe(7);
    expect(merged.replicaDeviceId).toBe('device-uuid-aaa');
  });

  it('deep-merges nested objects, keeping current-only nested keys', () => {
    const current = makeSettings();
    const backup = sanitizeSettingsForBackup(
      makeSettings({
        kosync: {
          enabled: true,
          serverUrl: 'https://new-kosync.example',
          username: 'kuser',
          userkey: 'kkey',
          password: 'kpass',
          deviceId: 'kosync-device-id',
          deviceName: 'Restored Name',
          checksumMethod: 'binary',
          strategy: 'prompt',
        },
      }),
    );
    const merged = mergeRestoredSettings(current, backup);
    // deviceName comes from the backup; deviceId, and the server that goes with
    // the device's credentials, stay the device's own
    expect(merged.kosync.serverUrl).toBe('https://kosync.example');
    expect(merged.kosync.deviceName).toBe('Restored Name');
    expect(merged.kosync.deviceId).toBe('kosync-device-id');
  });

  it('replaces arrays wholesale rather than concatenating', () => {
    const current = makeSettings({
      globalReadSettings: {
        customThemes: [{ name: 'device-theme-a' }, { name: 'device-theme-b' }],
      } as SystemSettings['globalReadSettings'],
    });
    const backup = sanitizeSettingsForBackup(
      makeSettings({
        globalReadSettings: {
          customThemes: [{ name: 'restored-theme' }],
        } as SystemSettings['globalReadSettings'],
      }),
    );
    const merged = mergeRestoredSettings(current, backup);
    expect(merged.globalReadSettings.customThemes).toEqual([{ name: 'restored-theme' }]);
  });

  it('does not mutate the current or backup objects', () => {
    const current = makeSettings();
    const backup = sanitizeSettingsForBackup(makeSettings({ libraryViewMode: 'list' }));
    const currentSnapshot = JSON.stringify(current);
    const backupSnapshot = JSON.stringify(backup);
    mergeRestoredSettings(current, backup);
    expect(JSON.stringify(current)).toBe(currentSnapshot);
    expect(JSON.stringify(backup)).toBe(backupSnapshot);
  });

  // Bookshelves are LWW rows, not a scalar blob: a restore merges them by stamp
  // and never rolls back a newer local shelf edit.
  describe('from a backup without credentials', () => {
    const switchedOn = () => ({
      ...makeSettings(),
      bookorbit: { ...DEFAULT_BOOKORBIT_SETTINGS, enabled: true, username: 'me', userkey: 'key' },
      grimmory: { ...DEFAULT_GRIMMORY_SETTINGS, enabled: true, username: 'me', password: 'pass' },
      hardcover: { enabled: true, accessToken: 'hc-token', lastSyncedAt: 0 },
      pagebound: {
        enabled: true,
        email: 'me@example.com',
        refreshToken: 'pb-refresh',
        apiToken: 'pb-api',
        lastSyncedAt: 0,
      },
      s3: { ...DEFAULT_S3_SETTINGS, enabled: true, accessKeyId: 'ak', secretAccessKey: 'sk' },
    });
    const ACCOUNTS = [
      'kosync',
      'bookorbit',
      'grimmory',
      'readwise',
      'hardcover',
      'pagebound',
      'notion',
      's3',
    ] as const;
    const enabledOf = (settings: SystemSettings) =>
      Object.fromEntries(ACCOUNTS.map((key) => [key, settings[key].enabled]));
    const each = (value: boolean) => Object.fromEntries(ACCOUNTS.map((key) => [key, value]));
    const signedOut = () => {
      const settings = rec(switchedOn());
      for (const key of ACCOUNTS) settings[key] = { ...rec(settings[key]), enabled: false };
      return settings as unknown as SystemSettings;
    };

    it('switches on no account the device is not signed in to', () => {
      const backup = sanitizeSettingsForBackup(switchedOn());
      expect(enabledOf(mergeRestoredSettings(signedOut(), backup))).toEqual(each(false));
    });

    it('switches off no account the device is signed in to', () => {
      const backup = sanitizeSettingsForBackup(signedOut());
      expect(enabledOf(mergeRestoredSettings(switchedOn(), backup))).toEqual(each(true));
    });

    it("keeps this device's Notion database with its sign-in", () => {
      const restore = (databaseId: string, includeCredentials: boolean) => {
        const other = switchedOn();
        other.notion = { ...other.notion, databaseId };
        const device = switchedOn();
        device.notion = { ...device.notion, databaseId: 'mine' };
        const backup = sanitizeSettingsForBackup(other, { includeCredentials });
        return mergeRestoredSettings(device, backup).notion.databaseId;
      };
      expect(restore('theirs', false)).toBe('mine');
      expect(restore('', false)).toBe('mine');
      expect(restore('theirs', true)).toBe('theirs');
    });

    it('keeps an account the backup was made without', () => {
      const backup = sanitizeSettingsForBackup(
        makeSettings({
          kosync: {
            ...makeSettings().kosync,
            enabled: false,
            username: '',
            userkey: '',
            password: '',
          },
        }),
        { includeCredentials: true },
      );
      expect(mergeRestoredSettings(makeSettings(), backup).kosync).toMatchObject({
        enabled: true,
        username: 'kuser',
        userkey: 'kkey',
      });
    });

    it('keeps the sign-in of each listed server the device has', () => {
      const signIn = {
        username: 'opds-user',
        password: 'opds-pass',
        customHeaders: { 'X-Access': 'opds-header' },
      };
      const device = makeSettings({
        opdsCatalogs: [{ id: 'cat-1', name: 'Mine', url: 'https://example.com/opds', ...signIn }],
        absServers: [
          {
            id: 'abs-1',
            name: 'ABS',
            url: 'https://abs.example',
            accessToken: 'a',
            refreshToken: 'r',
          },
        ],
      });
      // Set up on another device, so under other ids.
      const other = makeSettings({
        opdsCatalogs: [{ id: 'cat-2', name: 'Theirs', url: 'https://example.com/opds' }],
        absServers: [{ id: 'abs-2', name: 'ABS', url: 'https://abs.example' }],
      });
      const merged = mergeRestoredSettings(device, sanitizeSettingsForBackup(other));
      expect(merged.opdsCatalogs).toEqual([
        {
          id: 'cat-2',
          name: 'Theirs',
          url: 'https://example.com/opds',
          ...signIn,
        },
      ]);
      expect(merged.absServers[0]).toMatchObject({
        id: 'abs-2',
        accessToken: 'a',
        refreshToken: 'r',
      });
      expect(merged.customTranslators![0]!.apiKey).toBe('tr-secret');
      expect(merged.customTTSServices![0]!.apiKey).toBe('tts-secret');
      expect(merged.customTranslators![0]!.customHeaders).toEqual({ 'X-Secret': 'tr-header' });
      expect(merged.customTTSServices![0]!.customHeaders).toEqual({ 'X-Secret': 'tts-header' });
    });

    it('keeps the OPDS sign-in token of a catalog this device signed in to', () => {
      const catalog = { id: 'cat-1', name: 'Shelf', url: 'https://example.com/opds' };
      const device = makeSettings({ opdsCatalogs: [{ ...catalog, accessToken: 'AT' }] });
      const backup = sanitizeSettingsForBackup(makeSettings({ opdsCatalogs: [catalog] }));
      expect(mergeRestoredSettings(device, backup).opdsCatalogs[0]!.accessToken).toBe('AT');
    });

    // Headers alone can be the sign-in. Backups of earlier versions hold them
    // even when made without credentials.
    it.each([
      [
        'a password and headers',
        { username: 'me', password: 'pw', customHeaders: { 'X-Id': 'mine' } },
      ],
      ['a password only', { username: 'me', password: 'pw' }],
      ['headers only', { customHeaders: { 'X-Id': 'mine' } }],
    ])('keeps the headers of a catalog this device signs in to with %s', (_name, signIn) => {
      const catalog = { id: 'cat-1', name: 'Books', url: 'https://example.com/opds' };
      const device = makeSettings({ opdsCatalogs: [{ ...catalog, ...signIn }] });
      for (const headers of [{}, { customHeaders: { 'X-Id': 'theirs' } }]) {
        const backup = { opdsCatalogs: [{ ...catalog, ...headers }] };
        expect(mergeRestoredSettings(device, backup).opdsCatalogs).toEqual([
          { ...catalog, ...signIn },
        ]);
      }
    });

    // Saving a catalog from its own page stores an empty set of headers.
    it('takes the headers of a catalog this device does not sign in to', () => {
      const catalog = { id: 'cat-1', name: 'Books', url: 'https://example.com/opds' };
      const device = makeSettings({ opdsCatalogs: [{ ...catalog, customHeaders: {} }] });
      const opdsCatalogs = [{ ...catalog, customHeaders: { 'X-Id': 'theirs' } }];
      expect(mergeRestoredSettings(device, { opdsCatalogs }).opdsCatalogs).toEqual(opdsCatalogs);
    });

    it("keeps a backup's own headers for a service that signs in with them alone", () => {
      const lists = (header: string) => {
        const { customTranslators, customTTSServices } = makeSettings();
        const signIn = { apiKey: undefined, customHeaders: { 'X-Secret': header } };
        return {
          customTranslators: [{ ...customTranslators![0]!, ...signIn }],
          customTTSServices: [{ ...customTTSServices![0]!, ...signIn }],
        };
      };
      const merged = mergeRestoredSettings(makeSettings(lists('device')), lists('backup'));
      expect(merged).toMatchObject(lists('backup'));
    });

    it('never gives a sign-in to another address', () => {
      const other = makeSettings({
        opdsCatalogs: [{ id: 'cat-1', name: 'Moved', url: 'https://other.example/opds' }],
      });
      const translator = makeSettings().customTranslators![0]!;
      other.customTranslators = [{ ...translator, baseUrl: 'https://llm.other/v1' }];
      const merged = mergeRestoredSettings(makeSettings(), sanitizeSettingsForBackup(other));
      expect(merged.opdsCatalogs[0]!.username).toBeUndefined();
      expect(merged.opdsCatalogs[0]!.password).toBeUndefined();
      expect(merged.customTranslators![0]!.apiKey).toBeUndefined();
    });

    it('tells translators without an address apart by id', () => {
      const deepl = {
        id: 'deepl-1',
        type: 'deepl',
        name: 'DeepL',
        addedAt: 1,
        updatedAt: 1,
      } as const;
      const device = makeSettings({ customTranslators: [{ ...deepl, apiKey: 'deepl-key' }] });
      const restore = (id: string) =>
        mergeRestoredSettings(
          device,
          sanitizeSettingsForBackup(makeSettings({ customTranslators: [{ ...deepl, id }] })),
        ).customTranslators![0]!.apiKey;
      expect(restore('deepl-1')).toBe('deepl-key');
      expect(restore('deepl-2')).toBeUndefined();
    });
  });

  describe('bookshelf rows', () => {
    const shelfState = (
      id: string,
      definition: unknown,
      at: number,
    ): SystemSettings['bookshelves'] => {
      const stamp = hlcPack(at, 0, 'dev-a');
      return {
        rows: {
          [id]: {
            user_id: '',
            kind: 'bookshelf',
            replica_id: id,
            fields_jsonb: { definition: { v: definition, t: stamp, s: 'dev-a' } },
            deleted_at_ts: null,
            updated_at_ts: stamp,
            reincarnation: null,
            manifest_jsonb: null,
            schema_version: 1,
          },
        },
      };
    };
    const named = (id: string, name: string, at: number) =>
      shelfState(id, createBookshelf(name, id), at);
    const shelfNames = (settings: SystemSettings) =>
      readBookshelves(settings).map((shelf) => shelf.name);
    const CUSTOM_ID = '00000000-0000-4000-8000-000000000001';

    it('does not roll back a newer local shelf definition', () => {
      const current = makeSettings({ bookshelves: named('default', 'Local edit', 2000) });
      const backup = sanitizeSettingsForBackup(
        makeSettings({ bookshelves: named('default', 'Older backup', 1000) }),
      );
      expect(shelfNames(mergeRestoredSettings(current, backup))).not.toContain('Older backup');
      expect(shelfNames(mergeRestoredSettings(current, backup))).toContain('Local edit');
    });

    it('adopts a newer backup shelf definition', () => {
      const current = makeSettings({ bookshelves: named('default', 'Local edit', 1000) });
      const backup = sanitizeSettingsForBackup(
        makeSettings({ bookshelves: named('default', 'Newer backup', 2000) }),
      );
      expect(shelfNames(mergeRestoredSettings(current, backup))).not.toContain('Local edit');
      expect(shelfNames(mergeRestoredSettings(current, backup))).toContain('Newer backup');
    });

    it('adds a shelf that is absent locally', () => {
      const current = makeSettings({ bookshelves: named('default', 'Local edit', 1000) });
      const backup = sanitizeSettingsForBackup(
        makeSettings({ bookshelves: named(CUSTOM_ID, 'Restored shelf', 1000) }),
      );
      const merged = mergeRestoredSettings(current, backup);
      expect(Object.keys(merged.bookshelves!.rows).sort()).toEqual([CUSTOM_ID, 'default']);
      expect(shelfNames(merged)).toContain('Restored shelf');
      expect(shelfNames(merged)).toContain('Local edit');
    });

    it('drops an invalid backup row without throwing', () => {
      const current = makeSettings({ bookshelves: named('default', 'Local edit', 1000) });
      const backup = sanitizeSettingsForBackup(
        makeSettings({
          bookshelves: shelfState(CUSTOM_ID, { id: CUSTOM_ID, name: 'Broken' }, 2000),
        }),
      );
      const merged = mergeRestoredSettings(current, backup);
      expect(Object.keys(merged.bookshelves!.rows)).toEqual(['default']);
      expect(shelfNames(merged)).toContain('Local edit');
    });
  });
});
