import * as CFI from 'foliate-js/epubcfi.js';
import type { Book, BookNote, NoteImageAttachment } from '@/types/book';
import type { AppService } from '@/types/system';
import { buildAnnotationAppUrl, buildAnnotationWebUrl } from '@/utils/deeplink';
import { noteImageRelativePath } from '@/services/noteImages';
import { makeSafeFilename } from '@/utils/misc';
import { getCoverFilename } from '@/utils/book';
import {
  createVaultNote,
  mergeVaultNote,
  type VaultBook,
  type VaultHighlight,
  type WrittenBlocks,
} from './vaultNote';

/** Per device: which vault note holds the book, and what this device wrote into it. */
interface VaultBookState {
  file: string;
  written: WrittenBlocks;
}

const COVERS_DIR = 'covers';
const IMAGES_DIR = 'readest-images';

/** A vault highlight plus the note images its text references. */
export interface VaultHighlightWithImages extends VaultHighlight {
  attachments?: NoteImageAttachment[];
}
const statePath = (bookHash: string) => `obsidian/${bookHash}.json`;

const readState = async (appService: AppService, bookHash: string): Promise<VaultBookState> => {
  try {
    const raw = await appService.readFile(statePath(bookHash), 'Settings', 'text');
    const parsed = JSON.parse(raw as string) as Partial<VaultBookState>;
    return { file: parsed.file ?? '', written: parsed.written ?? {} };
  } catch {
    return { file: '', written: {} };
  }
};

// A note the user renamed or moved inside the folder, or one another device
// created, is found again by its `readest_book_id` property.
const findNote = async (appService: AppService, folder: string, bookHash: string) => {
  const files = await appService.readDirectory(folder, 'None', ['md']);
  for (const { path } of files) {
    if (!path.endsWith('.md')) continue;
    const text = (await appService.readFile(`${folder}/${path}`, 'None', 'text')) as string;
    if (new RegExp(`^readest_book_id:\\s*${bookHash}\\s*$`, 'm').test(text)) return path;
  }
  return '';
};

const newNoteFile = async (appService: AppService, folder: string, title: string) => {
  const base = makeSafeFilename(title.replace(/[[\]^|]/g, ''), ' ').trim() || 'Untitled';
  for (let n = 1; ; n++) {
    const file = n === 1 ? `${base}.md` : `${base} ${n}.md`;
    if (!(await appService.exists(`${folder}/${file}`, 'None'))) return file;
  }
};

const copyCover = async (appService: AppService, folder: string, book: Book) => {
  const name = `${book.hash}.png`;
  try {
    if (!(await appService.exists(getCoverFilename(book), 'Books'))) return null;
    await appService.createDir(`${folder}/${COVERS_DIR}`, 'None');
    await appService.copyFile(
      getCoverFilename(book),
      'Books',
      `${folder}/${COVERS_DIR}/${name}`,
      'None',
    );
    return name;
  } catch (error) {
    console.warn('Obsidian: could not copy the cover', error);
    return null;
  }
};

export const toVaultHighlights = (
  bookHash: string,
  notes: BookNote[],
  chapterForNote: (note: BookNote) => string | null,
): VaultHighlightWithImages[] =>
  notes
    .filter((note) => note.type === 'annotation' || note.type === 'excerpt')
    .sort((a, b) => CFI.compare(a.cfi, b.cfi))
    .map((note) => ({
      id: note.id,
      text: note.text ?? '',
      note: note.note ?? '',
      color: note.color ?? 'yellow',
      chapter: chapterForNote(note),
      url: buildAnnotationAppUrl({ bookHash, noteId: note.id, cfi: note.cfi }),
      legacyUrl: buildAnnotationWebUrl({ bookHash, noteId: note.id, cfi: note.cfi }),
      attachments: note.attachments,
      createdAt: note.createdAt,
      deleted: !!note.deletedAt || !note.text,
    }));

const NOTE_IMAGE_REF_PATTERN = /!\[[^\]]*\]\(\s*attachment:([^)\s]+)\s*\)/g;

const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
};

/**
 * Copy a highlight's note images into the vault and rewrite their
 * `![](attachment:<id>)` references as Obsidian embeds. File names carry
 * the content id, so the same image is copied once and repeat syncs find
 * it already there. A missing attachment or file degrades to a
 * placeholder instead of leaving a broken link in the vault.
 */
const stageNoteImages = async (
  appService: AppService,
  folder: string,
  highlight: VaultHighlightWithImages,
  placeholder: string,
): Promise<VaultHighlight> => {
  if (!highlight.note.includes('attachment:')) return highlight;
  const byId = new Map((highlight.attachments ?? []).map((a) => [a.id, a]));
  const staged = new Map<string, string | null>();
  for (const match of highlight.note.matchAll(NOTE_IMAGE_REF_PATTERN)) {
    const id = match[1]!;
    if (staged.has(id)) continue;
    const attachment = byId.get(id);
    if (!attachment) {
      staged.set(id, null);
      continue;
    }
    // Wikilink-safe name from the content id and a validated extension: a
    // preserved filename like `chart#1.png` would read as a heading link.
    const extension = IMAGE_EXTENSIONS[attachment.mimeType] ?? 'img';
    const name = `readest-${attachment.contentId.replace(/[^A-Za-z0-9_-]/g, '-')}.${extension}`;
    const dest = `${folder}/${IMAGES_DIR}/${name}`;
    try {
      // An existing copy counts only when complete: a failed copy can
      // leave a partial file behind, which must be replaced, not embedded.
      const complete =
        (await appService.exists(dest, 'None')) &&
        (await appService.stats(dest, 'None').catch(() => null))?.size === attachment.byteSize;
      if (!complete) {
        const source = noteImageRelativePath(attachment);
        if (!(await appService.exists(source, 'Images'))) throw new Error('missing image');
        await appService.createDir(`${folder}/${IMAGES_DIR}`, 'None');
        await appService.copyFile(source, 'Images', dest, 'None');
      }
      staged.set(id, name);
    } catch (error) {
      console.warn('Obsidian: could not copy note image', attachment.contentId, error);
      staged.set(id, null);
    }
  }
  const note = highlight.note.replace(NOTE_IMAGE_REF_PATTERN, (_match, id: string) => {
    const name = staged.get(id);
    return name ? `![[${name}]]` : placeholder;
  });
  return { ...highlight, note };
};

/**
 * Write the book's highlights into its note in `folder`, creating the note if
 * needed. Returns how many highlights it added, rewrote or removed.
 */
export const syncBookToVault = async (
  appService: AppService,
  folder: string,
  book: Book,
  progress: [number, number] | undefined,
  highlights: VaultHighlightWithImages[],
  // Shown where a referenced image cannot be copied; the caller passes it
  // translated, since it is baked into the vault note.
  placeholder: string = '[Image]',
): Promise<number> => {
  const state = await readState(appService, book.hash);
  if (!state.file && !highlights.some((h) => !h.deleted)) return 0;
  const vaultBook: VaultBook = {
    hash: book.hash,
    title: book.title,
    author: book.author,
    progress: progress?.[1] ? Math.round((progress[0] / progress[1]) * 100) : null,
    cover: null,
  };

  let file =
    state.file && (await appService.exists(`${folder}/${state.file}`, 'None'))
      ? state.file
      : await findNote(appService, folder, book.hash);
  let existing: string;
  if (file) {
    existing = (await appService.readFile(`${folder}/${file}`, 'None', 'text')) as string;
  } else {
    file = await newNoteFile(appService, folder, book.title);
    vaultBook.cover = await copyCover(appService, folder, book);
    existing = createVaultNote(vaultBook);
    state.written = {};
  }

  const staged: VaultHighlight[] = [];
  for (const highlight of highlights) {
    staged.push(
      highlight.deleted
        ? highlight
        : await stageNoteImages(appService, folder, highlight, placeholder),
    );
  }
  const { text, written, changed } = mergeVaultNote(existing, vaultBook, staged, state.written);
  if (text !== existing) await appService.writeFile(`${folder}/${file}`, 'None', text);
  await appService.createDir('obsidian', 'Settings');
  await appService.writeFile(statePath(book.hash), 'Settings', JSON.stringify({ file, written }));
  return changed;
};
