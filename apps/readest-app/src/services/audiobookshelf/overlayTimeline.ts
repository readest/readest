// Where an EPUB's Media Overlays sit on an Audiobookshelf audiobook's timeline
// (#8484), so an item's read-aloud EPUB and its audiobook can share one
// position.
//
// SMIL clips are timed from the start of their own audio file. A read-aloud
// EPUB made from the audiobook (Storyteller) cuts it into one file per chapter
// and names them in order, so laying the files end to end, sorted by name,
// rebuilds the audiobook's timeline. Storyteller stretches each file's clips
// to cover the whole file, so the end of its last clip is the file's length.

import type { BookDoc } from '@/libs/document';
import { parseSmil, smilAudioEnds } from '@/services/tts/mediaOverlay/parseSmil';

/**
 * How far the recording's length may be from the audiobook's before the two
 * are treated as different recordings: the tolerance Storyteller allows when it
 * maps its own read-aloud EPUBs onto the audiobook they came from.
 */
const DURATION_TOLERANCE_SEC = 3;

/** One narrated element, placed on the audiobook's timeline. */
export interface OverlayClip {
  sectionIndex: number;
  /** Zip path of the text document: `${textHref}#${textId}` navigates to the element. */
  textHref: string;
  textId: string;
  /** Seconds into the audiobook. */
  start: number;
}

export interface OverlayTimeline {
  duration: number;
  /** Sorted by `start`. */
  clips: OverlayClip[];
}

export const buildOverlayTimeline = (
  overlays: { sectionIndex: number; href: string; xml: string }[],
): OverlayTimeline | null => {
  const ends = new Map<string, number>();
  for (const { href, xml } of overlays) {
    for (const [audio, end] of smilAudioEnds(xml, href)) {
      ends.set(audio, Math.max(ends.get(audio) ?? 0, end));
    }
  }
  const offsets = new Map<string, number>();
  let duration = 0;
  const files = [...ends.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  for (const file of files) {
    offsets.set(file, duration);
    duration += ends.get(file)!;
  }
  const clips = overlays
    .flatMap(({ sectionIndex, href, xml }) =>
      parseSmil(xml, href).map((par) => ({
        sectionIndex,
        textHref: par.textHref,
        textId: par.textId,
        start: offsets.get(par.audioHref)! + par.clipBegin,
      })),
    )
    .sort((a, b) => a.start - b.start);
  return clips.length ? { duration, clips } : null;
};

/** Reads every section's SMIL from the book and builds its timeline, or null when it has none. */
export const loadOverlayTimeline = async (book: BookDoc): Promise<OverlayTimeline | null> => {
  const loadText = book.loadText?.bind(book);
  if (!loadText) return null;
  const overlays = (book.sections ?? []).flatMap((section, sectionIndex) =>
    section.mediaOverlay?.href ? [{ sectionIndex, href: section.mediaOverlay.href }] : [],
  );
  if (!overlays.length) return null;
  try {
    const texts = await Promise.all(overlays.map(({ href }) => loadText(href)));
    // A missing file would shift every later one: no timeline beats a wrong one.
    if (texts.some((xml) => !xml)) return null;
    return buildOverlayTimeline(overlays.map((overlay, i) => ({ ...overlay, xml: texts[i]! })));
  } catch (error) {
    console.warn('Failed to read the Media Overlays timeline', error);
    return null;
  }
};

/** True when the recording is as long as the audiobook, so they can be taken as the same one. */
export const matchesAudiobook = (timeline: OverlayTimeline, audiobookDuration: number): boolean =>
  Math.abs(timeline.duration - audiobookDuration) <= DURATION_TOLERANCE_SEC;

/** The element being narrated at `seconds` into the audiobook. */
export const overlayClipAt = (timeline: OverlayTimeline, seconds: number): OverlayClip =>
  timeline.clips.findLast((clip) => clip.start <= seconds) ?? timeline.clips[0]!;

/** A page: its section and the range it shows. */
interface Page {
  index: number;
  range: Range;
}

const elementOf = (clip: OverlayClip, page: Page): Element | null =>
  (
    page.range.startContainer.ownerDocument ?? (page.range.startContainer as Document)
  ).getElementById(clip.textId);

/** True when the clip's element shows on the page. */
export const isClipOnPage = (clip: OverlayClip, page: Page): boolean => {
  if (clip.sectionIndex !== page.index) return false;
  const el = elementOf(clip, page);
  return !!el && page.range.intersectsNode(el);
};

/**
 * The clip that stands for a page: the one being narrated when `spoken` (a
 * node of the narrated text) is on it, else the first narrated element shown.
 * Undefined for a page with no narration, such as a cover or contents page.
 */
export const findPageClip = (
  timeline: OverlayTimeline,
  page: Page,
  spoken?: Node | null,
): OverlayClip | undefined => {
  const clips = timeline.clips.filter((clip) => clip.sectionIndex === page.index);
  if (spoken) {
    const narrated = clips.find((clip) => elementOf(clip, page)?.contains(spoken));
    if (narrated) return narrated;
  }
  return clips.find((clip) => isClipOnPage(clip, page));
};
