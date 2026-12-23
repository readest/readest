// @vitest-environment node
import { describe, test, expect, beforeEach, vi } from 'vitest';
import { useCustomOPDSStore } from '@/store/customOPDSStore';
import { useSettingsStore } from '@/store/settingsStore';
import {
  computeOpdsCatalogContentId,
  opdsCatalogAdapter,
} from '@/services/sync/adapters/opdsCatalog';
import { hlcPack, mergeReplica, removeReplica, setField } from '@/libs/crdt';
import type { FieldsObject, Hlc, ReplicaRow } from '@/types/replica';
import type { OPDSCatalog } from '@/types/opds';
import type { SystemSettings } from '@/types/settings';
import type { EnvConfigType } from '@/services/environment';

// Replica-publish helpers fan out to the network — stub them so tests
// stay hermetic. We assert they fire for upserts/deletes via spies.
vi.mock('@/services/sync/replicaPublish', () => ({
  publishReplicaUpsert: vi.fn(),
  publishReplicaDelete: vi.fn(),
}));

import { publishReplicaUpsert, publishReplicaDelete } from '@/services/sync/replicaPublish';

const makeEnvConfig = (): EnvConfigType =>
  ({
    getAppService: vi.fn(),
  }) as unknown as EnvConfigType;

const makeSettings = (overrides: Partial<SystemSettings> = {}): SystemSettings =>
  ({
    opdsCatalogs: [],
    ...overrides,
  }) as unknown as SystemSettings;

beforeEach(() => {
  useCustomOPDSStore.setState({ catalogs: [], loading: false });
  useSettingsStore.setState({
    settings: makeSettings(),
    setSettings: (s: SystemSettings) => useSettingsStore.setState({ settings: s }),
    saveSettings: vi.fn(),
  } as unknown as ReturnType<typeof useSettingsStore.getState>);
  vi.clearAllMocks();
});

describe('customOPDSStore', () => {
  describe('addCatalog', () => {
    test('allows self-signed certificates for a newly added catalog unless asked not to', () => {
      const store = useCustomOPDSStore.getState();
      const plain = store.addCatalog({ id: 'a', name: 'A', url: 'https://a.example.com/opds' });
      const strict = store.addCatalog({
        id: 'b',
        name: 'B',
        url: 'https://b.example.com/opds',
        allowSelfSignedCert: false,
      });
      expect(plain.allowSelfSignedCert).toBe(true);
      expect(strict.allowSelfSignedCert).toBe(false);
    });

    test('mints a contentId from the URL when one is not provided', () => {
      const cat = useCustomOPDSStore.getState().addCatalog({
        id: 'local-1',
        name: 'My Library',
        url: 'https://example.com/opds',
      });
      expect(cat.contentId).toBe(computeOpdsCatalogContentId('https://example.com/opds'));
      expect(cat.addedAt).toBeGreaterThan(0);
    });

    test('publishes the upsert via replicaPublish', () => {
      useCustomOPDSStore.getState().addCatalog({
        id: 'local-1',
        name: 'My Library',
        url: 'https://example.com/opds',
      });
      expect(publishReplicaUpsert).toHaveBeenCalledTimes(1);
      const [kind] = (publishReplicaUpsert as unknown as ReturnType<typeof vi.fn>).mock.calls[0]!;
      expect(kind).toBe('opds_catalog');
    });

    test('re-adding a soft-deleted entry mints a reincarnation token', () => {
      const first = useCustomOPDSStore.getState().addCatalog({
        id: 'l1',
        name: 'L1',
        url: 'https://example.com/opds',
      });
      useCustomOPDSStore.getState().removeCatalog(first.id);
      vi.clearAllMocks();
      const revived = useCustomOPDSStore.getState().addCatalog({
        id: 'l2',
        name: 'L1 again',
        url: 'https://example.com/opds',
      });
      expect(revived.deletedAt).toBeUndefined();
      expect(revived.reincarnation).toBeTruthy();
      expect(publishReplicaUpsert).toHaveBeenCalledTimes(1);
    });

    test('re-adding after a restart (local tombstone stripped) still revives the server row', async () => {
      // Reporter scenario (#5180): the catalog carries a server-side
      // tombstone (from a prior delete on this or another device). After
      // an app restart the local tombstone is gone — saveCustomOPDSCatalogs
      // strips deletedAt entries from persisted settings — so addCatalog
      // sees no in-memory entry and, before this fix, never minted a
      // reincarnation token. Under CRDT remove-wins the re-added catalog
      // then loses to the tombstone and vanishes on the next pull. The
      // re-add must reincarnate even though no local tombstone survives.
      const env = makeEnvConfig();
      const first = useCustomOPDSStore.getState().addCatalog({
        id: 'l1',
        name: 'L1',
        url: 'https://example.com/opds',
      });
      useCustomOPDSStore.getState().removeCatalog(first.id);
      await useCustomOPDSStore.getState().saveCustomOPDSCatalogs(env);
      // The tombstone did not survive persistence...
      expect(useSettingsStore.getState().settings.opdsCatalogs).toHaveLength(0);

      // ...so a restart hydrates an empty store.
      useCustomOPDSStore.setState({ catalogs: [], loading: false });
      await useCustomOPDSStore.getState().loadCustomOPDSCatalogs(env);
      expect(useCustomOPDSStore.getState().catalogs).toHaveLength(0);

      vi.clearAllMocks();
      const revived = useCustomOPDSStore.getState().addCatalog({
        id: 'l2',
        name: 'L1 again',
        url: 'https://example.com/opds',
      });
      expect(revived.deletedAt).toBeUndefined();
      expect(revived.reincarnation).toBeTruthy();
      // The published upsert must carry the reincarnation token so the
      // server-side tombstone is revived rather than winning again.
      const call = (publishReplicaUpsert as unknown as ReturnType<typeof vi.fn>).mock.calls[0]!;
      expect(call[3]).toBeTruthy();
    });
  });

  // Re-adding a removed catalog revives its server row, where a field the
  // upsert leaves out keeps its old value: an add that says nothing about
  // auto-download (a popular catalog, Add to My Catalogs) would bring back a
  // switch the reader had on before (#8864).
  test('addCatalog publishes the auto-download switches as false when left out', () => {
    useCustomOPDSStore.getState().addCatalog({
      id: 'p1',
      name: 'Popular',
      url: 'https://popular.example.com/opds',
    });

    const call = vi.mocked(publishReplicaUpsert).mock.calls.at(-1)!;
    expect(call[1]).toMatchObject({
      autoDownload: false,
      showNew: false,
      redownloadUpdated: false,
    });
  });

  // The round trip: the server merges a row field by field, newest stamp
  // winning, so the re-added row must carry the switches to override them.
  // mergeReplica is the client copy of the server's merge.
  test('a removed catalog added again pulls back with its switches off', () => {
    const url = 'https://popular.example.com/opds';
    const row = (catalog: OPDSCatalog, ms: number): ReplicaRow => {
      const t = hlcPack(ms, 0, 'dev') as Hlc;
      let fields: FieldsObject = {};
      for (const [key, value] of Object.entries(opdsCatalogAdapter.pack(catalog))) {
        fields = setField(fields, key, value, t, 'dev');
      }
      return {
        user_id: 'u1',
        kind: 'opds_catalog',
        replica_id: catalog.contentId!,
        fields_jsonb: fields,
        manifest_jsonb: null,
        deleted_at_ts: null,
        reincarnation: catalog.reincarnation ?? null,
        updated_at_ts: t,
        schema_version: 1,
      };
    };
    const store = useCustomOPDSStore.getState();
    const before = store.addCatalog({
      id: 'p1',
      name: 'Popular',
      url,
      autoDownload: true,
      redownloadUpdated: true,
    });
    let server = row(before, 1000);
    store.removeCatalog(before.id);
    server = removeReplica(server, hlcPack(2000, 0, 'dev') as Hlc);

    const readded = useCustomOPDSStore.getState().addCatalog({ id: 'p2', name: 'Popular', url });
    const pulled = opdsCatalogAdapter.unpackRow(mergeReplica(server, row(readded, 3000)), '');

    expect(pulled).not.toBeNull();
    expect(pulled!.autoDownload).toBeFalsy();
    expect(pulled!.redownloadUpdated).toBeFalsy();
  });

  // #8711: adding a catalog that is already there replaces it; the token from
  // its sign-in, kept only on this device, stays.
  describe('addCatalog over an existing catalog', () => {
    test('keeps its sign-in token', () => {
      const { addCatalog } = useCustomOPDSStore.getState();
      addCatalog({ id: 'l1', name: 'Shelf', url: 'https://example.com/opds', accessToken: 'AT' });
      const again = addCatalog({ id: 'l2', name: 'Shelf', url: 'https://EXAMPLE.com/opds' });
      expect(again.accessToken).toBe('AT');
      expect(useCustomOPDSStore.getState().catalogs).toHaveLength(1);
    });

    // Removing a catalog is how its sign-in ends.
    test('not once it was removed', () => {
      const { addCatalog, removeCatalog } = useCustomOPDSStore.getState();
      const cat = addCatalog({
        id: 'l1',
        name: 'Shelf',
        url: 'https://example.com/opds',
        accessToken: 'AT',
      });
      removeCatalog(cat.id);
      const again = addCatalog({ id: 'l2', name: 'Shelf', url: 'https://example.com/opds' });
      expect(again.accessToken).toBeUndefined();
    });
  });

  describe('updateCatalog', () => {
    test('publishes the upsert for non-URL patches', () => {
      const cat = useCustomOPDSStore.getState().addCatalog({
        id: 'local-1',
        name: 'Old',
        url: 'https://example.com/opds',
      });
      const oldContentId = cat.contentId;
      vi.clearAllMocks();
      const updated = useCustomOPDSStore.getState().updateCatalog(cat.id, { name: 'New' });
      expect(updated!.name).toBe('New');
      expect(updated!.contentId).toBe(oldContentId);
      expect(publishReplicaUpsert).toHaveBeenCalledTimes(1);
    });

    test('changing the URL recomputes contentId', () => {
      const cat = useCustomOPDSStore.getState().addCatalog({
        id: 'local-1',
        name: 'Cat',
        url: 'https://example.com/opds',
      });
      const updated = useCustomOPDSStore
        .getState()
        .updateCatalog(cat.id, { url: 'https://other.example/opds' });
      expect(updated!.contentId).toBe(computeOpdsCatalogContentId('https://other.example/opds'));
      expect(updated!.contentId).not.toBe(cat.contentId);
    });

    // #8711: the sign-in token belongs to the catalog's origin; an edit that
    // moves the catalog elsewhere would hand it to the new host.
    test('drops the sign-in token when the URL moves to another origin', () => {
      const { addCatalog, updateCatalog } = useCustomOPDSStore.getState();
      const cat = addCatalog({
        id: 'l1',
        name: 'Shelf',
        url: 'https://example.com/opds',
        accessToken: 'AT',
      });
      expect(updateCatalog(cat.id, { name: 'My shelf' })!.accessToken).toBe('AT');
      expect(updateCatalog(cat.id, { url: 'https://example.com/opds/v2' })!.accessToken).toBe('AT');
      expect(
        updateCatalog(cat.id, { url: 'https://other.example/opds' })!.accessToken,
      ).toBeUndefined();
    });

    test('no-op on tombstoned entry', () => {
      const cat = useCustomOPDSStore.getState().addCatalog({
        id: 'l1',
        name: 'L1',
        url: 'https://example.com/opds',
      });
      useCustomOPDSStore.getState().removeCatalog(cat.id);
      vi.clearAllMocks();
      const out = useCustomOPDSStore.getState().updateCatalog(cat.id, { name: 'X' });
      expect(out).toBeUndefined();
      expect(publishReplicaUpsert).not.toHaveBeenCalled();
    });
  });

  describe('removeCatalog', () => {
    test('soft-deletes and publishes the tombstone', () => {
      const cat = useCustomOPDSStore.getState().addCatalog({
        id: 'l1',
        name: 'L1',
        url: 'https://example.com/opds',
      });
      vi.clearAllMocks();
      const removed = useCustomOPDSStore.getState().removeCatalog(cat.id);
      expect(removed).toBe(true);
      const stored = useCustomOPDSStore.getState().getCatalog(cat.id);
      expect(stored?.deletedAt).toBeGreaterThan(0);
      expect(publishReplicaDelete).toHaveBeenCalledWith('opds_catalog', cat.contentId);
    });

    test('returns false when id is unknown', () => {
      expect(useCustomOPDSStore.getState().removeCatalog('nope')).toBe(false);
    });
  });

  describe('applyRemoteCatalog', () => {
    test('inserts when the contentId is unknown locally', () => {
      const cat: OPDSCatalog = {
        id: 'remote-cid',
        contentId: 'remote-cid',
        name: 'Remote',
        url: 'https://remote.example/opds',
        addedAt: 1700000000000,
      };
      useCustomOPDSStore.getState().applyRemoteCatalog(cat);
      const stored = useCustomOPDSStore.getState().findByContentId('remote-cid');
      expect(stored?.name).toBe('Remote');
      expect(publishReplicaUpsert).not.toHaveBeenCalled();
    });

    test('preserves local username/password when overlaying a remote update', () => {
      const local = useCustomOPDSStore.getState().addCatalog({
        id: 'l1',
        name: 'Local',
        url: 'https://example.com/opds',
        username: 'alice',
        password: 'hunter2',
      });
      vi.clearAllMocks();
      useCustomOPDSStore.getState().applyRemoteCatalog({
        id: local.contentId!,
        contentId: local.contentId,
        name: 'Renamed remotely',
        url: 'https://example.com/opds',
        addedAt: 1700000001000,
      });
      const merged = useCustomOPDSStore.getState().findByContentId(local.contentId!);
      expect(merged?.name).toBe('Renamed remotely');
      expect(merged?.username).toBe('alice');
      expect(merged?.password).toBe('hunter2');
      expect(publishReplicaUpsert).not.toHaveBeenCalled();
    });

    // #8711: the token from an OPDS sign-in never syncs, so a remote update
    // can't carry it and must not drop it.
    test('keeps the device-local sign-in token when overlaying a remote update', () => {
      const local = useCustomOPDSStore.getState().addCatalog({
        id: 'l1',
        name: 'Local',
        url: 'https://example.com/opds',
        accessToken: 'AT',
      });
      useCustomOPDSStore.getState().applyRemoteCatalog({
        id: local.contentId!,
        contentId: local.contentId,
        name: 'Renamed remotely',
        url: 'https://example.com/opds',
      });
      const merged = useCustomOPDSStore.getState().findByContentId(local.contentId!);
      expect(merged?.name).toBe('Renamed remotely');
      expect(merged?.accessToken).toBe('AT');
    });

    // Removing a catalog ends its sign-in, even if a pull revives the row.
    test('brings back no sign-in token for a catalog removed here', () => {
      const { addCatalog, removeCatalog, applyRemoteCatalog, findByContentId } =
        useCustomOPDSStore.getState();
      const local = addCatalog({
        id: 'l1',
        name: 'Local',
        url: 'https://example.com/opds',
        accessToken: 'AT',
      });
      removeCatalog(local.id);
      applyRemoteCatalog({
        id: local.contentId!,
        contentId: local.contentId,
        name: 'Local',
        url: 'https://example.com/opds',
      });
      expect(findByContentId(local.contentId!)?.accessToken).toBeUndefined();
    });
  });

  describe('softDeleteByContentId', () => {
    test('marks the matching entry as deleted without re-publishing', () => {
      const cat = useCustomOPDSStore.getState().addCatalog({
        id: 'l1',
        name: 'L1',
        url: 'https://example.com/opds',
      });
      vi.clearAllMocks();
      useCustomOPDSStore.getState().softDeleteByContentId(cat.contentId!);
      const stored = useCustomOPDSStore.getState().findByContentId(cat.contentId!);
      expect(stored?.deletedAt).toBeGreaterThan(0);
      expect(publishReplicaDelete).not.toHaveBeenCalled();
    });
  });

  describe('getAvailableCatalogs ordering', () => {
    const seed = (catalogs: OPDSCatalog[]) =>
      useCustomOPDSStore.setState({ catalogs, loading: false });

    test('sorts manually placed catalogs by ascending sortOrder', () => {
      seed([
        { id: 'a', name: 'A', url: 'https://a.example/opds', addedAt: 3, sortOrder: 2 },
        { id: 'b', name: 'B', url: 'https://b.example/opds', addedAt: 2, sortOrder: 0 },
        { id: 'c', name: 'C', url: 'https://c.example/opds', addedAt: 1, sortOrder: 1 },
      ]);
      expect(
        useCustomOPDSStore
          .getState()
          .getAvailableCatalogs()
          .map((c) => c.id),
      ).toEqual(['b', 'c', 'a']);
    });

    test('keeps the legacy newest-first order when nothing has been dragged', () => {
      seed([
        { id: 'old', name: 'Old', url: 'https://old.example/opds', addedAt: 1 },
        { id: 'new', name: 'New', url: 'https://new.example/opds', addedAt: 3 },
        { id: 'mid', name: 'Mid', url: 'https://mid.example/opds', addedAt: 2 },
      ]);
      expect(
        useCustomOPDSStore
          .getState()
          .getAvailableCatalogs()
          .map((c) => c.id),
      ).toEqual(['new', 'mid', 'old']);
    });

    test('a freshly added catalog still lands on top of a manually ordered list', () => {
      seed([
        { id: 'a', name: 'A', url: 'https://a.example/opds', addedAt: 1, sortOrder: 0 },
        { id: 'b', name: 'B', url: 'https://b.example/opds', addedAt: 2, sortOrder: 1 },
      ]);
      useCustomOPDSStore
        .getState()
        .addCatalog({ id: 'fresh', name: 'Fresh', url: 'https://fresh.example/opds' });
      expect(
        useCustomOPDSStore
          .getState()
          .getAvailableCatalogs()
          .map((c) => c.id),
      ).toEqual(['fresh', 'a', 'b']);
    });

    test('excludes tombstoned entries regardless of sortOrder', () => {
      seed([
        { id: 'a', name: 'A', url: 'https://a.example/opds', addedAt: 1, sortOrder: 0 },
        {
          id: 'dead',
          name: 'Dead',
          url: 'https://dead.example/opds',
          addedAt: 2,
          sortOrder: 1,
          deletedAt: 5,
        },
      ]);
      expect(
        useCustomOPDSStore
          .getState()
          .getAvailableCatalogs()
          .map((c) => c.id),
      ).toEqual(['a']);
    });
  });

  describe('reorderCatalogs', () => {
    const seedThree = () => {
      useCustomOPDSStore.setState({
        catalogs: [
          { id: 'a', contentId: 'ca', name: 'A', url: 'https://a.example/opds', addedAt: 3 },
          { id: 'b', contentId: 'cb', name: 'B', url: 'https://b.example/opds', addedAt: 2 },
          { id: 'c', contentId: 'cc', name: 'C', url: 'https://c.example/opds', addedAt: 1 },
        ],
        loading: false,
      });
    };

    test('stamps sortOrder 0..n-1 in the given id order', () => {
      seedThree();
      useCustomOPDSStore.getState().reorderCatalogs(['c', 'a', 'b']);
      const ordered = useCustomOPDSStore.getState().getAvailableCatalogs();
      expect(ordered.map((c) => c.id)).toEqual(['c', 'a', 'b']);
      expect(ordered.map((c) => c.sortOrder)).toEqual([0, 1, 2]);
    });

    test('publishes one upsert per catalog so the order syncs cross-device', () => {
      seedThree();
      vi.clearAllMocks();
      useCustomOPDSStore.getState().reorderCatalogs(['c', 'a', 'b']);
      expect(publishReplicaUpsert).toHaveBeenCalledTimes(3);
    });

    test('ignores unknown ids and leaves omitted catalogs trailing in their prior order', () => {
      seedThree();
      useCustomOPDSStore.getState().reorderCatalogs(['b', 'nope']);
      const ordered = useCustomOPDSStore.getState().getAvailableCatalogs();
      expect(ordered.map((c) => c.id)).toEqual(['b', 'a', 'c']);
      expect(ordered.map((c) => c.sortOrder)).toEqual([0, 1, 2]);
    });

    test('does not stamp tombstoned entries', () => {
      seedThree();
      useCustomOPDSStore.getState().removeCatalog('b');
      vi.clearAllMocks();
      useCustomOPDSStore.getState().reorderCatalogs(['c', 'b', 'a']);
      expect(useCustomOPDSStore.getState().getCatalog('b')!.sortOrder).toBeUndefined();
      expect(
        useCustomOPDSStore
          .getState()
          .getAvailableCatalogs()
          .map((c) => c.id),
      ).toEqual(['c', 'a']);
      expect(publishReplicaUpsert).toHaveBeenCalledTimes(2);
    });
  });

  describe('saveCustomOPDSCatalogs', () => {
    test('strips tombstoned entries from the persisted settings list', async () => {
      const live = useCustomOPDSStore.getState().addCatalog({
        id: 'l1',
        name: 'Live',
        url: 'https://example.com/opds',
      });
      const dead = useCustomOPDSStore.getState().addCatalog({
        id: 'l2',
        name: 'Dead',
        url: 'https://other.example/opds',
      });
      useCustomOPDSStore.getState().removeCatalog(dead.id);
      await useCustomOPDSStore.getState().saveCustomOPDSCatalogs(makeEnvConfig());
      const persisted = useSettingsStore.getState().settings.opdsCatalogs!;
      expect(persisted).toHaveLength(1);
      expect(persisted[0]!.id).toBe(live.id);
    });
  });

  describe('loadCustomOPDSCatalogs', () => {
    test('backfills contentId on legacy entries and republishes them', async () => {
      const legacy: OPDSCatalog = {
        id: 'legacy-1',
        name: 'Legacy',
        url: 'https://legacy.example/opds',
      };
      useSettingsStore.setState({
        settings: makeSettings({ opdsCatalogs: [legacy] }),
      } as unknown as ReturnType<typeof useSettingsStore.getState>);
      await useCustomOPDSStore.getState().loadCustomOPDSCatalogs(makeEnvConfig());
      const inMemory = useCustomOPDSStore.getState().getCatalog('legacy-1')!;
      expect(inMemory.contentId).toBe(computeOpdsCatalogContentId('https://legacy.example/opds'));
      expect(publishReplicaUpsert).toHaveBeenCalledTimes(1);
    });

    test('preserves the existing array order via descending addedAt timestamps', async () => {
      const legacy: OPDSCatalog[] = [
        { id: 'a', name: 'Alpha', url: 'https://a.example/opds' },
        { id: 'b', name: 'Bravo', url: 'https://b.example/opds' },
        { id: 'c', name: 'Charlie', url: 'https://c.example/opds' },
      ];
      useSettingsStore.setState({
        settings: makeSettings({ opdsCatalogs: legacy }),
      } as unknown as ReturnType<typeof useSettingsStore.getState>);
      await useCustomOPDSStore.getState().loadCustomOPDSCatalogs(makeEnvConfig());
      const ordered = useCustomOPDSStore.getState().getAvailableCatalogs();
      expect(ordered.map((c) => c.id)).toEqual(['a', 'b', 'c']);
      // Strict descending — first entry strictly newer than next.
      expect(ordered[0]!.addedAt!).toBeGreaterThan(ordered[1]!.addedAt!);
      expect(ordered[1]!.addedAt!).toBeGreaterThan(ordered[2]!.addedAt!);
    });

    test('hydrates without backfilling when entries already carry contentId', async () => {
      useSettingsStore.setState({
        settings: makeSettings({
          opdsCatalogs: [
            {
              id: 'a',
              contentId: 'a',
              name: 'A',
              url: 'https://example.com/opds',
              addedAt: 1700000000000,
            },
          ],
        }),
      } as unknown as ReturnType<typeof useSettingsStore.getState>);
      await useCustomOPDSStore.getState().loadCustomOPDSCatalogs(makeEnvConfig());
      expect(publishReplicaUpsert).not.toHaveBeenCalled();
      expect(useCustomOPDSStore.getState().catalogs).toHaveLength(1);
    });
  });
});
