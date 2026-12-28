import { AppService, FileSystem } from '@/types/system';
import { getFileExtension, getFilename, joinScannedPath } from '@/utils/path';
import { readAndClose } from '@/utils/file';
import { md5, partialMD5FromBytes } from '@/utils/md5';
import { uniqueId } from '@/utils/misc';
import { CustomFont, CustomFontInfo, getFontId } from '@/styles/fonts';
import { parseFontInfo, readFontInfo } from '@/utils/font';

/**
 * Build the cross-device content id for a font:
 * `md5(partialMD5 ‖ byteSize ‖ filename)`. Same recipe shape as
 * dictionary.computeReplicaId — keeps the kinds aligned.
 */
export const computeFontContentId = (
  partialMd5: string,
  byteSize: number,
  filename: string,
): string => md5(`${partialMd5}|${byteSize}|${filename}`);

/**
 * Import a font into the user's `Fonts` base under a per-font bundle dir
 * (`<bundleDir>/<filename>`). The bundle dir is a fresh `uniqueId()` —
 * matches the dictionary import pattern. Returns a CustomFontInfo with
 * the relative path, contentId, bundleDir, and byteSize populated so
 * the store can publish the replica row immediately.
 */
export async function importFont(
  fs: FileSystem,
  file?: string | File,
): Promise<CustomFontInfo | null> {
  const bundleDir = uniqueId();
  let filename: string;
  let bytes: ArrayBuffer;

  if (typeof file === 'string') {
    const filePath = file;
    const fileobj = await fs.openFile(filePath, 'None');
    filename = fileobj.name || getFilename(filePath);
    bytes = await readAndClose(fileobj);
  } else if (file) {
    filename = getFilename(file.name);
    bytes = await file.arrayBuffer();
  } else {
    return null;
  }

  const fontPath = `${bundleDir}/${filename}`;
  await fs.createDir(bundleDir, 'Fonts', true);
  await fs.writeFile(fontPath, 'Fonts', bytes);

  const byteSize = bytes.byteLength;
  const contentId = computeFontContentId(partialMD5FromBytes(bytes), byteSize, filename);

  return {
    path: fontPath,
    bundleDir,
    contentId,
    byteSize,
    ...parseFontInfo(bytes, filename),
  };
}

const FONT_EXTENSIONS = ['ttf', 'otf', 'woff', 'woff2'];

/**
 * List the fonts of a folder the user shares with other apps. The files stay
 * where they are, and only their names are read. `known` is what the last scan
 * found: its entries are kept while their files are unchanged.
 */
export async function scanFontFolder(
  appService: AppService,
  folder: string,
  known: CustomFont[] = [],
): Promise<CustomFont[]> {
  const knownById = new Map(known.map((font) => [font.id, font]));
  const files = await appService.readDirectory(folder, 'None', FONT_EXTENSIONS, true);
  // A folder that is gone, such as an unplugged drive, reads as an empty one.
  if (!files.length && !(await appService.isDirectory(folder, 'None'))) {
    throw new Error('Font folder not found');
  }
  const fonts: CustomFont[] = [];
  const seen = new Set<string>();
  for (const { path: relativePath, size, target } of files) {
    if (!FONT_EXTENSIONS.includes(getFileExtension(relativePath))) continue;
    // Also skips the `._Font.ttf` files macOS leaves on other file systems.
    if (relativePath.split(/[\\/]/).some((part) => part.startsWith('.'))) continue;
    // Only the file itself may be read when a link leads out of the folder.
    const path = target ?? joinScannedPath(folder, relativePath);
    // Several links can lead to one file.
    if (seen.has(path)) continue;
    seen.add(path);
    const id = getFontId(path);
    const knownFont = knownById.get(id);
    if (knownFont?.byteSize === size) {
      fonts.push(knownFont);
      continue;
    }
    try {
      const info = await readFontInfo(await appService.openFile(path, 'None'));
      fonts.push({ ...info, id, path, byteSize: size });
    } catch (error) {
      console.warn('Failed to read font', path, error);
    }
  }
  return fonts;
}

export async function deleteFont(fs: FileSystem, font: CustomFont): Promise<void> {
  // A cloud-only font (never downloaded here) has no file on disk.
  if (await fs.exists(font.path, 'Fonts')) {
    await fs.removeFile(font.path, 'Fonts');
  }
  // Also remove the per-font bundle dir if it's now empty. Legacy fonts
  // without bundleDir live at the flat `Fonts/<filename>` path; nothing
  // extra to clean up there.
  if (font.bundleDir) {
    try {
      await fs.removeDir(font.bundleDir, 'Fonts', true);
    } catch (err) {
      console.warn('Failed to remove font bundleDir', font.bundleDir, err);
    }
  }
}
