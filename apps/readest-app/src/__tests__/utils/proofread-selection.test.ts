// Runs in jsdom: happy-dom gives the end of the selection as its start.
import { describe, test, expect } from 'vitest';
import type { TransformContext } from '@/services/transformers/types';
import { proofreadTransformer } from '@/services/transformers/proofread';

/** Applies a rule saved for the word between the bars, as reopening the book does. */
const reopen = async (marked: string, { isRegex = false, moved = 0, wholeWord = true } = {}) => {
  const [before, pattern, after] = marked.split('|') as [string, string, string];
  const start = before.length + moved;
  const result = await proofreadTransformer.transform({
    content: `<html><body><p>${before}${pattern}${after}</p></body></html>`,
    sectionHref: 'chapter1.html',
    viewSettings: {
      proofreadRules: [
        {
          id: 'r1',
          scope: 'selection',
          pattern,
          replacement: 'NEW',
          isRegex,
          enabled: true,
          caseSensitive: true,
          order: 1000,
          wholeWord,
          sectionHref: 'chapter1.html',
          cfi: `epubcfi(/6/14!/4/2,/1:${start},/1:${start + pattern.length})`,
        },
      ],
    },
  } as unknown as TransformContext);
  const doc = new DOMParser().parseFromString(result, 'text/html');
  return [doc.querySelector('p')!.textContent, `${before}NEW${after}`];
};

describe('a Proofread rule for the current selection', () => {
  test.each([
    'He gave he a book and then |he| left.',
    'He gave |he| a book and then he left.',
    'not a |a| a word',
    'One, two|,| three, four',
    // These overlap.
    'very |very very|',
    '哈|哈哈|',
  ])('changes the copy that was selected: %s', async (marked) => {
    const [text, expected] = await reopen(marked);
    expect(text).toBe(expected);
  });

  test('changes the selected copy with Regex on', async () => {
    const [text, expected] = await reopen('the cat and |the| dog', { isRegex: true });
    expect(text).toBe(expected);
  });

  // Other rules can add or remove text before it.
  test.each([-4, 4])('changes the nearest copy when the text moved by %i', async (moved) => {
    const [text, expected] = await reopen('the cat and |the| dog and the bird', { moved });
    expect(text).toBe(expected);
  });

  // A rule for the whole book that turns "Mr" into "Mister" does this.
  test.each([
    2, 4, 12,
  ])('finds the last word when its place is past the end by %i', async (moved) => {
    const [text, expected] = await reopen('Mr Lee paused and then he |left|', { moved });
    expect(text).toBe(expected);
  });

  test('finds it after a comment, which splits the text', async () => {
    const comment = '<!-- p. 9 -->';
    const [text] = await reopen(`Mr left ${comment}|left|`, { moved: 4 - comment.length });
    expect(text).toBe('Mr left NEW');
  });

  test('leaves the text alone when the place is too far past the end', async () => {
    const [text] = await reopen('Mr Lee paused and then he |left|', { moved: 40 });
    expect(text).toBe('Mr Lee paused and then he left');
  });

  test.each([
    ['Il a souvent répété cet |été|.', -5],
    ['Ce modèle suit |le| plan.', -5],
    // A rule for the whole book shortens "Mister", so "then" is now at the place.
    ['Mister Lee paused and then |he| left.', -4],
  ])('skips a nearer copy inside a longer word when the text moved: %s', async (marked, moved) => {
    const [text, expected] = await reopen(marked, { moved });
    expect(text).toBe(expected);
  });

  test.each([
    'con|cat| and a cat',
    'mo|rn|ing',
    'd|été|, été',
  ])('changes part of a word when that is what was selected: %s', async (marked) => {
    const [text, expected] = await reopen(marked, { wholeWord: false });
    expect(text).toBe(expected);
  });

  // Whole word lets any phrase through.
  test.each([
    'mo|rn corner| of the barn corner',
    'We visited |the café|s and the café.',
  ])('changes a phrase that starts or ends inside a word: %s', async (marked) => {
    const [text, expected] = await reopen(marked);
    expect(text).toBe(expected);
  });

  test.each([
    ['mo|rn|ing corner', 4],
    ['d|été|, été', 1],
  ])('changes the nearest part of a word when the text moved: %s', async (marked, moved) => {
    const [text, expected] = await reopen(marked, { moved, wholeWord: false });
    expect(text).toBe(expected);
  });

  test('looks further when Regex matches nothing at the place', async () => {
    const [text] = await reopen('|a*| tail', { isRegex: true, moved: 3 });
    expect(text).toBe('NEW* tail');
  });

  test.each([
    'A |été| là',
    '«|Où| est-il ?',
    '«|Привет|, мир',
  ])('keeps a word with accents or in another script near the start: %s', async (marked) => {
    const [text, expected] = await reopen(marked);
    expect(text).toBe(expected);
  });
});
