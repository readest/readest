import { afterEach, describe, expect, it } from 'vitest';
import { hasActiveSelection } from '@/app/reader/hooks/useCapturedTurn';
import type { FoliateView } from '@/types/view';

const chapter = () => {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  const doc = frame.contentDocument!;
  doc.body.innerHTML = '<p>Some text</p>';
  return doc;
};

const viewOf = (docs: Document[]) =>
  ({
    renderer: { primaryIndex: 0, getContents: () => docs.map((doc, index) => ({ doc, index })) },
  }) as unknown as FoliateView;

afterEach(() => {
  document.body.innerHTML = '';
});

// #9817: with two columns, the next chapter can start beside the end of the main one.
describe('hasActiveSelection', () => {
  it.each([0, 1])('sees text selected in chapter %i of the page', (index) => {
    const docs = [chapter(), chapter()];
    const view = viewOf(docs);
    expect(hasActiveSelection(view)).toBe(false);

    const doc = docs[index]!;
    doc.getSelection()!.selectAllChildren(doc.querySelector('p')!);
    expect(hasActiveSelection(view)).toBe(true);

    doc.getSelection()!.collapseToStart();
    expect(hasActiveSelection(view)).toBe(false);
  });
});
