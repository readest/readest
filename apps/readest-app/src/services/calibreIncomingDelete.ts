import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import { getDirPath, joinScannedPath } from '@/utils/path';

const opfNamespace = 'http://www.idpf.org/2007/opf';
const dcNamespace = 'http://purl.org/dc/elements/1.1/';
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function isNativeCalibreTrash(opf: string, uuid: string) {
  const xml = new DOMParser().parseFromString(opf, 'application/xml');
  if (xml.querySelector('parsererror')) return false;
  return Array.from(xml.getElementsByTagNameNS(dcNamespace, 'identifier')).some(
    (id) =>
      id.getAttributeNS(opfNamespace, 'scheme')?.toLowerCase() === 'uuid' &&
      id.textContent?.trim().toLowerCase() === uuid,
  );
}

// A deleted catalog row alone is not authoritative when a folder sync can deliver database
// and book directory changes independently. Calibre's own trash carries the removed book UUID.
export async function confirmedCalibreRemovals(
  app: Pick<AppService, 'exists' | 'readFile'>,
  directory: string,
  books: Book[],
  knownBookUuids: ReadonlySet<string> | undefined,
  pending: ReadonlySet<string>,
  normalize: (path: string) => string,
) {
  const removed = new Set<Book>();
  let needsRetry = false;
  if (!knownBookUuids) return { removed, needsRetry };
  const root = normalize(directory).replace(/\/+$/, '');

  for (const book of books) {
    const uuid = book.calibreUuid?.toLowerCase();
    if (
      !uuid ||
      !uuidPattern.test(uuid) ||
      !book.filePath ||
      !book.calibreMetadataBaseline ||
      book.deletedAt ||
      knownBookUuids.has(uuid)
    ) {
      continue;
    }
    const activeDirectory = getDirPath(book.filePath);
    const normalized = normalize(activeDirectory);
    if (!normalized.startsWith(`${root}/`)) continue;
    const relative = normalized.slice(root.length + 1).split('/');
    const id = relative[1]?.match(/ \(([1-9]\d*)\)$/)?.[1];
    if (relative.length !== 2 || !id || relative.some((part) => part.startsWith('.'))) continue;

    if (!pending.has(uuid)) {
      try {
        if (!(await app.exists(activeDirectory, 'None'))) {
          const path = joinScannedPath(directory, `.caltrash/b/${id}/metadata.opf`);
          const opf = await app.readFile(path, 'None', 'text');
          if (typeof opf === 'string' && isNativeCalibreTrash(opf, uuid)) {
            removed.add(book);
            continue;
          }
        }
      } catch {
        // Missing or unreadable trash is not evidence of deletion.
      }
    }
    // A folder sync can finish without ever updating metadata.db a second time.
    needsRetry = true;
  }
  return { removed, needsRetry };
}
