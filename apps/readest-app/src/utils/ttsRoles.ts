import type { TTSRoles } from '@/services/tts/types';

/**
 * A book's characters cross devices: who speaks in it doesn't depend on the
 * screen. They move whole on their own clock, as a config's `updatedAt` moves
 * with every page turn. Returns the remote ones when they were changed later or
 * this device never had any, else null: a removal is a change, a peer without
 * any has no say.
 */
export const pickNewerTTSRoles = (local?: TTSRoles, remote?: TTSRoles): TTSRoles | null =>
  remote && (!local || (remote.updatedAt ?? 0) > (local.updatedAt ?? 0)) ? remote : null;
