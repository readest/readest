import { CLOUD_BOOKS_SUBDIR } from '@/services/constants';
import { deleteFile as deleteCloudFile, downloadFile, listAllFiles } from '@/libs/storage';
import type { AppService } from '@/types/system';
import { isBookDataFileKey } from '@/utils/bookDataKey';
import type { BookDataDestination } from './types';

// Cloud transfers go through a file in the Cache folder: desktop and mobile
// upload and download from disk, not from memory. File names are content
// hashes, so two books never share one.
const OUTBOX_DIR = 'book-data-outbox';
const INBOX_DIR = 'book-data-inbox';

export const createReadestCloudDestination = (
  appService: AppService,
  forFeed = false,
): BookDataDestination => {
  const cloudPathOf = (bookHash: string, kind: string, name: string) =>
    `${CLOUD_BOOKS_SUBDIR}/${bookHash}/${kind}/${name}`;
  // An outbox file stays until its upload succeeds, so the files a cut-off
  // upload left behind are this book kind's unfinished uploads. The book and
  // kind are in the name: X-Ray's `<generation>.json` is in every book.
  const outboxPrefixOf = (bookHash: string, kind: string) => `${bookHash}-${kind}-`;

  return {
    id: 'readest',
    // One listing of all the book's files. Null when the book file itself is
    // not in Readest Cloud: `uploadedAt` is also set for a book that only a
    // file-sync backend holds (#5084). A feed has none. Throws on a failed listing, so push
    // skips Readest Cloud instead of uploading everything again.
    async list(bookHash, kind) {
      const folder = `/${bookHash}/${kind}/`;
      const files = await listAllFiles({ bookHash });
      let hasBook = false;
      const names = new Set<string>();
      for (const { file_key } of files) {
        if (!isBookDataFileKey(file_key)) {
          if (!/\.(png|jpe?g|webp|gif)$/i.test(file_key)) hasBook = true;
          continue;
        }
        const at = file_key.indexOf(folder);
        const name = at >= 0 ? file_key.slice(at + folder.length) : '';
        if (name && !name.includes('/')) names.add(name);
      }
      // The upload route records a file's row before its bytes land, so an
      // upload cut off midway (the app closed, or the network took the
      // cleanup in `write` down with it) can be listed with nothing behind
      // it (#8410). Leave it out, so push sends it again; once its row is
      // gone, its outbox file has nothing left to fix.
      const prefix = outboxPrefixOf(bookHash, kind);
      const outbox = await appService.readDirectory(OUTBOX_DIR, 'Cache').catch(() => []);
      for (const { path } of outbox) {
        if (!path.startsWith(prefix) || names.delete(path.slice(prefix.length))) continue;
        await appService.deleteFile(`${OUTBOX_DIR}/${path}`, 'Cache').catch(() => {});
      }
      return hasBook || forFeed ? names : null;
    },
    async read(bookHash, kind, name) {
      const lfp = `${INBOX_DIR}/${name}`;
      try {
        await appService.createDir(INBOX_DIR, 'Cache', true);
        const dst = await appService.resolveFilePath(lfp, 'Cache');
        await downloadFile({ appService, cfp: cloudPathOf(bookHash, kind, name), dst });
        return (await appService.readFile(lfp, 'Cache', 'binary')) as ArrayBuffer;
      } catch {
        return null;
      } finally {
        await appService.deleteFile(lfp, 'Cache').catch(() => {});
      }
    },
    async write(bookHash, kind, name, body) {
      const lfp = `${OUTBOX_DIR}/${outboxPrefixOf(bookHash, kind)}${name}`;
      const cfp = cloudPathOf(bookHash, kind, name);
      // A file already on disk uploads from where it is. Its outbox file stays
      // empty: it only marks the upload unfinished.
      const onDisk = 'localPath' in body;
      await appService.writeFile(lfp, 'Cache', onDisk ? '' : body);
      try {
        const [src, base] = onDisk ? [body.localPath, 'None' as const] : [lfp, 'Cache' as const];
        await appService.uploadFileToCloud(src, cfp, base, () => {}, bookHash);
      } catch (err) {
        // The upload route records the file before its bytes land; drop that
        // row so a listing never shows a file with nothing behind it. The
        // outbox file stays: should the row stay too, `list` leaves it out.
        await deleteCloudFile(cfp).catch(() => {});
        throw err;
      }
      await appService.deleteFile(lfp, 'Cache').catch(() => {});
    },
  };
};
