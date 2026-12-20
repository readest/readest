import { beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import * as CFI from 'foliate-js/epubcfi.js';
import { DocumentLoader, type BookDoc } from '@/libs/document';
import { createCrossPointConverter } from '@/utils/crosspointClipping';

// Pinned against CrossPoint 2.0.0 (firmware tag 2.0.0, desktop simulator) on
// this same file: a clipping saved on the reader uploaded spine 3, offsets
// 250-266 with this text, and a clipping served with spine 3, offsets 162-182
// and no layout hints was drawn over "peeped into the book".
const SAVED = { spine: 3, start_offset: 250, end_offset: 266, text: 'it, “and what is' };
const SERVED = { spine: 3, start_offset: 162, end_offset: 182, text: 'peeped into the book' };

let book: BookDoc;

beforeAll(async () => {
  const path = resolve(__dirname, '../fixtures/data/sample-alice.epub');
  const file = new File([readFileSync(path)], 'sample-alice.epub', {
    type: 'application/epub+zip',
  });
  book = (await new DocumentLoader(file).open()).book;
});

const textAt = async (cfi: string) => {
  const parts = CFI.parse(cfi);
  const spine = CFI.fake.toIndex(parts.parent.shift());
  const doc = await book.sections![spine]!.createDocument();
  return CFI.toRange(doc, parts).toString();
};

describe('CrossPoint clippings in sample-alice.epub', () => {
  it('places both clippings from one chapter read and restores the original offsets', async () => {
    const { text, ...anchor } = SERVED;
    const convert = createCrossPointConverter(book);
    const open = vi.spyOn(book.sections![anchor.spine]!, 'createDocument');
    const saved = await convert.toCFI(SAVED, SAVED.text);
    const cfi = await convert.toCFI(anchor, text);
    expect(open).toHaveBeenCalledTimes(1);
    open.mockRestore();
    expect(await textAt(saved!)).toBe(SAVED.text);
    expect(await textAt(cfi!)).toBe(text);
    expect(await convert.toAnchor(cfi!)).toEqual(anchor);
  });
});
