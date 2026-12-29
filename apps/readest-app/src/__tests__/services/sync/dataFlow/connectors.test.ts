// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnvConfigType } from '@/services/environment';
import type { ABSServer } from '@/types/audiobookshelf';
import type { OPDSCatalog } from '@/types/opds';
import type { SystemSettings } from '@/types/settings';
import {
  getFlowConnectors,
  runConnectionCheck,
  type ConnectorContext,
} from '@/services/sync/dataFlow/connectors';
import { BookOrbitClient } from '@/services/bookorbit/BookOrbitClient';
import { readFlowState } from '@/services/sync/dataFlow/log';
import { fetchWithAuth } from '@/utils/fetch';

vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));
vi.mock('@/utils/fetch', () => ({ fetchWithAuth: vi.fn() }));
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  isTauriAppPlatform: () => h.tauri,
  isWebAppPlatform: () => h.web,
}));

const h = vi.hoisted(() => ({ tauri: false, web: false }));

const context = (overrides: Partial<ConnectorContext> = {}): ConnectorContext => ({
  settings: {} as SystemSettings,
  signedIn: false,
  plan: 'free',
  envConfig: {} as EnvConfigType,
  absServers: [],
  opdsCatalogs: [],
  ...overrides,
});

const settings = (patch: object) => patch as SystemSettings;

const byId = (ctx: ConnectorContext, id: string) =>
  getFlowConnectors(ctx).find((connector) => connector.id === id);

describe('getFlowConnectors', () => {
  beforeEach(() => localStorage.clear());

  it('leaves out everything that is not set up', () => {
    expect(getFlowConnectors(context()).filter((c) => c.id !== 'localsend')).toEqual([]);
  });

  it('shows a two-way integration as both a source and a sink', () => {
    const kosync = byId(
      context({
        settings: settings({ kosync: { enabled: true, username: 'a', strategy: 'prompt' } }),
      }),
      'kosync',
    );
    expect(kosync).toMatchObject({ sources: ['progress'], sinks: ['progress'] });
  });

  it('follows the sync direction the user chose', () => {
    const send = settings({ kosync: { enabled: true, username: 'a', strategy: 'send' } });
    const receive = settings({ kosync: { enabled: true, username: 'a', strategy: 'receive' } });

    expect(byId(context({ settings: send }), 'kosync')).toMatchObject({
      sources: [],
      sinks: ['progress'],
    });
    expect(byId(context({ settings: receive }), 'kosync')).toMatchObject({
      sources: ['progress'],
      sinks: [],
    });
  });

  it('shows Grimmory with what it is set to carry, both ways', () => {
    const grimmory = {
      enabled: true,
      serverUrl: 'https://g',
      username: 'a',
      password: 'p',
      strategy: 'silent',
      syncProgress: true,
      syncNotes: true,
    };

    expect(byId(context({ settings: settings({ grimmory }) }), 'grimmory')).toMatchObject({
      sources: ['progress', 'notes'],
      sinks: ['progress', 'notes'],
    });
    expect(
      byId(
        context({ settings: settings({ grimmory: { ...grimmory, strategy: 'send' } }) }),
        'grimmory',
      ),
    ).toMatchObject({ sources: ['notes'], sinks: ['progress', 'notes'] });
    expect(
      byId(
        context({ settings: settings({ grimmory: { ...grimmory, enabled: false } }) }),
        'grimmory',
      ),
    ).toBeUndefined();
    const oidc = { ...grimmory, password: '', oidc: { serverUrl: 'https://g', username: 'a' } };
    expect(byId(context({ settings: settings({ grimmory: oidc }) }), 'grimmory')).toMatchObject({
      sources: ['progress', 'notes'],
    });
  });

  it('shows exporters only as sinks', () => {
    const ctx = context({
      settings: settings({
        readwise: { enabled: true, accessToken: 't' },
        notion: { enabled: true, accessToken: 't', databaseId: 'd' },
      }),
    });

    expect(byId(ctx, 'readwise')).toMatchObject({ sources: [], sinks: ['notes'] });
    expect(byId(ctx, 'notion')).toMatchObject({ sources: [], sinks: ['notes'] });
  });

  it('shows progress coming in from Hardcover, which a manual pull brings (#8725)', () => {
    const ctx = context({
      settings: settings({ hardcover: { enabled: true, accessToken: 't' } }),
    });

    expect(byId(ctx, 'hardcover')).toMatchObject({
      sources: ['progress'],
      sinks: ['progress', 'notes'],
    });
  });

  it('shows Obsidian as a place notes go, once it has a folder', () => {
    const obsidian = { enabled: true, folder: '/vault/Readest' };

    expect(byId(context({ settings: settings({ obsidian }) }), 'obsidian')).toMatchObject({
      sources: [],
      sinks: ['notes'],
    });
    expect(
      byId(context({ settings: settings({ obsidian: { ...obsidian, folder: '' } }) }), 'obsidian'),
    ).toBeUndefined();
    expect(
      byId(
        context({ settings: settings({ obsidian: { ...obsidian, enabled: false } }) }),
        'obsidian',
      ),
    ).toBeUndefined();
  });

  it('flags a vault folder this device can no longer open', async () => {
    const isDirectory = vi.fn(async () => false);
    const ctx = context({
      settings: settings({ obsidian: { enabled: true, folder: '/vault/Readest' } }),
      envConfig: { getAppService: async () => ({ isDirectory }) } as unknown as EnvConfigType,
    });

    await runConnectionCheck(byId(ctx, 'obsidian')!);

    expect(isDirectory).toHaveBeenCalledWith('/vault/Readest', 'None');
    expect(readFlowState().checks.obsidian).toMatchObject({
      ok: false,
      message: 'Folder not available',
    });
  });

  it('keeps showing web Google Drive when its token is gone, as needing attention', async () => {
    h.web = true;
    const ctx = context({
      plan: 'plus',
      settings: settings({ googleDrive: { enabled: true } }),
    });

    const drive = byId(ctx, 'gdrive');
    expect(drive).toBeDefined();
    await runConnectionCheck(drive!);
    h.web = false;

    expect(readFlowState().checks.gdrive).toMatchObject({ ok: false, message: 'Sign-in expired' });
  });

  it('keeps showing web Dropbox when its token is gone, as needing attention', async () => {
    h.web = true;
    const ctx = context({
      plan: 'plus',
      settings: settings({ dropbox: { enabled: true } }),
    });

    const dropbox = byId(ctx, 'dropbox');
    expect(dropbox).toBeDefined();
    await runConnectionCheck(dropbox!);
    h.web = false;

    expect(readFlowState().checks.dropbox).toMatchObject({
      ok: false,
      message: 'Sign-in expired',
    });
  });

  it('keeps showing web OneDrive when its token is gone, as needing attention', async () => {
    h.web = true;
    const ctx = context({
      plan: 'plus',
      settings: settings({ onedrive: { enabled: true } }),
    });

    const onedrive = byId(ctx, 'onedrive');
    expect(onedrive).toBeDefined();
    await runConnectionCheck(onedrive!);
    h.web = false;

    expect(readFlowState().checks.onedrive).toMatchObject({
      ok: false,
      message: 'Sign-in expired',
    });
  });

  it('fails the BookOrbit check without the plugin API only when notes need it', async () => {
    vi.spyOn(BookOrbitClient.prototype, 'connect').mockResolvedValue({
      success: true,
      capabilities: [],
      message: 'Connected, but the server does not expose the BookOrbit plugin API.',
    });
    const bookorbit = {
      enabled: true,
      serverUrl: 'http://orbit',
      username: 'u',
      userkey: 'k',
      syncProgress: true,
      strategy: 'silent',
    };

    const withNotes = settings({ bookorbit: { ...bookorbit, syncNotes: true } });
    await runConnectionCheck(byId(context({ settings: withNotes }), 'bookorbit')!);
    expect(readFlowState().checks.bookorbit).toMatchObject({ ok: false });

    const progressOnly = settings({ bookorbit: { ...bookorbit, syncNotes: false } });
    await runConnectionCheck(byId(context({ settings: progressOnly }), 'bookorbit')!);
    expect(readFlowState().checks.bookorbit).toMatchObject({ ok: true });
  });

  it('needs a Notion target as well as a token', () => {
    const ctx = context({ settings: settings({ notion: { enabled: true, accessToken: 't' } }) });
    expect(byId(ctx, 'notion')).toBeUndefined();
  });

  it('drops the data kinds BookOrbit is told not to sync', () => {
    const ctx = context({
      settings: settings({
        bookorbit: {
          enabled: true,
          userkey: 'k',
          syncProgress: false,
          syncNotes: true,
          strategy: 'silent',
        },
      }),
    });

    expect(byId(ctx, 'bookorbit')).toMatchObject({ sources: ['notes'], sinks: ['notes'] });
  });

  it('leaves BookOrbit out with an API key alone, which carries no progress or notes', () => {
    const ctx = context({
      settings: settings({
        bookorbit: {
          enabled: true,
          apiKey: 'bok_key',
          syncProgress: true,
          syncNotes: true,
          strategy: 'silent',
        },
      }),
    });

    expect(byId(ctx, 'bookorbit')).toBeUndefined();
  });

  it('shows what a file backend is set to carry', () => {
    const ctx = context({
      plan: 'pro',
      settings: settings({
        webdav: { enabled: true, syncNotes: false, syncBooks: true, strategy: 'send' },
      }),
    });

    expect(byId(ctx, 'webdav')).toMatchObject({ sources: [], sinks: ['progress', 'books'] });
  });

  it('shows Audiobookshelf for a usable server, as a book and progress source', () => {
    const server = { id: '1', name: 'Home', url: 'http://x' } as ABSServer;

    expect(byId(context({ absServers: [server] }), 'audiobookshelf')).toMatchObject({
      sources: ['books', 'progress'],
      sinks: ['progress'],
    });
    expect(
      byId(context({ absServers: [{ ...server, disabled: true }] }), 'audiobookshelf'),
    ).toBeUndefined();
    expect(
      byId(context({ absServers: [{ ...server, deletedAt: 1 }] }), 'audiobookshelf'),
    ).toBeUndefined();
  });

  it('shows OPDS for an active catalog, as a book source', () => {
    const catalog = { id: '1', name: 'Feed', url: 'http://x' } as OPDSCatalog;

    expect(byId(context({ opdsCatalogs: [catalog] }), 'opds')).toMatchObject({
      sources: ['books'],
      sinks: [],
    });
    expect(byId(context({ opdsCatalogs: [{ ...catalog, deletedAt: 1 }] }), 'opds')).toBeUndefined();
  });

  it('shows BookDrop both ways, since it receives and sends book files', () => {
    h.tauri = true;
    const connector = byId(context(), 'localsend');
    h.tauri = false;

    expect(connector).toMatchObject({ sources: ['books'], sinks: ['books'] });
  });

  it('shows Send to Readest only when this device drains the inbox', () => {
    expect(byId(context({ signedIn: true }), 'send')).toMatchObject({ sources: ['books'] });

    localStorage.setItem('readest-send-drain-enabled', 'false');
    expect(byId(context({ signedIn: true }), 'send')).toBeUndefined();
  });
});

describe('Send to Readest connection check', () => {
  const sendConnector = () => byId(context({ signedIn: true }), 'send')!;

  beforeEach(() => localStorage.clear());

  it('reads the inbox and never claims from it', async () => {
    vi.mocked(fetchWithAuth).mockResolvedValue({ ok: true } as Response);

    expect(await sendConnector().check()).toEqual({ ok: true });

    const [url, init] = vi.mocked(fetchWithAuth).mock.calls.at(-1)!;
    expect(String(url)).toMatch(/\/send\/inbox$/);
    expect(init?.method).toBe('GET');
  });

  it('fails when the inbox refuses', async () => {
    vi.mocked(fetchWithAuth).mockRejectedValue(new Error('Not authenticated'));

    await runConnectionCheck(sendConnector());

    expect(readFlowState().checks.send).toMatchObject({ ok: false, message: 'Not authenticated' });
  });
});

describe('runConnectionCheck', () => {
  beforeEach(() => localStorage.clear());

  const connector = (check: () => Promise<{ ok: boolean; message?: string }>) => ({
    id: 'readwise' as const,
    title: 'Readwise',
    sources: [],
    sinks: [],
    check,
  });

  it('stores what the check found', async () => {
    await runConnectionCheck(connector(async () => ({ ok: true })));

    expect(readFlowState().checks.readwise).toMatchObject({ ok: true });
  });

  it('turns a throwing check into a failed one', async () => {
    await runConnectionCheck(
      connector(async () => {
        throw new Error('Token expired');
      }),
    );

    expect(readFlowState().checks.readwise).toMatchObject({ ok: false, message: 'Token expired' });
  });
});
