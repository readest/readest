import type { BookDoc, SectionItem } from '@/libs/document';
import type { Renderer } from '@/types/view';
import { getImageMargins } from './imageMargins';
import { pageMargins, setPageSize, type Margins } from './pageMargins';

const measured = new WeakMap<SectionItem, Margins>();

/** The part of a comic page's image to show, in image pixels. */
export type Crop = { left: number; top: number; width: number; height: number };

export const cropComicPage = (doc: Document, { left, top, width: w, height: h }: Crop) => {
  const { naturalWidth: width, naturalHeight: height } = doc.images[0]!;
  setPageSize(doc, width, height, left, top, w, h);
  Object.assign(doc.body.style, {
    width: `${width}px`,
    height: `${height}px`,
    left: `-${left}px`,
    top: `-${top}px`,
  });
};

export const trimComicMargins = (
  doc: Document,
  book: BookDoc,
  renderer: Renderer,
  index: number,
) => {
  const image = doc.images[0];
  const section = book.sections[index];
  if (!section || !image?.naturalWidth || !image.naturalHeight) return;
  let edges = measured.get(section);
  if (edges === undefined) {
    edges = getImageMargins(image, /\.jpe?g$/i.test(section.id) ? 'jpeg' : 'exact');
    if (edges !== undefined) measured.set(section, edges);
  }
  const margins = pageMargins(book, renderer, index, edges);
  if (!margins) return;
  const { left, top, right, bottom } = margins;
  const { naturalWidth, naturalHeight } = image;
  const width = naturalWidth - left - right;
  const crop: Crop = { left, top, width, height: naturalHeight - top - bottom };
  cropComicPage(doc, crop);
  return crop;
};
