import { expect, it } from 'vitest';
import { decodeMangaText } from '@/plugins/ocr/mangaOcrDecode';

/** Reads each beam's whole text, as the decoder does with what it keeps of it. */
const makeReader = (read: (text: number[]) => Record<number, number>) => {
  let texts: number[][] = [[]];
  return async (tokens: readonly number[], parents: readonly number[]) => {
    texts = tokens.map((token, index) => [...texts[parents[index]!]!, token]);
    const choices = texts.map((text) =>
      Object.entries({ 7: -90, 8: -91, 9: -92, 10: -93, ...read(text) })
        .map(([token, score]) => ({ token: BigInt(token), score }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 4),
    );
    return {
      tokens: BigInt64Array.from(choices.flat(), ({ token }) => token),
      scores: Float32Array.from(choices.flat(), ({ score }) => score),
    };
  };
};

it('keeps a better sentence even when its first character loses greedy decoding', async () => {
  const result = await decodeMangaText(
    makeReader((text): Record<number, number> => {
      if (text.length === 1) return { 5: -0.6, 6: -0.7 };
      return text[1] === 6 ? { 3: 0 } : { 3: -8, 4: -8, 5: -8, 6: -8 };
    }),
  );
  expect(result.tokens).toEqual([6]);
  expect(result.confidence).toBeGreaterThan(50);
});

it('blocks repeated trigrams and stops cancelled decoding', async () => {
  const result = await decodeMangaText(makeReader(() => ({ 5: -0.3, 3: -1.3 })));
  expect(result.tokens).toEqual([5, 5, 5]);
  await expect(
    decodeMangaText(
      makeReader(() => ({})),
      AbortSignal.abort(),
    ),
  ).rejects.toThrow();
});
