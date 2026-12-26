// @vitest-environment happy-dom
// The volume orders chapters whose numbers start again in every volume (#9239).
import { expect, it } from 'vitest';

import type { BookMetadata } from '@/libs/document';
import { makeComicBook } from 'foliate-js/comic-book.js';

const readSeries = async (fields: string) => {
  const files: Record<string, string> = {
    '001.jpg': 'x',
    'ComicInfo.xml': `<ComicInfo><Series>Ink Harbor</Series>${fields}</ComicInfo>`,
  };
  const book = await makeComicBook(
    {
      entries: Object.keys(files).map((filename) => ({ filename })),
      loadBlob: async (name: string) => new Blob([files[name]!]),
      getSize: () => 1,
      getComment: async () => '',
    },
    new File([], 'test.cbz'),
  );
  return (book.metadata as BookMetadata).belongsTo?.series;
};

it('reads the volume and the printed number from ComicInfo.xml', async () => {
  expect(await readSeries('<Number>12a</Number><Volume>2</Volume>')).toEqual({
    name: 'Ink Harbor',
    position: '12a',
    volume: '2',
  });
  expect(await readSeries('<Number>20</Number>')).toEqual({ name: 'Ink Harbor', position: '20' });
});
