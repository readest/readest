import { saveViewSettings } from '@/helpers/settings';
import type { EnvConfigType } from '@/services/environment';
import type { TTSRoles } from '@/services/tts/types';

/** Saves a book's characters with the time they sync on (pickNewerTTSRoles). */
export const saveTTSRoles = (envConfig: EnvConfigType, bookKey: string, roles: TTSRoles) =>
  saveViewSettings(
    envConfig,
    bookKey,
    'ttsRoles',
    { ...roles, updatedAt: Date.now() },
    true,
    false,
  );
