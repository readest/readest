import { expect, it } from 'vitest';
import { BlobReader, BlobWriter, ZipWriter } from '@zip.js/zip.js';

import { DocumentLoader } from '@/libs/document';
import { configureZip } from '@/utils/zip';

const drawPage = (width: number, height: number, color: string) => {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d')!;
  context.fillStyle = color;
  context.fillRect(0, 0, width, height);
  return canvas.convertToBlob({ type: 'image/png' });
};

const makeComic = async () => {
  // zip.js's own worker may never answer; the app doesn't use it either (#9321).
  await configureZip();
  const writer = new ZipWriter(new BlobWriter());
  await writer.add('1.png', new BlobReader(await drawPage(600, 1200, 'red')));
  await writer.add('2.png', new BlobReader(await drawPage(100, 50, 'blue')));
  await writer.add('3.png', new BlobReader(new Blob(['not an image'])));
  return new File([await writer.close()], 'comic.cbz');
};

it('draws the pages of a local comic as small JPEGs', async () => {
  const { book } = await new DocumentLoader(await makeComic()).open();

  const tall = (await book.getPageThumbnail!(0, 256))!;
  expect(tall.type).toBe('image/jpeg');
  const bitmap = await createImageBitmap(tall);
  expect([bitmap.width, bitmap.height]).toEqual([128, 256]);
  const context = new OffscreenCanvas(1, 1).getContext('2d')!;
  context.drawImage(bitmap, 0, 0);
  const [red, green, blue] = context.getImageData(0, 0, 1, 1).data;
  expect(red).toBeGreaterThan(240);
  expect(Math.max(green!, blue!)).toBeLessThan(20);

  // A page smaller than a thumbnail is not blown up.
  const small = await createImageBitmap((await book.getPageThumbnail!(1, 256))!);
  expect([small.width, small.height]).toEqual([100, 50]);
  await expect(book.getPageThumbnail!(2, 256)).rejects.toThrow();
});

it('offers no thumbnails for a comic read over the network', async () => {
  const streamed = Object.assign(await makeComic(), { url: 'https://example.com/comic.cbz' });
  expect((await new DocumentLoader(streamed).open()).book.getPageThumbnail).toBeUndefined();
  const { book } = await new DocumentLoader(streamed, { nativeFilePath: '/comic.cbz' }).open();
  expect(book.getPageThumbnail).toBeDefined();
});
