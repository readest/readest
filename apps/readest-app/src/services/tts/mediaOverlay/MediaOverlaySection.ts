// One section's narration index: SMIL pars resolved against the live section
// document, grouped into blocks, ready to drive both playback and the timeline.
//
// Pars are the narration units, so they take the place foliate's sentence
// segmentation holds for synthesized speech. Because each par already names the
// element it narrates, marks and audio clips are 1:1 by construction and no
// text-to-audio alignment is needed anywhere.

import type { BookDoc } from '@/libs/document';
import type { PairedAudiobookAbsSource, PairedAudiobookBookOrbitSource } from '@/types/book';
import { expandRangeOverRuby } from '@/utils/ruby';
import { getTextFromRange } from '@/utils/sel';
import { normalizeLyricText } from '@/utils/ttsLyrics';
import { createTTSNodeFilter } from '../nodeFilter';
import type { TimelineSentence } from '../SectionTimeline';
import { parseSmil } from './parseSmil';

export interface NarrationPar {
  // Section-global ordinal; doubles as the SSML mark name. foliate restarts
  // mark names per block, but nothing downstream requires that, and unique
  // names let the client resolve a mark to its clip without tracking blocks.
  markName: string;
  blockIndex: number;
  // Range over the narrated element's text (or its image, when it has no
  // text), in the section document.
  range: Range;
  text: string;
  audioHref: string;
  clipBegin: number;
  clipEnd: number;
}

// What Read Aloud shows and saves as the sentence being read. Clips can time
// single words or phrases; those are joined into the sentence they make up. A
// clip of a sentence or more stands for itself.
export interface NarrationSentence {
  // Ordinal of its first clip.
  firstPar: number;
  range: Range;
  text: string;
}

export type NarrationTextTiming = 'exact' | 'approximate';

export interface OverlayLocalTrack {
  path: string;
  startOffset: number;
  duration: number;
}

// One external recording (Audiobookshelf, BookOrbit, or local paired audiobook)
// that plays in place of the audio files a book's Media Overlays name, for a
// read-aloud EPUB that came without embedded audio (#8598, #8658).
export interface OverlayRecording {
  href: string;
  // Where each of those files starts in it, in seconds.
  offsets: Map<string, number>;
  source?: PairedAudiobookAbsSource | PairedAudiobookBookOrbitSource;
  // Multi-file local paired audiobook tracks mapped onto one global timeline.
  // Absent for single-file local audiobooks (played directly via `href`) and
  // for streamed sources (whose tracks live on `source`).
  localTracks?: OverlayLocalTrack[];
  narrator?: string;
  // Owning book hash for paired offline copies (e.g. BookOrbit-paired EPUB).
  bookHash?: string;
}

const SSML_NS = 'http://www.w3.org/2001/10/synthesis';

// Mirrors foliate's `blockTags` in tts.js (not exported), so paragraph-level
// navigation lands on the same units it would for synthesized speech.
const BLOCK_TAGS = new Set([
  'article',
  'aside',
  'audio',
  'blockquote',
  'caption',
  'details',
  'dialog',
  'div',
  'dl',
  'dt',
  'dd',
  'figure',
  'footer',
  'form',
  'figcaption',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hgroup',
  'hr',
  'li',
  'main',
  'math',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'tr',
]);

// A whole-paragraph par is its own block; word- or phrase-level pars inside one
// paragraph share it, which is what makes word-by-word highlighting fall out of
// the recording's own granularity.
const blockAncestor = (el: Element): Element => {
  let node: Element | null = el;
  while (node) {
    if (BLOCK_TAGS.has(node.localName)) return node;
    node = node.parentElement;
  }
  return el.ownerDocument.body ?? el;
};

// A range over the element's TEXT, with both boundaries inside text nodes and
// surrounding whitespace excluded.
//
// Not `selectNodeContents(el)`: that puts both boundaries on the element itself,
// and foliate's getCFI then emits a degenerate range CFI whose start and end
// paths are identical (`...,/10[id],/10[id]`). Readest's TTS highlighter
// round-trips every range through a CFI before drawing, so such a range
// re-anchored to nothing and the highlight silently never painted. foliate's own
// TTS ranges come from its text walker and are always text-node-based; these
// have to match. Returns null for an element with no readable text (a narrated
// image), which `mediaRangeOf` covers instead.
const isRubyAnnotationNode = (node: Node): boolean => {
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  return Boolean(el?.closest('rt, rp, rtc'));
};

const textRangeOf = (doc: Document, el: Element): Range | null => {
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  // A par that targets a reading itself keeps it; any other skips readings.
  const skipsReadings = !isRubyAnnotationNode(el);
  let first: Text | null = null;
  let last: Text | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
    if (skipsReadings && isRubyAnnotationNode(text)) continue;
    if (!text.data.trim()) continue;
    first ??= text;
    last = text;
  }
  if (!first || !last) return null;

  const startOffset = first.data.length - first.data.trimStart().length;
  const endOffset = last.data.trimEnd().length;
  const range = doc.createRange();
  range.setStart(first, startOffset);
  range.setEnd(last, endOffset);
  return range;
};

// The paragraph a spoken range starts in, as a text range: the block paragraph
// navigation steps by. A PDF text layer is read sentence by sentence and has no
// paragraphs, so it gives none.
export const paragraphRangeOf = (range: Range): Range | null => {
  const node = range.startContainer;
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  if (!el || el.closest('.textLayer')) return null;
  return textRangeOf(el.ownerDocument, blockAncestor(el));
};

const MEDIA_SELECTOR = 'img, svg, image, video';

// A target with no text but an image in it (a title page drawn as a picture, a
// map whose alt text the narrator reads) still plays its clip, over a range from
// the target's start to inside its last image. The highlighter round-trips the
// range through a CFI, and foliate reads an element boundary (el, i) back as
// (el, 0): selectNode(target) would come back from the parent's start and paint
// the text before the image, and selectNodeContents(target) collapses when the
// target ends in Readest's cfi-inert skip link (a section's last element). Both
// ends here are element starts, so they survive, and the overlayer paints the
// images the range touches. A bare <img> target has no inside to end in: it
// comes back collapsed and paints nothing, but its clip still plays.
const mediaRangeOf = (doc: Document, el: Element): Range | null => {
  const media = el.matches(MEDIA_SELECTOR) ? el : [...el.querySelectorAll(MEDIA_SELECTOR)].at(-1);
  if (!media) return null;
  const range = doc.createRange();
  range.setStart(el, 0);
  if (media === el) range.setEndAfter(el);
  else range.setEnd(media, 0);
  return range;
};

// The par's text is never spoken, but parseSSMLMarks drops a mark with no
// letter or digit, which would skip the clip. Carry the image's description
// when it has one.
const describeMedia = (el: Element): string => {
  const media = el.matches(MEDIA_SELECTOR) ? el : el.querySelector(MEDIA_SELECTOR)!;
  const label = (
    el.getAttribute('aria-label') ||
    media.getAttribute('aria-label') ||
    media.getAttribute('alt') ||
    ''
  ).trim();
  return /[\p{L}\p{N}]/u.test(label) ? label : 'image';
};

const escapeXML = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const clipAsSentence = (par: NarrationPar, firstPar: number): NarrationSentence => ({
  firstPar,
  range: par.range,
  text: par.text,
});

const startsBeforeEndOf = (a: Range, b: Range) =>
  a.compareBoundaryPoints(Range.END_TO_START, b) < 0;

type TextFilter = (node: Node) => number;

// `filter` is for synthesized voices, which skip notes. Keep a note the
// recording reads, one holding an element of `clipIds`, but not its marker: the
// number would run two sentences into one ("broke.1 Rain").
const keepNarratedNotes =
  (filter: TextFilter, clipIds: Set<string>): TextFilter =>
  (node) => {
    const verdict = filter(node);
    if (verdict !== NodeFilter.FILTER_REJECT || node.nodeType !== Node.ELEMENT_NODE) return verdict;
    const el = node as Element;
    if (el.matches('a, sup')) return verdict;
    const isRead = [el, ...el.querySelectorAll('[id]')].some(({ id }) => clipIds.has(id));
    return isRead ? NodeFilter.FILTER_SKIP : verdict;
  };

// A sentence as a line of text: without the note markers inside its range, and
// with a space where only a line break parts two words. Read in place, as DOM
// edits are slow in a document with a live range per clip.
const sentenceText = (range: Range, filter: TextFilter): string => {
  const { startContainer, startOffset, endContainer, endOffset } = range;
  if (startContainer === endContainer && startContainer.nodeType === Node.TEXT_NODE) {
    if (isRubyAnnotationNode(startContainer)) return '';
    return normalizeLyricText((startContainer.nodeValue ?? '').slice(startOffset, endOffset));
  }
  const doc = startContainer.ownerDocument ?? document;
  const walker = doc.createTreeWalker(
    range.commonAncestorContainer,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    (node) => {
      if (node.nodeType !== Node.ELEMENT_NODE || (node as Element).localName === 'br') {
        return NodeFilter.FILTER_ACCEPT;
      }
      const el = node as Element;
      if (/^(rt|rp|rtc)$/i.test(el.localName)) return NodeFilter.FILTER_REJECT;
      return el.closest('ruby') ? NodeFilter.FILTER_SKIP : filter(node);
    },
  );
  // Start beside the range's first node, not at the top of its ancestor: in a
  // chapter with no paragraphs that is the whole chapter, for every sentence.
  const first =
    startContainer.nodeType === Node.TEXT_NODE
      ? startContainer
      : startContainer.childNodes[startOffset];
  walker.currentNode = first ? (first.previousSibling ?? first.parentNode!) : startContainer;
  let text = '';
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const pos = range.comparePoint(node, 0);
    if (pos > 0) break;
    if (node.nodeType === Node.TEXT_NODE) {
      if (pos < 0 && node !== startContainer) continue;
      if (!isRubyAnnotationNode(node)) {
        const value = node.nodeValue ?? '';
        const start = node === startContainer ? startOffset : 0;
        text += value.slice(start, node === endContainer ? endOffset : undefined);
      }
      if (node === endContainer) break;
    } else if (pos === 0) {
      text += ' ';
    }
  }
  return normalizeLyricText(text);
};

const countLetters = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, '').length;

// Whether each clip's text ends where one of the plain sentences of `text` does.
const areSentences = (clips: string[], text: string, segmenter: Intl.Segmenter): boolean => {
  const ends = new Set<number>();
  let end = 0;
  for (const { segment } of segmenter.segment(text)) {
    end += countLetters(segment);
    ends.add(end);
  }
  end = 0;
  return clips.every((clip) => {
    const letters = countLetters(clip);
    if (letters === 0) return false;
    end += letters;
    return ends.has(end);
  });
};

// Join the clips that fall inside one of `ranges`, the section's sentences in
// document order.
const joinClips = (
  pars: NarrationPar[],
  ranges: Range[],
  filter: TextFilter,
): NarrationSentence[] => {
  // The one sentence each clip is part of, or -1 when it reaches into several
  // or into none (text that segmentation skips).
  let at = 0;
  const sentenceOf = pars.map(({ range }) => {
    // Playback order can step back in the text (see MediaOverlayTTS.from).
    if (at > 0 && startsBeforeEndOf(range, ranges[at - 1]!)) at = 0;
    while (at < ranges.length && !startsBeforeEndOf(range, ranges[at]!)) at++;
    const reaches = (index: number) => !!ranges[index] && startsBeforeEndOf(ranges[index], range);
    return reaches(at) && !reaches(at + 1) ? at : -1;
  });
  const inSentence = sentenceOf.filter((index) => index >= 0);
  const isWordTimed = inSentence.length > 3 * new Set(inSentence).size;

  const segmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' });
  const sentences: NarrationSentence[] = [];
  for (let first = 0, end = 0; first < pars.length; first = end) {
    const index = sentenceOf[first]!;
    end = first + 1;
    while (index >= 0 && sentenceOf[end] === index) end++;
    const clips = pars.slice(first, end);
    if (clips.length > 1) {
      const range = ranges[index]!.cloneRange();
      // Segmentation reads a kana ruby without its base, so a sentence opening
      // with one starts after the base the clip includes.
      const { startContainer, startOffset } = clips[0]!.range;
      if (range.comparePoint(startContainer, startOffset) < 0) {
        range.setStart(startContainer, startOffset);
      }
      const text = sentenceText(range, filter);
      // "No. I am fine." is one range, as "No." may abbreviate a number. A
      // recording timed by sentence has two clips there, and they stay apart.
      const clipText = (clip: NarrationPar) => sentenceText(clip.range, filter);
      if (isWordTimed || !areSentences(clips.map(clipText), text, segmenter)) {
        sentences.push({ firstPar: first, range, text });
        continue;
      }
    }
    sentences.push(...clips.map((par, i) => clipAsSentence(par, first + i)));
  }
  return sentences;
};

export class MediaOverlaySection {
  readonly pars: NarrationPar[];
  readonly sentences: NarrationSentence[];
  readonly blocks: NarrationPar[][] = [];
  readonly textTiming: NarrationTextTiming;
  #lang: string;
  #byMark: Map<string, NarrationPar>;
  #sentenceIndexes: number[];

  constructor(
    pars: NarrationPar[],
    lang: string,
    textTiming: NarrationTextTiming = 'exact',
    sentences = pars.map(clipAsSentence),
  ) {
    this.pars = pars;
    this.sentences = sentences;
    this.#sentenceIndexes = sentences.flatMap(({ firstPar }, i) =>
      new Array<number>((sentences[i + 1]?.firstPar ?? pars.length) - firstPar).fill(i),
    );
    this.#lang = lang || 'en';
    this.textTiming = textTiming;
    this.#byMark = new Map(pars.map((par) => [par.markName, par]));
    for (const par of pars) {
      (this.blocks[par.blockIndex] ??= []).push(par);
    }
  }

  get blockCount(): number {
    return this.blocks.length;
  }

  parByMark(markName: string): NarrationPar | undefined {
    return this.#byMark.get(markName);
  }

  // Ordinal of the sentence a par is part of, or -1 for no par.
  sentenceIndexOf(parIndex: number): number {
    return this.#sentenceIndexes[parIndex] ?? -1;
  }

  sentenceByMark(markName: string): NarrationSentence | undefined {
    return this.sentences[this.sentenceIndexOf(Number(markName))];
  }

  // The pars a `speak()` call covers: from `markName` to the end of its block,
  // matching how foliate truncates a block's SSML at the resume mark.
  parsFrom(markName: string): NarrationPar[] {
    const par = this.#byMark.get(markName);
    if (!par) return [];
    const block = this.blocks[par.blockIndex]!;
    return block.slice(block.indexOf(par));
  }

  // SSML for one block, optionally truncated to start at `fromMark`. The text
  // is carried only so the controller's mark bookkeeping works unchanged — the
  // client speaks nothing, it plays the recording.
  ssmlForBlock(blockIndex: number, fromMark?: string | null): string | undefined {
    const block = this.blocks[blockIndex];
    if (!block?.length) return undefined;
    const start = fromMark ? block.findIndex((par) => par.markName === fromMark) : 0;
    const pars = start > 0 ? block.slice(start) : block;
    // No separator between pars: the text run following a <mark> is attributed
    // to that mark, so a joining space would end up inside the preceding mark's
    // text. Nothing synthesizes this SSML, so only the per-mark text matters.
    const body = pars.map((par) => `<mark name="${par.markName}"/>${escapeXML(par.text)}`).join('');
    return `<speak xmlns="${SSML_NS}" xml:lang="${this.#lang}">${body}</speak>`;
  }

  // Exact durations, so the scrubber and chapter time are the recording's own
  // rather than an estimate. One entry per par, not per sentence: seeking and
  // the clock work on clips.
  timelineSentences(): TimelineSentence[] {
    return this.pars.map((par) => ({
      blockIndex: par.blockIndex,
      markName: par.markName,
      range: par.range,
      text: par.text,
      duration: par.clipEnd - par.clipBegin,
    }));
  }
}

export const loadMediaOverlaySection = async (
  book: BookDoc,
  sectionIndex: number,
  doc: Document,
  lang: string,
  nodeFilter: TextFilter = createTTSNodeFilter(),
  recording: OverlayRecording | null = null,
): Promise<MediaOverlaySection | null> => {
  const overlay = book.sections?.[sectionIndex]?.mediaOverlay;
  if (!overlay?.href || !book.loadText) return null;

  let xml: string | null = null;
  try {
    xml = await book.loadText(overlay.href);
  } catch (e) {
    console.warn('[TTS] failed to load media overlay', overlay.href, e);
    return null;
  }
  if (!xml) return null;

  const pars: NarrationPar[] = [];
  const clipIds = new Set<string>();
  let blockIndex = -1;
  let lastBlockEl: Element | null = null;
  for (const smilPar of parseSmil(xml, overlay.href)) {
    const el = doc.getElementById(smilPar.textId);
    if (!el) continue;
    const textRange = textRangeOf(doc, el);
    const range = textRange ?? mediaRangeOf(doc, el);
    if (!range) continue;
    const text = textRange
      ? getTextFromRange(textRange, isRubyAnnotationNode(el) ? [] : ['rt', 'rp', 'rtc']).trim()
      : describeMedia(el);

    clipIds.add(smilPar.textId);
    const blockEl = blockAncestor(el);
    if (blockEl !== lastBlockEl) {
      blockIndex += 1;
      lastBlockEl = blockEl;
    }
    const offset = recording?.offsets.get(smilPar.audioHref) ?? 0;
    pars.push({
      markName: String(pars.length),
      blockIndex,
      range,
      text,
      audioHref: recording?.href ?? smilPar.audioHref,
      clipBegin: offset + smilPar.clipBegin,
      clipEnd: offset + smilPar.clipEnd,
    });
  }

  if (!pars.length) return null;
  let sentences: NarrationSentence[] | undefined;
  try {
    // The sentences a synthesized voice would read.
    const { getSentences } = await import('foliate-js/tts.js');
    const { textWalker } = await import('foliate-js/text-walker.js');
    const filter = keepNarratedNotes(nodeFilter, clipIds);
    const ranges = Array.from(getSentences(doc, textWalker, filter, 'sentence'), ({ range }) =>
      expandRangeOverRuby(range),
    );
    sentences = joinClips(pars, ranges, filter);
  } catch (e) {
    // No Intl.Segmenter, or a language tag it rejects: the recording still plays.
    console.warn('[TTS] could not group narration into sentences', e);
  }
  return new MediaOverlaySection(pars, lang, 'exact', sentences);
};
