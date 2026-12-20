import { describe, expect, test } from 'vitest';

import { buildTimeline } from '@/services/ai/digest/ledger';
import type { ChapterDigest } from '@/services/ai/digest/types';

function chapter(sectionIndex: number, overrides: Partial<ChapterDigest> = {}): ChapterDigest {
  return {
    kind: 'chapter',
    id: `bookhash:chapter:${sectionIndex}`,
    bookHash: 'bookhash',
    sectionIndex,
    chapterTitle: `Chapter ${sectionIndex + 1}`,
    contentHash: `hash-${sectionIndex}`,
    status: 'complete',
    summary: `Summary ${sectionIndex + 1}`,
    characters: [],
    events: [],
    foreshadowing: { planted: [], paid: [] },
    quotes: [],
    model: 'digest-model',
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  };
}

describe('buildTimeline', () => {
  test('orders events by chapter and keeps importance', () => {
    const chapters = [
      chapter(2, { events: [{ text: 'The gate falls', importance: 3 }] }),
      chapter(0, {
        events: [
          { text: 'A stranger arrives', importance: 1 },
          { text: 'The letter is burned', importance: 2 },
        ],
      }),
    ];

    expect(buildTimeline(chapters)).toEqual([
      { text: 'A stranger arrives', importance: 1, sectionIndex: 0, chapterTitle: 'Chapter 1' },
      { text: 'The letter is burned', importance: 2, sectionIndex: 0, chapterTitle: 'Chapter 1' },
      { text: 'The gate falls', importance: 3, sectionIndex: 2, chapterTitle: 'Chapter 3' },
    ]);
  });

  test('skips failed chapters', () => {
    const chapters = [
      chapter(0, { status: 'failed', events: [{ text: 'never parsed', importance: 2 }] }),
      chapter(1, { events: [{ text: 'The duel', importance: 3 }] }),
    ];

    expect(buildTimeline(chapters).map((entry) => entry.text)).toEqual(['The duel']);
  });

  test('returns nothing for an empty digest', () => {
    expect(buildTimeline([])).toEqual([]);
  });
});
