import { describe, it, expect, vi } from 'vitest';
import { ParagraphIterator } from '@/utils/paragraph';

const createDoc = (body: string): Document =>
  new DOMParser().parseFromString(`<html><body>${body}</body></html>`, 'text/html');

describe('ParagraphIterator', () => {
  it('skips whitespace-only paragraphs', async () => {
    const doc = createDoc(`
      <p>First</p>
      <p> </p>
      <p>&nbsp;</p>
      <p>​</p>
      <p><span> </span></p>
      <p><br /></p>
      <p>Second</p>
    `);

    const iterator = await ParagraphIterator.createAsync(doc, 1000);

    expect(iterator.length).toBe(2);
    expect(iterator.first()?.toString()).toContain('First');
    expect(iterator.next()?.toString()).toContain('Second');
  });

  it('keeps paragraphs with non-text content', async () => {
    const doc = createDoc(`
      <p>Intro</p>
      <p><img src="cover.png" alt="" /></p>
      <p>Outro</p>
    `);

    const iterator = await ParagraphIterator.createAsync(doc, 1000);

    expect(iterator.length).toBe(3);

    iterator.first();
    expect(iterator.current()?.toString()).toContain('Intro');

    const imageRange = iterator.next();
    const fragment = imageRange?.cloneContents();
    expect(fragment?.querySelector('img')).not.toBeNull();

    expect(iterator.next()?.toString()).toContain('Outro');
  });
});

// A part of a large chapter (foliate-js section-chunks.js) keeps an empty
// placeholder for every element outside it.
describe('ParagraphIterator in a part of a large chapter', () => {
  const placeholders = (...tags: string[]): string =>
    tags.map((tag) => `<${tag} data-foliate-chunk="0"></${tag}>`).join('');
  const paragraphsOf = async (doc: Document): Promise<string[]> => {
    const iterator = await ParagraphIterator.createAsync(doc);
    return Array.from({ length: iterator.length }, (_, i) => iterator.goTo(i)!.toString());
  };

  it.each([
    ['one kind', ['p']],
    ['headings between paragraphs', ['h3', 'p', 'p']],
  ])('does no range work and waits for no frame in a run of placeholders: %s', async (_, tags) => {
    const run = placeholders(...tags).repeat(50);
    const doc = createDoc(`${run}<p>First</p><p>Second</p>${run}`);
    const createRange = vi.spyOn(doc, 'createRange');
    const frames = vi.spyOn(globalThis, 'requestAnimationFrame');
    const paragraphs = await paragraphsOf(doc);
    const frameCount = frames.mock.calls.length;
    frames.mockRestore();
    expect(paragraphs).toEqual(['First', 'Second']);
    expect(createRange.mock.calls.length).toBeLessThan(10);
    expect(frameCount).toBe(0);
  });

  it.each([
    ['a block', placeholders('p', 'p')],
    ['an inline element', placeholders('p', 'p', 'span')],
    ['a rule', `${placeholders('p', 'p')}<hr data-foliate-chunk="0">`],
  ])('keeps inline text that follows a placeholder for %s', async (_, before) => {
    const doc = createDoc(`${before}<em>Inline start.</em> Then more.<p>A block.</p>`);
    expect(await paragraphsOf(doc)).toEqual(['Inline start. Then more.', 'A block.']);
  });

  it('keeps inline text at the start of a wrapper that follows a placeholder', async () => {
    const doc = createDoc(
      `${placeholders('p', 'p')}<section><em>Inline start.</em><p>A block.</p></section>`,
    );
    expect(await paragraphsOf(doc)).toEqual(['Inline start.', 'A block.']);
  });

  it('keeps the element around inline text cut across parts', async () => {
    const line = '<a data-foliate-chunk="0"></a>';
    const doc = createDoc(`<pre>${line}${line}<a id="l3"></a>Line 3\nLine 4\n${line}</pre>`);
    const iterator = await ParagraphIterator.createAsync(doc);
    expect(iterator.length).toBe(1);
    const content = iterator.first()!.cloneContents();
    expect(content.querySelector('pre')?.textContent).toBe('Line 3\nLine 4\n');
  });

  it('makes no blank paragraph from a rule or an image outside the part', async () => {
    const outside = `${placeholders('p')}<hr data-foliate-chunk="0">${placeholders('p')}<img data-foliate-chunk="0">`;
    const doc = createDoc(`${outside}<p>Own</p><hr><p>More</p>${outside}${placeholders('p')}`);
    expect(await paragraphsOf(doc)).toEqual(['Own', 'More']);
  });
});

describe('ParagraphIterator.findIndexByRange', () => {
  // Five compact, single-text-node blocks so indices map 1:1 to paragraphs.
  const buildIterator = async () => {
    const doc = createDoc(
      `<p id="b0">Zero</p><p id="b1">One</p><p id="b2">Two</p><p id="b3">Three</p><p id="b4">Four</p>`,
    );
    const iterator = await ParagraphIterator.createAsync(doc, 1000);
    return { doc, iterator };
  };

  // Builds a collapsed Range at `offset` inside the text node of paragraph `id`.
  const pointInside = (doc: Document, id: string, offset = 0): Range => {
    const el = doc.getElementById(id)!;
    const textNode = el.firstChild!;
    const range = doc.createRange();
    range.setStart(textNode, offset);
    range.setEnd(textNode, offset);
    return range;
  };

  it('returns the index of the block that contains the target start (containment)', async () => {
    const { doc, iterator } = await buildIterator();
    // A point inside block 2's text must resolve to 2 (not 1 or 3).
    const target = pointInside(doc, 'b2', 1);
    expect(iterator.findIndexByRange(target)).toBe(2);
  });

  it('returns -1 (not 0) when the target is after the last block', async () => {
    const { doc, iterator } = await buildIterator();
    // Append a node AFTER the iterator is built so it belongs to no block and
    // sits in document order past the last block's end.
    const trailing = doc.createElement('span');
    trailing.textContent = 'trailing';
    doc.body.appendChild(trailing);
    const range = doc.createRange();
    range.setStart(trailing.firstChild!, 0);
    range.collapse(true);
    expect(iterator.findIndexByRange(range)).toBe(-1);
  });

  it('returns the nearest following block when the target falls in a gap', async () => {
    const { doc, iterator } = await buildIterator();
    // Insert a node between block 2 and block 3 AFTER the iterator is built so
    // it sits in a genuine gap that no block range covers.
    const gap = doc.createElement('span');
    gap.textContent = 'gap';
    doc.body.insertBefore(gap, doc.getElementById('b3'));
    const range = doc.createRange();
    range.setStart(gap.firstChild!, 0);
    range.collapse(true);
    // No block contains the gap point; the nearest following block is index 3.
    expect(iterator.findIndexByRange(range)).toBe(3);
  });

  it('returns -1 when there are no blocks', async () => {
    const doc = createDoc(`<div></div>`);
    const iterator = await ParagraphIterator.createAsync(doc, 1000);
    expect(iterator.length).toBe(0);
    const range = doc.createRange();
    range.setStart(doc.body, 0);
    range.collapse(true);
    expect(iterator.findIndexByRange(range)).toBe(-1);
  });

  it('resolves correctly with a correct hint (fast path)', async () => {
    const { doc, iterator } = await buildIterator();
    const target = pointInside(doc, 'b3', 0);
    expect(iterator.findIndexByRange(target, 3)).toBe(3);
  });

  it('resolves correctly with a stale hint (binary-search fallback)', async () => {
    const { doc, iterator } = await buildIterator();
    const target = pointInside(doc, 'b1', 0);
    // Hint points far away (block 4); must still resolve to 1.
    expect(iterator.findIndexByRange(target, 4)).toBe(1);
  });
});
