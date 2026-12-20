import type { ChapterDigest, DigestEvent } from './types';

/**
 * Cross-chapter views over the chapter digests.
 *
 * Both are plain derivations of what the digest already stored, so they cost
 * no model calls and need no extra persistence.
 */

/** One event placed on the book's timeline. */
export interface TimelineEntry extends DigestEvent {
  sectionIndex: number;
  chapterTitle: string;
}

/** A planted thread, and the chapter that paid it off when one did. */
export interface ForeshadowingEntry {
  text: string;
  sectionIndex: number;
  chapterTitle: string;
  /** `sectionIndex` of the chapter that paid it off; null while unresolved. */
  paidAt: number | null;
}

function bySection(a: ChapterDigest, b: ChapterDigest): number {
  return a.sectionIndex - b.sectionIndex;
}

function completedChapters(chapters: ChapterDigest[]): ChapterDigest[] {
  return chapters.filter((chapter) => chapter.status === 'complete').sort(bySection);
}

/** Every event in reading order, tagged with the chapter it came from. */
export function buildTimeline(chapters: ChapterDigest[]): TimelineEntry[] {
  return completedChapters(chapters).flatMap((chapter) =>
    chapter.events.map((event) => ({
      ...event,
      sectionIndex: chapter.sectionIndex,
      chapterTitle: chapter.chapterTitle,
    })),
  );
}

/**
 * Compare a payoff against a plant. The model writes both freely, so the
 * same thread arrives with different punctuation, case and wording; a
 * containment test on the normalized text is the cheapest useful match.
 */
function normalized(text: string): string {
  return text.toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
}

function closes(paid: string, planted: string): boolean {
  const payoff = normalized(paid);
  const plant = normalized(planted);
  if (!payoff || !plant) return false;
  return payoff.includes(plant) || plant.includes(payoff);
}

/**
 * The book's foreshadowing ledger, in the order the threads were planted.
 *
 * A thread counts as paid when any chapter from the planting chapter onward
 * lists a matching payoff. A repeat of the same thread in a later chapter is
 * folded into the first entry so re-mentions don't multiply the list.
 */
export function buildForeshadowingLedger(chapters: ChapterDigest[]): ForeshadowingEntry[] {
  const completed = completedChapters(chapters);
  const seen = new Set<string>();
  const entries: ForeshadowingEntry[] = [];

  for (const chapter of completed) {
    for (const planted of chapter.foreshadowing.planted) {
      const key = normalized(planted);
      if (!key || seen.has(key)) continue;
      seen.add(key);

      const payer = completed.find(
        (candidate) =>
          candidate.sectionIndex >= chapter.sectionIndex &&
          candidate.foreshadowing.paid.some((paid) => closes(paid, planted)),
      );
      entries.push({
        text: planted,
        sectionIndex: chapter.sectionIndex,
        chapterTitle: chapter.chapterTitle,
        paidAt: payer ? payer.sectionIndex : null,
      });
    }
  }

  return entries;
}
