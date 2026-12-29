import { FileSystem, BaseDir } from '@/types/system';

async function loadJSONFile(
  fs: FileSystem,
  path: string,
  base: BaseDir,
): Promise<{ success: boolean; data?: unknown; error?: unknown }> {
  try {
    const txt = await fs.readFile(path, base, 'text');
    if (!txt || typeof txt !== 'string' || txt.trim().length === 0) {
      return { success: false, error: 'File is empty or invalid' };
    }
    try {
      const data = JSON.parse(txt as string);
      return { success: true, data };
    } catch (parseError) {
      return { success: false, error: `JSON parse error: ${parseError}` };
    }
  } catch (error) {
    return { success: false, error };
  }
}

/**
 * Safely loads a JSON file with automatic backup fallback.
 * If the main file is corrupted, attempts to load from backup.
 */
export async function safeLoadJSON<T>(
  fs: FileSystem,
  filename: string,
  base: BaseDir,
  defaultValue: T,
): Promise<T> {
  const backupFilename = `${filename}.bak`;

  const mainResult = await loadJSONFile(fs, filename, base);
  if (mainResult.success) {
    return mainResult.data as T;
  }

  const backupResult = await loadJSONFile(fs, backupFilename, base);
  if (backupResult.success) {
    try {
      const backupData = JSON.stringify(backupResult.data, null, 2);
      await fs.writeFile(filename, base, backupData);
    } catch (error) {
      console.info(`Failed to restore ${filename} from backup:`, error);
    }
    return backupResult.data as T;
  }

  return defaultValue;
}

/**
 * Safely saves a JSON file and its backup, each replaced atomically. Writing
 * them in place was not enough: a power cut just after a save could leave both
 * truncated and their new bytes unwritten, and the library opened empty (#8714).
 * The file goes first: it is the one read, and iOS can freeze the app in between.
 */
export async function safeSaveJSON(
  fs: FileSystem,
  filename: string,
  base: BaseDir,
  data: unknown,
): Promise<void> {
  const backupFilename = `${filename}.bak`;
  const jsonData = JSON.stringify(data);

  try {
    await fs.writeFile(filename, base, jsonData, { atomic: true });
    await fs.writeFile(backupFilename, base, jsonData, { atomic: true });
  } catch (error) {
    console.error(`Failed to save ${filename}:`, error);
    throw new Error(`Failed to save ${filename}: ${error}`);
  }
}
