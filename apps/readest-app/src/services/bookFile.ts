import { Book } from '@/types/book';
import { FileSystem } from '@/types/system';

/** Writes a data file in a book's folder, which another window may have removed. */
export async function writeBookFile(
  fs: FileSystem,
  book: Pick<Book, 'hash'>,
  path: string,
  content: string,
): Promise<void> {
  try {
    await fs.writeFile(path, 'Books', content, { atomic: true });
  } catch {
    // Importing a newer version in another desktop window removes the folder,
    // which this window still takes for there. Only the book's own is made
    // again: those above it are missing when its drive is unplugged.
    await fs.createDir(book.hash, 'Books').catch(() => {});
    await fs.writeFile(path, 'Books', content, { atomic: true });
  }
}
