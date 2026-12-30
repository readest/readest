import { create } from 'zustand';
import type { AppService } from '@/types/system';
import type { OPDSCatalog } from '@/types/opds';
import { readBookshelves } from '@/services/bookshelves/state';
import { fetchShelfEntries, type OPDSShelfEntry } from '@/services/opds/shelf';
import { OPDS_SUBSCRIPTIONS_DIR } from '@/services/opds/types';
import { useSettingsStore } from './settingsStore';

interface OPDSShelfList {
  checkedAt: number;
  entries: OPDSShelfEntry[];
}

const FILE = `${OPDS_SUBSCRIPTIONS_DIR}/bookshelves.json`;
const CHECK_AFTER_MS = 60 * 60 * 1000;

export const findShelfCatalog = (catalogs: OPDSCatalog[] | undefined, catalogId?: string) =>
  catalogs?.find((c) => !c.deletedAt && catalogId && [c.contentId, c.id].includes(catalogId));

interface OPDSShelfState {
  /** What the catalog last listed, by bookshelf id. Kept on this device to show offline. */
  lists: Record<string, OPDSShelfList>;
  loaded: boolean;
  /** Reads what was kept on this device. */
  load: (appService: AppService) => Promise<void>;
  /** Reads the lists last checked over an hour ago, or all of them. */
  refresh: (appService: AppService, force?: boolean) => Promise<void>;
  /** Keeps the books of a list just put on the bookshelf. */
  add: (appService: AppService, shelfId: string, entries: OPDSShelfEntry[]) => Promise<void>;
}

let running: Promise<void> | null = null;

export const useOPDSShelfStore = create<OPDSShelfState>((set, get) => {
  const load = async (appService: AppService) => {
    if (get().loaded) return;
    let saved = {};
    try {
      if (await appService.exists(FILE, 'Data'))
        saved = JSON.parse((await appService.readFile(FILE, 'Data', 'text')) as string);
    } catch (error) {
      console.warn('OPDS: failed to load the bookshelf lists:', error);
    }
    set({ loaded: true, lists: { ...saved, ...get().lists } });
  };
  const setEntries = (shelfId: string, entries: OPDSShelfEntry[]) =>
    set({ lists: { ...get().lists, [shelfId]: { checkedAt: Date.now(), entries } } });
  const save = async (appService: AppService) => {
    await appService.createDir(OPDS_SUBSCRIPTIONS_DIR, 'Data', true);
    await appService.writeFile(FILE, 'Data', JSON.stringify(get().lists));
  };
  const check = async (appService: AppService, force: boolean) => {
    await load(appService);
    const before = get().lists;
    const { settings } = useSettingsStore.getState();
    const shelves = readBookshelves(settings).filter((shelf) => shelf.opds);
    for (const shelf of shelves) {
      const catalog = findShelfCatalog(settings.opdsCatalogs, shelf.opds!.catalogId);
      const list = get().lists[shelf.id];
      if (!shelf.enabled || catalog?.disabled) continue;
      if (!force && list && Date.now() - list.checkedAt < CHECK_AFTER_MS) continue;
      try {
        setEntries(shelf.id, await fetchShelfEntries(shelf.opds!, catalog, list?.entries));
      } catch (error) {
        console.warn(`OPDS: failed to check the list of "${shelf.name}":`, error);
      }
    }
    // Shelves may have been added or deleted meanwhile.
    const ids = readBookshelves(useSettingsStore.getState().settings).map(({ id }) => id);
    const lists = Object.fromEntries(
      Object.entries(get().lists).filter(([id]) => ids.includes(id)),
    );
    if (Object.keys(lists).length !== Object.keys(get().lists).length) set({ lists });
    if (get().lists !== before) await save(appService);
  };
  return {
    lists: {},
    loaded: false,
    load,
    refresh: async (appService, force = false) => {
      // The running check may skip lists that this one is to read.
      if (force) await running;
      await (running ??= check(appService, force).finally(() => (running = null)));
    },
    add: async (appService, shelfId, entries) => {
      await load(appService);
      setEntries(shelfId, entries);
      await save(appService);
    },
  };
});
