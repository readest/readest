import type { Book } from '@/types/book';
import { REL, type OPDSPublication, type OPDSStreamLink } from '@/types/opds';
import { canStreamOpdsArchive } from '@/services/opds/archiveStream';
import { getFormatName, isAudioLink } from '@/services/opds/formats';
import { isOpdsArchiveHash } from '@/services/opds/archiveSource';
import { groupByArray } from './opdsUtils';

export const pseCount = (link: OPDSStreamLink) =>
  Number(link.properties?.['pse:count'] ?? link.properties?.numberOfItems ?? 0);

export const getArchiveStreamUrl = (
  links: OPDSPublication['links'],
  resolve: (href: string) => string,
): string | null => {
  const linksByRel = groupByArray(links, (link) => link.rel);
  const streamLinks = linksByRel.get(REL.STREAM) as OPDSStreamLink[] | undefined;
  if (streamLinks?.some((link) => link.href && pseCount(link) > 0)) return null;

  for (const [rel, acquisitions] of linksByRel) {
    if (rel !== REL.ACQ && rel !== REL.ACQ + '/open-access') continue;
    for (const link of acquisitions) {
      if (
        !link.href ||
        link.properties?.indirectAcquisition?.length ||
        isAudioLink(link) ||
        !['cbz', 'zip'].includes(getFormatName(link))
      )
        continue;
      const url = resolve(link.href);
      if (canStreamOpdsArchive(url)) return url;
    }
  }
  return null;
};

const normalizeTitle = (title: string | undefined): string =>
  title?.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase() ?? '';

export const findExistingBookForPublication = (
  publication: OPDSPublication | null | undefined,
  library: Book[] | null | undefined,
): Book | null => {
  const title = normalizeTitle(publication?.metadata?.title);
  if (!title || !library?.length) return null;

  return (
    library.find((book) => {
      const bookTitle = typeof book.metadata?.title === 'string' ? book.metadata.title : book.title;
      return (
        !book.deletedAt && !isOpdsArchiveHash(book.hash) && normalizeTitle(bookTitle) === title
      );
    }) ?? null
  );
};
