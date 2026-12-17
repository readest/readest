// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { XCFI, getCFIFromXPointer } from '@/utils/xcfi';
import type { BookDoc } from '@/libs/document';

const createDocument = (html: string): Document =>
  new DOMParser().parseFromString(html, 'text/html');

const makeBookDoc = (count: number): BookDoc =>
  ({
    sections: Array.from({ length: count }, (_, i) => ({
      size: 1000,
      linear: 'yes',
      createDocument: async () =>
        createDocument(
          `<html><body><h2 id="ch${i}">Chapter ${i}</h2><p>Text ${i}.</p></body></html>`,
        ),
    })),
  }) as unknown as BookDoc;

// Kavita answers with a bare section start when it has no element path for
// the stored position (#8086), e.g. `/body/DocFragment[24].0`. KOReader opens
// the start of that DocFragment; Readest must do the same instead of failing.
const SECTION_START_POSITIONS = ['/body/DocFragment[24].0', '/body/DocFragment[24]'];

describe('KOSync section-start XPointers without an element path (#8086)', () => {
  it.each(SECTION_START_POSITIONS)('extracts the spine index from %s', (xpointer) => {
    expect(XCFI.extractSpineIndex(xpointer)).toBe(23);
  });

  it.each(SECTION_START_POSITIONS)('resolves %s to the start of section 23', async (xpointer) => {
    const cfi = await getCFIFromXPointer(xpointer, undefined, undefined, makeBookDoc(30));
    // 0-based section 23 -> CFI spine step (23 + 1) * 2 = 48
    expect(cfi.startsWith('epubcfi(/6/48!')).toBe(true);
  });

  it('still rejects a DocFragment followed by something other than a path or offset', () => {
    expect(() => XCFI.extractSpineIndex('/body/DocFragment[24]x')).toThrow();
  });
});
