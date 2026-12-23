import type { EnvConfigType } from '@/services/environment';
import { isTauriAppPlatform } from '@/services/environment';
import type { AppService } from '@/types/system';
import type { TTSRoleVoicesConfig } from '@/types/book';
import { emit, listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { normalizeRoleConfig } from '@/services/tts/roleStore';

// Character tables are a library-wide registry stored under the app's Data
// root, alongside library.json / vocabulary.json. Keeping them out of
// settings.json prevents an unrelated settings save from clobbering them.
// Each book keeps only its master switch in its own config.json.

export const ROLE_DATA_FILENAME = 'tts-roles/roles.json';
export const ROLE_DATA_EVENT = 'role-data-window-sync';

let fileConfigCache: TTSRoleVoicesConfig | null = null;

export const cachedGlobalRoleData = (): TTSRoleVoicesConfig | null => fileConfigCache;

export const setCachedGlobalRoleDataForTest = (config: TTSRoleVoicesConfig | null): void => {
  fileConfigCache = config;
};

const parseRoleData = (text: string | null | undefined): TTSRoleVoicesConfig | undefined => {
  if (!text || typeof text !== 'string' || text.trim().length === 0) return undefined;
  try {
    return normalizeRoleConfig(JSON.parse(text));
  } catch {
    return undefined;
  }
};

const readRoleDataFile = async (
  appService: AppService,
): Promise<TTSRoleVoicesConfig | undefined> => {
  for (const filename of [ROLE_DATA_FILENAME, `${ROLE_DATA_FILENAME}.bak`]) {
    try {
      const raw = (await appService.readFile(filename, 'Data', 'text')) as string;
      const config = parseRoleData(raw);
      if (config) {
        if (filename !== ROLE_DATA_FILENAME) {
          await appService.writeFile(ROLE_DATA_FILENAME, 'Data', JSON.stringify(config));
        }
        return config;
      }
    } catch {
      // Missing file or unreadable backend: try the next candidate.
    }
  }
  return undefined;
};

const writeRoleDataFile = async (
  appService: AppService,
  config: TTSRoleVoicesConfig,
): Promise<void> => {
  const jsonData = JSON.stringify(config);
  // .bak first, then the main file, so a power cut mid-write leaves a full copy.
  await appService.writeFile(`${ROLE_DATA_FILENAME}.bak`, 'Data', jsonData);
  await appService.writeFile(ROLE_DATA_FILENAME, 'Data', jsonData);
};

let roleDataWrites: Promise<void> = Promise.resolve();
export const saveGlobalRoleData = (envConfig: EnvConfigType, config: TTSRoleVoicesConfig): void => {
  fileConfigCache = config;
  roleDataWrites = roleDataWrites
    .catch(() => {})
    .then(async () => {
      const appService = await envConfig.getAppService();
      await writeRoleDataFile(appService, config);
      await broadcastRoleDataSaved();
    })
    .catch((err) => console.error('Failed to save the role data file:', err));
};

let roleDataLoadPromise: Promise<TTSRoleVoicesConfig> | null = null;
export const loadGlobalRoleData = (envConfig: EnvConfigType): Promise<TTSRoleVoicesConfig> => {
  roleDataLoadPromise ??= (async () => {
    const appService = await envConfig.getAppService();
    const config = (await readRoleDataFile(appService)) ?? normalizeRoleConfig(null);
    fileConfigCache = config;
    return config;
  })().catch((err) => {
    roleDataLoadPromise = null;
    throw err;
  });
  return roleDataLoadPromise;
};

export const initRoleDataSync = async (
  onExternalChange: () => void,
): Promise<UnlistenFn | undefined> => {
  if (isTauriAppPlatform()) {
    const currentLabel = getCurrentWindow().label;
    const unlisten = await listen<{ sourceLabel?: string }>(ROLE_DATA_EVENT, ({ payload }) => {
      if (!payload || payload.sourceLabel === currentLabel) return;
      onExternalChange();
    });
    return () => unlisten();
  }
  if (typeof BroadcastChannel !== 'undefined') {
    const channel = new BroadcastChannel(ROLE_DATA_EVENT);
    let currentLabel: string | undefined;
    try {
      currentLabel = getCurrentWindow().label;
    } catch {
      currentLabel = undefined;
    }
    channel.onmessage = ({ data }: MessageEvent<{ sourceLabel?: string }>) => {
      if (!data || data.sourceLabel === currentLabel) return;
      onExternalChange();
    };
    return () => channel.close();
  }
  return undefined;
};

const broadcastRoleDataSaved = async (): Promise<void> => {
  try {
    if (isTauriAppPlatform()) {
      await emit(ROLE_DATA_EVENT, { sourceLabel: getCurrentWindow().label });
    } else if (typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel(ROLE_DATA_EVENT);
      let sourceLabel: string | undefined;
      try {
        sourceLabel = getCurrentWindow().label;
      } catch {
        sourceLabel = undefined;
      }
      channel.postMessage({ sourceLabel });
      channel.close();
    }
  } catch (err) {
    console.warn('Failed to broadcast the role data save:', err);
  }
};

export const _resetRoleDataFileForTest = (): void => {
  fileConfigCache = null;
  roleDataLoadPromise = null;
  roleDataWrites = Promise.resolve();
};
