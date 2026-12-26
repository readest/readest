import type { TTSRoles } from '@/services/tts/types';

/** The time of a change: later than what it replaces, even from a device whose clock is ahead. */
export const laterThan = (time?: number): number => Math.max(Date.now(), (time ?? 0) + 1);

/**
 * A book's characters cross devices: who speaks in it doesn't depend on the
 * screen. They move whole on their own clock, as a config's `updatedAt` moves
 * with every page turn. Returns the remote ones when they were changed later or
 * this device never had any, else null: a removal is a change, a peer without
 * any has no say.
 */
export const pickNewerTTSRoles = (local?: TTSRoles, remote?: TTSRoles): TTSRoles | null =>
  remote && (!local || (remote.updatedAt ?? 0) > (local.updatedAt ?? 0)) ? remote : null;
