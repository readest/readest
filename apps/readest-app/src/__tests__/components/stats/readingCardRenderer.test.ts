import { afterEach, describe, expect, it, vi } from 'vitest';
import { drawReadingCard } from '@/components/stats/readingCardRenderer';
import { getReadingCard } from '@/services/statistics/readingStats';
import { QUOTE_CARD_COLORS } from '@/utils/quoteCard';

/** A canvas where a letter is half as wide as its font size, noting what is written on it. */
const fakeCanvas = () => {
  const written: { text: string; width: number; max: number }[] = [];
  const state = { font: '' };
  const measure = (text: string) => (text.length * Number(/([\d.]+)px/.exec(state.font)![1])) / 2;
  const context = new Proxy(state, {
    get: (target, key) => {
      if (key === 'font') return target.font;
      if (key === 'measureText') return (text: string) => ({ width: measure(text) });
      if (key === 'fillText')
        return (text: string, _x: number, _y: number, max: number) =>
          written.push({ text, width: measure(text), max });
      return () => ({ addColorStop: () => {} });
    },
    set: (target, key, value) => {
      if (key === 'font') target.font = value;
      return true;
    },
  });
  const canvas = document.createElement('canvas');
  vi.spyOn(canvas, 'getContext').mockReturnValue(context as unknown as null);
  return { canvas, written };
};

afterEach(() => vi.restoreAllMocks());

describe('drawReadingCard', () => {
  it.each(['landscape', 'story'] as const)('cuts a long list of authors on a %s card', (shape) => {
    const authors = Array.from({ length: 12 }, (_, i) => `Author Number ${i + 1}`).join(', ');
    const event = { bookMd5: 'a', page: 3, totalPages: 9, duration: 90, startTime: 1.6e9 };
    const { canvas, written } = fakeCanvas();

    drawReadingCard(
      canvas,
      {
        book: { bookMd5: 'a', title: 'Anthology', authors },
        card: getReadingCard([event])!,
        streak: 1,
        period: 'session',
        layout: 'paper',
        shape,
        colors: QUOTE_CARD_COLORS.paper,
        quote: '',
        locale: 'en',
      },
      (key) => key,
    );

    // past its room, the canvas would squeeze the line until it can't be read
    const line = written.find(({ text }) => text.startsWith('Author Number 1'))!;
    expect(line.width).toBeLessThanOrEqual(line.max);
    expect(line.text).toMatch(/…$/);
  });
});
