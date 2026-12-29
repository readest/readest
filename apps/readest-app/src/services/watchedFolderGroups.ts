import { saveSysSettings } from '@/helpers/settings';
import type { EnvConfigType } from '@/services/environment';
import { useSettingsStore } from '@/store/settingsStore';
import type { SystemSettings } from '@/types/settings';
import { getFolderImportGroupName, joinScannedPath } from '@/utils/path';

/** Whether `name` is the group `parent` or nested under it ('' is the library root). */
const isInGroup = (name: string, parent: string) =>
  !parent || name === parent || name.startsWith(`${parent}/`);

/** Where `name` is now, going by the closest group above it that was renamed. */
const followRenames = (groups: Record<string, string>, name: string) => {
  const closest = Object.keys(groups)
    .filter((own) => isInGroup(name, own))
    .reduce((a, b) => (b.length > a.length ? b : a), '');
  return (groups[closest] ?? closest) + name.slice(closest.length);
};

/**
 * The group a file found in a watched folder belongs to: the one its subfolder
 * stands for, under the name the user has since given it (issue #9547).
 * `folder` is the path exactly as stored in `settings.autoImportFolders`.
 */
export const getWatchedFolderGroupName = (
  path: string,
  folder: string,
  groupsByFolder: SystemSettings['autoImportFolderGroups'],
) => followRenames(groupsByFolder?.[folder] ?? {}, getFolderImportGroupName(path, folder));

/**
 * `settings.autoImportFolderGroups` after the group `from` was renamed to `to`,
 * or undefined when no watched folder puts books in it.
 */
export const renameWatchedFolderGroups = (
  settings: Pick<SystemSettings, 'autoImportFolders' | 'autoImportFolderGroups'>,
  from: string,
  to: string,
): SystemSettings['autoImportFolderGroups'] => {
  const renamed: Record<string, Record<string, string>> = {};
  for (const folder of settings.autoImportFolders ?? []) {
    const root = getFolderImportGroupName(joinScannedPath(folder, 'book'), folder);
    const groups = { [root]: root, ...settings.autoImportFolderGroups?.[folder] };
    const changes = new Map<string, string>();
    for (const [own, current] of Object.entries(groups)) {
      if (isInGroup(current, from)) {
        changes.set(own, to + current.slice(from.length));
      } else if (isInGroup(from, current)) {
        // `from` is nested under this one. Skip a subfolder that only used to
        // have that name.
        const nested = own + from.slice(current.length);
        if (followRenames(groups, nested) === from) changes.set(nested, to);
      }
    }
    if (changes.size > 0)
      renamed[folder] = {
        ...settings.autoImportFolderGroups?.[folder],
        ...Object.fromEntries(changes),
      };
  }
  return Object.keys(renamed).length > 0
    ? { ...settings.autoImportFolderGroups, ...renamed }
    : undefined;
};

/**
 * Keep later imports from watched folders in a group the user just renamed. The
 * rename itself is already saved, so a failure here must not report it as lost.
 */
export const recordGroupRename = async (envConfig: EnvConfigType, from: string, to: string) => {
  const groups = renameWatchedFolderGroups(useSettingsStore.getState().settings, from, to);
  if (!groups) return;
  try {
    await saveSysSettings(envConfig, 'autoImportFolderGroups', groups);
  } catch (e) {
    console.error('Failed to persist autoImportFolderGroups update:', e);
  }
};
