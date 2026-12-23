import { create } from 'zustand';
import type { EnvConfigType } from '@/services/environment';
import type {
  TTSRoleCharacter,
  TTSRoleTable,
  TTSRoleVoice,
  TTSRoleVoicesConfig,
} from '@/types/book';
import { saveViewSettings } from '@/helpers/settings';
import { useBookDataStore } from './bookDataStore';
import {
  activeRoleTables,
  bookHashOf,
  createRoleCharacter,
  createRoleTable,
  normalizeRoleConfig,
  voiceForLang,
  type RoleVoiceSource,
} from '@/services/tts/roleStore';
import {
  cachedGlobalRoleData,
  loadGlobalRoleData,
  saveGlobalRoleData,
} from '@/services/tts/roleDataFile';

// Global character tables live in Data/tts-roles/roles.json; each book keeps
// only its master switch in its own config.json (viewSettings.ttsRoleVoices).
// Playback reads both directly from the stores so it never depends on the
// dialog being mounted.

const globalConfigOf = (): TTSRoleVoicesConfig => useTTSRoleStore.getState().globalConfig;

const rawBookConfigOf = (bookKey: string | null): { enabled?: boolean } | undefined => {
  if (!bookKey) return undefined;
  // Tests often stub the store as a plain hook; only a real store has getState.
  const store = useBookDataStore as typeof useBookDataStore & {
    getState?: () => {
      getConfig?: (
        key: string | null,
      ) => { viewSettings?: { ttsRoleVoices?: { enabled?: boolean } } } | null;
    };
  };
  const config = store.getState?.().getConfig?.(bookKey);
  return config?.viewSettings?.ttsRoleVoices;
};

type BookRoleSwitch = TTSRoleVoicesConfig & { bookKey?: string | null };

// Opt-in: a book that has never been configured stays off. The store's live
// copy records the book it belongs to, so the previous book's choice never
// carries over; the persisted view setting answers when a fresh session has
// not toggled this book yet.
export const isBookRoleEnabled = (
  state: { bookConfig: BookRoleSwitch },
  bookKey: string | null,
): boolean =>
  (!!bookKey && state.bookConfig.bookKey === bookKey && state.bookConfig.enabled === true) ||
  rawBookConfigOf(bookKey)?.enabled === true;

export const getBookRoleEnabled = (bookKey: string | null): boolean =>
  isBookRoleEnabled(useTTSRoleStore.getState(), bookKey);

export const getActiveRoleVoiceConfig = (
  bookKey: string | null,
): { enabled: boolean; tables: TTSRoleTable[] } => {
  const globalConfig = globalConfigOf();
  const enabled = getBookRoleEnabled(bookKey);
  return {
    enabled,
    tables: enabled ? activeRoleTables(globalConfig.tables, bookKey) : [],
  };
};

export const roleVoiceSignature = (bookKey: string | null): string => {
  const { tables } = getActiveRoleVoiceConfig(bookKey);
  return JSON.stringify(
    tables.map((table) => ({
      id: table.id,
      updatedAt: table.updatedAt,
      characters: table.characters.map((character) => [character.id, character.voiceByLang]),
    })),
  );
};

export const buildRoleVoiceSource = (bookKey: string | null): RoleVoiceSource | null => {
  const { enabled, tables } = getActiveRoleVoiceConfig(bookKey);
  if (!enabled || tables.length === 0) return null;
  const byId = new Map<string, TTSRoleCharacter>();
  for (const table of tables) {
    for (const character of table.characters) byId.set(character.id, character);
  }
  return {
    tables,
    voiceFor: (roleId, lang) => voiceForLang(byId.get(roleId), lang),
    signature: roleVoiceSignature(bookKey),
  };
};

interface TTSRoleStore {
  globalConfig: TTSRoleVoicesConfig;
  bookConfig: BookRoleSwitch;
  loadGlobalData: (envConfig: EnvConfigType | null) => Promise<void>;
  reloadGlobalData: (envConfig: EnvConfigType | null) => Promise<void>;
  setBookEnabled: (
    envConfig: EnvConfigType | null,
    bookKey: string | null,
    enabled: boolean,
  ) => void;
  addTable: (envConfig: EnvConfigType | null, bookKey: string | null, title: string) => void;
  updateTable: (envConfig: EnvConfigType | null, table: TTSRoleTable) => void;
  deleteTable: (envConfig: EnvConfigType | null, tableId: string) => void;
  addCharacter: (envConfig: EnvConfigType | null, tableId: string, name: string) => void;
  updateCharacter: (
    envConfig: EnvConfigType | null,
    tableId: string,
    characterId: string,
    patch: Partial<TTSRoleCharacter>,
  ) => void;
  deleteCharacter: (envConfig: EnvConfigType | null, tableId: string, characterId: string) => void;
  setCharacterVoice: (
    envConfig: EnvConfigType | null,
    tableId: string,
    characterId: string,
    lang: string,
    voice: TTSRoleVoice | null,
  ) => void;
}

export const useTTSRoleStore = create<TTSRoleStore>((set, get) => {
  const persistGlobal = (envConfig: EnvConfigType | null, config: TTSRoleVoicesConfig) => {
    set({ globalConfig: config });
    if (!envConfig) return;
    if (cachedGlobalRoleData() === null) {
      void loadGlobalRoleData(envConfig)
        .catch(() => {})
        .then(() => saveGlobalRoleData(envConfig, config));
      return;
    }
    saveGlobalRoleData(envConfig, config);
  };

  const persistBook = (
    envConfig: EnvConfigType | null,
    bookKey: string | null,
    config: TTSRoleVoicesConfig,
  ) => {
    set({ bookConfig: { ...config, bookKey } });
    if (!envConfig || !bookKey) return;
    void saveViewSettings(envConfig, bookKey, 'ttsRoleVoices', config, true, false, false);
  };

  const mutateTable = (
    envConfig: EnvConfigType | null,
    tableId: string,
    mutate: (table: TTSRoleTable) => TTSRoleTable,
  ) => {
    const tables = (get().globalConfig.tables ?? []).map((table) =>
      table.id === tableId ? { ...mutate(table), updatedAt: Date.now() } : table,
    );
    persistGlobal(envConfig, { tables });
  };

  return {
    globalConfig: normalizeRoleConfig(null),
    bookConfig: {},

    loadGlobalData: async (envConfig) => {
      if (!envConfig) return;
      const config = await loadGlobalRoleData(envConfig);
      set({ globalConfig: config });
    },

    reloadGlobalData: async (envConfig) => {
      if (!envConfig) return;
      const config = await loadGlobalRoleData(envConfig);
      set({ globalConfig: config });
    },

    setBookEnabled: (envConfig, bookKey, enabled) => persistBook(envConfig, bookKey, { enabled }),

    addTable: (envConfig, bookKey, title) => {
      const table = createRoleTable(title, bookKey ?? undefined);
      persistGlobal(envConfig, { tables: [...(get().globalConfig.tables ?? []), table] });
    },

    updateTable: (envConfig, table) => mutateTable(envConfig, table.id, () => table),

    deleteTable: (envConfig, tableId) =>
      persistGlobal(envConfig, {
        tables: (get().globalConfig.tables ?? []).filter((table) => table.id !== tableId),
      }),

    addCharacter: (envConfig, tableId, name) =>
      mutateTable(envConfig, tableId, (table) => ({
        ...table,
        characters: [...table.characters, createRoleCharacter(name)],
      })),

    updateCharacter: (envConfig, tableId, characterId, patch) =>
      mutateTable(envConfig, tableId, (table) => ({
        ...table,
        characters: table.characters.map((character) =>
          character.id === characterId ? { ...character, ...patch } : character,
        ),
      })),

    deleteCharacter: (envConfig, tableId, characterId) =>
      mutateTable(envConfig, tableId, (table) => ({
        ...table,
        characters: table.characters.filter((character) => character.id !== characterId),
      })),

    setCharacterVoice: (envConfig, tableId, characterId, lang, voice) =>
      mutateTable(envConfig, tableId, (table) => ({
        ...table,
        characters: table.characters.map((character) => {
          if (character.id !== characterId) return character;
          const code = String(lang || '')
            .split('-')[0]!
            .toLowerCase();
          const voiceByLang = { ...character.voiceByLang };
          if (!voice?.voiceUri) delete voiceByLang[code];
          else voiceByLang[code] = voice;
          return { ...character, voiceByLang };
        }),
      })),
  };
});

export { bookHashOf };
