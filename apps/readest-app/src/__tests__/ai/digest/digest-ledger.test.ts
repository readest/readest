import { describe, expect, test } from 'vitest';

import { buildForeshadowingLedger, buildTimeline } from '@/services/ai/digest/ledger';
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

describe('buildForeshadowingLedger', () => {
  test('marks a plant as paid by a later chapter', () => {
    const chapters = [
      chapter(0, { foreshadowing: { planted: ['the broken sword'], paid: [] } }),
      chapter(1, { foreshadowing: { planted: [], paid: ['the broken sword'] } }),
    ];

    expect(buildForeshadowingLedger(chapters)).toEqual([
      {
        text: 'the broken sword',
        sectionIndex: 0,
        chapterTitle: 'Chapter 1',
        paidAt: 1,
      },
    ]);
  });

  test('leaves a plant unresolved when nothing pays it off', () => {
    const chapters = [
      chapter(0, { foreshadowing: { planted: ['a sealed letter'], paid: [] } }),
      chapter(1, { foreshadowing: { planted: [], paid: ['the sword'] } }),
    ];

    expect(buildForeshadowingLedger(chapters)).toEqual([
      {
        text: 'a sealed letter',
        sectionIndex: 0,
        chapterTitle: 'Chapter 1',
        paidAt: null,
      },
    ]);
  });

  test('ignores a payoff that comes before the plant', () => {
    const chapters = [
      chapter(0, { foreshadowing: { planted: [], paid: ['the broken sword'] } }),
      chapter(1, { foreshadowing: { planted: ['the broken sword'], paid: [] } }),
    ];

    expect(buildForeshadowingLedger(chapters)).toEqual([
      {
        text: 'the broken sword',
        sectionIndex: 1,
        chapterTitle: 'Chapter 2',
        paidAt: null,
      },
    ]);
  });

  test('counts a payoff in the planting chapter itself', () => {
    const chapters = [
      chapter(0, { foreshadowing: { planted: ['the omen'], paid: ['the omen came true'] } }),
    ];

    expect(buildForeshadowingLedger(chapters)[0]?.paidAt).toBe(0);
  });

  test('matches across punctuation and case differences', () => {
    const chapters = [
      chapter(0, { foreshadowing: { planted: ['The Broken Sword'], paid: [] } }),
      chapter(1, { foreshadowing: { planted: [], paid: ['…the broken sword, at last.'] } }),
    ];

    expect(buildForeshadowingLedger(chapters)[0]?.paidAt).toBe(1);
  });

  test('keeps one entry when the same plant repeats in a later chapter', () => {
    const chapters = [
      chapter(0, { foreshadowing: { planted: ['the broken sword'], paid: [] } }),
      chapter(2, { foreshadowing: { planted: ['the broken sword'], paid: [] } }),
    ];

    expect(buildForeshadowingLedger(chapters)).toHaveLength(1);
  });

  test('skips failed chapters', () => {
    const chapters = [
      chapter(0, {
        status: 'failed',
        foreshadowing: { planted: ['never parsed'], paid: [] },
      }),
    ];

    expect(buildForeshadowingLedger(chapters)).toEqual([]);
  });
});
