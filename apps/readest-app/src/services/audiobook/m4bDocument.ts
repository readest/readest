import type { BookDoc } from '@/libs/document';

/**
 * An M4B read as a book document, for importBook: its title, author, cover
 * and length (#9153). It has no sections; it plays in the player, never the
 * reader. An audiobook names the book in its album tag, and its title tag is
 * often a chapter's.
 */
export const openM4bDocument = async (file: File): Promise<BookDoc> => {
  // Loaded on demand, as in metadata.ts: the parser is large.
  const { parseBlob } = await import('music-metadata');
  const { common, format } = await parseBlob(file, { duration: true });
  const picture = common.picture?.[0];
  return {
    metadata: {
      title: common.album?.trim() || common.title?.trim() || '',
      author: common.artist?.trim() || common.albumArtist?.trim() || '',
      language: common.language ?? '',
    },
    rendition: {},
    dir: 'ltr',
    sections: [],
    splitTOCHref: () => [],
    getCover: async () =>
      picture ? new Blob([new Uint8Array(picture.data)], { type: picture.format }) : null,
    media: { duration: format.duration },
  };
};
