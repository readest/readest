import type { ChapterDigest, DigestEvent } from './types';

/**
 * Cross-chapter views over the chapter digests.
 *
 * These are plain derivations of what the digest already stored, so they cost
 * no model calls and need no extra persistence.
 */

/** One event placed on the book's timeline. */
export interface TimelineEntry extends DigestEvent {
  sectionIndex: number;
  chapterTitle: string;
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
