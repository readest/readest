import type { EnvConfigType } from '@/services/environment';
import type { ABSServer } from '@/types/audiobookshelf';
import type { OPDSCatalog } from '@/types/opds';
import type { KOSyncStrategy, SystemSettings } from '@/types/settings';
import type { UserPlan } from '@/types/quota';
import { AniListClient } from '@/services/anilist';
import { getAPIBaseUrl, isTauriAppPlatform } from '@/services/environment';
import { createAbsClient } from '@/services/audiobookshelf/createClient';
import { BookOrbitClient } from '@/services/bookorbit/BookOrbitClient';
import { GrimmoryClient, grimmoryConnection } from '@/services/grimmory/GrimmoryClient';
import {
  createHardcoverTokenStore,
  HardcoverClient,
  HardcoverSyncMapStore,
  isHardcoverConnected,
} from '@/services/hardcover';
import { isLocalSendEnabled } from '@/services/localsend/devicePrefs';
import { NeoDBClient } from '@/services/neodb';
import { NotionClient } from '@/services/notion';
import { checkCatalogFeed } from '@/services/opds/feedChecker';
import { PageboundClient, type PageboundSession } from '@/services/pagebound';
import { ReadwiseClient } from '@/services/readwise';
import { isInboxDrainEnabled } from '@/services/send/devicePrefs';
import { checkFileSyncBackend } from '@/services/sync/file/providerRegistry';
import { canBackendRun } from '@/services/sync/file/runLibrarySync';
import {
  cloudProviderDisplayName,
  getActiveFileSyncBackends,
  isReadestCloudEnabled,
  settingsKeyForBackend,
} from '@/services/sync/cloudSyncProvider';
import { KOSyncClient } from '@/services/sync/KOSyncClient';
import { isSyncCategoryEnabled } from '@/services/sync/syncCategories';
import { SyncClient } from '@/libs/sync';
import { useLocalSendStore } from '@/store/localsendStore';
import { useSettingsStore } from '@/store/settingsStore';
import { fetchWithAuth } from '@/utils/fetch';
import { stubTranslation as _ } from '@/utils/misc';
import { recordConnectionCheck } from './log';
import type { ConnectionCheck, ConnectorId, FlowKind } from './types';

/**
 * One integration seen from Readest's reading data: what it brings in
 * (`sources`), what it takes out (`sinks`) and how to ask whether it answers.
 * This describes an integration, it doesn't run it: each keeps its own sync
 * path and reports through `recordFlow`.
 */
export interface FlowConnector {
  id: ConnectorId;
  /** Translation key. */
  title: string;
  sources: FlowKind[];
  sinks: FlowKind[];
  /** Must be read-only: it runs whenever the data flow page opens. */
  check: () => Promise<ConnectionCheck>;
}

export interface ConnectorContext {
  settings: SystemSettings;
  signedIn: boolean;
  plan?: UserPlan;
  envConfig: EnvConfigType;
  absServers: ABSServer[];
  opdsCatalogs: OPDSCatalog[];
}

const byStrategy = (strategy: KOSyncStrategy | undefined, kinds: FlowKind[]) => ({
  sources: strategy === 'send' ? [] : kinds,
  sinks: strategy === 'receive' ? [] : kinds,
});

const fromResult = ({ success, message }: { success: boolean; message?: string }) => ({
  ok: success,
  message,
});

const fromToken = ({ valid, isNetworkError }: { valid: boolean; isNetworkError?: boolean }) => ({
  ok: valid,
  message: valid ? undefined : isNetworkError ? _('Server unreachable') : _('Sign-in expired'),
});

const passes = (ok: boolean) => ({ ok, message: ok ? undefined : _('Server unreachable') });

const readingConnectors = ({ settings, envConfig }: ConnectorContext): FlowConnector[] => {
  const connectors: FlowConnector[] = [];
  const {
    kosync,
    bookorbit,
    grimmory,
    readwise,
    hardcover,
    pagebound,
    neodb,
    anilist,
    notion,
    obsidian,
  } = settings;

  if (kosync?.enabled && kosync.username) {
    connectors.push({
      id: 'kosync',
      title: _('KOReader'),
      ...byStrategy(kosync.strategy, ['progress']),
      check: async () => fromResult(await new KOSyncClient({ ...kosync }).checkConnection()),
    });
  }
  if (bookorbit?.enabled) {
    // An API key alone can't sync either.
    const hasLogin = !!bookorbit.userkey;
    const progress =
      hasLogin && bookorbit.syncProgress ? byStrategy(bookorbit.strategy, ['progress']) : null;
    const notes: FlowKind[] = hasLogin && bookorbit.syncNotes ? ['notes'] : [];
    connectors.push({
      id: 'bookorbit',
      title: _('BookOrbit'),
      sources: [...(progress?.sources ?? []), ...notes],
      sinks: [...(progress?.sinks ?? []), ...notes],
      check: async () => {
        const { success, message, capabilities } = await new BookOrbitClient(bookorbit).connect();
        // No capabilities means no plugin API: progress works without it, notes don't.
        return { ok: success && !(capabilities?.length === 0 && bookorbit.syncNotes), message };
      },
    });
  }
  const grimmoryAccount = grimmory?.enabled && grimmoryConnection(grimmory);
  if (grimmoryAccount) {
    const progress = grimmory.syncProgress ? byStrategy(grimmory.strategy, ['progress']) : null;
    const notes: FlowKind[] = grimmory.syncNotes ? ['notes'] : [];
    connectors.push({
      id: 'grimmory',
      title: _('Grimmory'),
      sources: [...(progress?.sources ?? []), ...notes],
      sinks: [...(progress?.sinks ?? []), ...notes],
      check: async () => fromResult(await new GrimmoryClient(grimmoryAccount).checkConnection()),
    });
  }
  if (readwise?.enabled && readwise.accessToken) {
    connectors.push({
      id: 'readwise',
      title: _('Readwise'),
      sources: [],
      sinks: ['notes'],
      check: async () => fromToken(await new ReadwiseClient(readwise).validateToken()),
    });
  }
  if (hardcover?.enabled && isHardcoverConnected(hardcover)) {
    connectors.push({
      id: 'hardcover',
      title: _('Hardcover'),
      sources: ['progress'],
      sinks: ['progress', 'notes'],
      check: async () => {
        const mapStore = new HardcoverSyncMapStore(await envConfig.getAppService());
        const tokens = createHardcoverTokenStore(envConfig);
        await new HardcoverClient(hardcover, mapStore, tokens).checkConnection();
        return { ok: true };
      },
    });
  }
  if (isTauriAppPlatform() && pagebound?.enabled && pagebound.refreshToken) {
    connectors.push({
      id: 'pagebound',
      title: _('Pagebound'),
      sources: [],
      sinks: ['progress'],
      check: async () => {
        await new PageboundClient(pagebound, async (session: PageboundSession) => {
          const store = useSettingsStore.getState();
          const current = store.settings.pagebound;
          // Same guard as a push: skip a renewal the user signed out of meanwhile.
          if (!current?.enabled || current.refreshToken !== pagebound.refreshToken) return;
          const next = { ...store.settings, pagebound: { ...current, ...session } };
          store.setSettings(next);
          await store.saveSettings(envConfig, next);
        }).checkConnection();
        return { ok: true };
      },
    });
  }
  if (neodb?.enabled && neodb.accessToken) {
    connectors.push({
      id: 'neodb',
      title: _('NeoDB'),
      sources: [],
      sinks: ['progress', 'notes'],
      check: async () => {
        await new NeoDBClient(neodb).getMe();
        return { ok: true };
      },
    });
  }
  if (anilist?.enabled && anilist.accessToken) {
    connectors.push({
      id: 'anilist',
      title: _('AniList'),
      sources: [],
      sinks: ['progress'],
      check: async () => {
        await new AniListClient(anilist.accessToken).getUsername();
        return { ok: true };
      },
    });
  }
  if (notion?.enabled && notion.accessToken && notion.databaseId) {
    connectors.push({
      id: 'notion',
      title: _('Notion'),
      sources: [],
      sinks: ['notes'],
      check: async () => fromToken(await new NotionClient(notion).validateToken()),
    });
  }
  if (obsidian?.enabled && obsidian.folder) {
    connectors.push({
      id: 'obsidian',
      title: _('Obsidian'),
      sources: [],
      sinks: ['notes'],
      check: async () => {
        const appService = await envConfig.getAppService();
        const ok = await appService.isDirectory(obsidian.folder, 'None');
        return { ok, message: ok ? undefined : _('Folder not available') };
      },
    });
  }
  return connectors;
};

const cloudConnectors = ({ settings, signedIn, plan }: ConnectorContext): FlowConnector[] => {
  const connectors: FlowConnector[] = [];
  if (signedIn && isReadestCloudEnabled(settings)) {
    const kinds: FlowKind[] = [
      ...(isSyncCategoryEnabled('configs') ? (['progress'] as const) : []),
      ...(isSyncCategoryEnabled('notes') ? (['notes'] as const) : []),
      ...(isSyncCategoryEnabled('books') ? (['books'] as const) : []),
    ];
    connectors.push({
      id: 'readest-cloud',
      title: _('Readest Cloud'),
      sources: kinds,
      sinks: kinds,
      // Asks for changes from now on: there are none, so nothing is transferred.
      check: async () => {
        await new SyncClient().pullChanges(Date.now(), 'books', undefined, undefined, 1);
        return { ok: true };
      },
    });
  }
  // Only iCloud is left out where it can't run. The others are still set up when
  // their web token is gone, and their check says so.
  const backends = getActiveFileSyncBackends(settings, plan).filter(
    (kind) => kind !== 'icloud' || canBackendRun(kind),
  );
  for (const kind of backends) {
    const slice = settings[settingsKeyForBackend(kind)];
    const kinds: FlowKind[] = [
      ...((slice?.syncProgress ?? true) ? (['progress'] as const) : []),
      ...((slice?.syncNotes ?? true) ? (['notes'] as const) : []),
      ...((slice?.syncBooks ?? false) ? (['books'] as const) : []),
    ];
    connectors.push({
      id: kind,
      title: cloudProviderDisplayName(kind),
      ...byStrategy(slice?.strategy, kinds),
      check: async () =>
        canBackendRun(kind)
          ? passes(await checkFileSyncBackend(kind, settings))
          : { ok: false, message: _('Sign-in expired') },
    });
  }
  return connectors;
};

const contentConnectors = (ctx: ConnectorContext): FlowConnector[] => {
  const connectors: FlowConnector[] = [];
  const servers = ctx.absServers.filter((server) => !server.deletedAt && !server.disabled);
  if (servers.length > 0) {
    connectors.push({
      id: 'audiobookshelf',
      title: _('Audiobookshelf'),
      sources: ['books', 'progress'],
      sinks: ['progress'],
      check: async () => {
        const appService = await ctx.envConfig.getAppService();
        await Promise.all(servers.map((server) => createAbsClient(appService, server).getMe()));
        return { ok: true };
      },
    });
  }
  const catalogs = ctx.opdsCatalogs.filter((catalog) => !catalog.deletedAt && !catalog.disabled);
  if (catalogs.length > 0) {
    connectors.push({
      id: 'opds',
      title: _('OPDS Catalogs'),
      sources: ['books'],
      sinks: [],
      check: async () => passes((await Promise.all(catalogs.map(checkCatalogFeed))).every(Boolean)),
    });
  }
  if (ctx.signedIn && isInboxDrainEnabled()) {
    connectors.push({
      id: 'send',
      title: _('Send to Readest'),
      sources: ['books'],
      sinks: [],
      // Lists the inbox rather than calling /send/inbox/claim: a claim leases
      // the oldest item and can't be handed back. The drainer reports real claims.
      check: async () => {
        await fetchWithAuth(`${getAPIBaseUrl()}/send/inbox`, { method: 'GET' });
        return { ok: true };
      },
    });
  }
  if (isTauriAppPlatform() && isLocalSendEnabled()) {
    connectors.push({
      id: 'localsend',
      title: _('Nearby BookDrop'),
      sources: ['books'],
      sinks: ['books'],
      check: async () => ({
        ok: !!useLocalSendStore.getState().status?.running,
        message: useLocalSendStore.getState().status?.running ? undefined : _('Not running'),
      }),
    });
  }
  return connectors;
};

/** Every integration set up on this device with something to carry. */
export const getFlowConnectors = (ctx: ConnectorContext): FlowConnector[] =>
  [...readingConnectors(ctx), ...cloudConnectors(ctx), ...contentConnectors(ctx)].filter(
    (connector) => connector.sources.length > 0 || connector.sinks.length > 0,
  );

export const runConnectionCheck = async (connector: FlowConnector) => {
  try {
    recordConnectionCheck(connector.id, await connector.check());
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    recordConnectionCheck(connector.id, { ok: false, message });
  }
};
