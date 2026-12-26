import { saveViewSettings } from '@/helpers/settings';
import type { EnvConfigType } from '@/services/environment';
import type { TTSRoles } from '@/services/tts/types';
import { useReaderStore } from '@/store/readerStore';
import { laterThan } from '@/utils/ttsRoles';

/** Saves a book's characters with the time they sync on (pickNewerTTSRoles). */
export const saveTTSRoles = (envConfig: EnvConfigType, bookKey: string, roles: TTSRoles) => {
  const saved = useReaderStore.getState().getViewSettings(bookKey)?.ttsRoles;
  const updatedAt = laterThan(saved?.updatedAt);
  return saveViewSettings(envConfig, bookKey, 'ttsRoles', { ...roles, updatedAt }, true, false);
};
