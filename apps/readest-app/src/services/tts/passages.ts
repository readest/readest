// Sending a speech service up to a paragraph per request instead of one
// sentence, so that an expressive voice knows what a sentence is part of. What
// is sent together is a passage. When the service times the words of its
// answer, the recording is cut back into its sentences, and everything after
// that (cache, downloads, highlight, Previous and Next) has a recording per
// sentence, as ever. When it doesn't, the passage is one mark of the text.

import type { TTSWordBoundary } from '@/libs/edgeTTS';
import { cutMP3 } from './mp3';
import type { SpeechSynthesisResult } from './providers/types';

// The most text in a request, in UTF-8 bytes: a minute and a half of speech in
// English or Chinese alike. A longer paragraph goes in several, each of whole
// sentences.
export const MAX_PASSAGE_BYTES = 1500;

const encoder = new TextEncoder();
const byteLength = (text: string) => encoder.encode(text).length;

// Text set without spaces between words, and its punctuation.
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\u3000-\u303F\uFF00-\uFFEF]/u;

// Pieces of a text, as written but for the space some of them began with.
const appended = (text: string, next: string) => {
  const spaced =
    /[^\s\p{Ps}\p{Pi}]$/u.test(text) &&
    /^[\p{L}\p{N}\p{Ps}\p{Pi}]/u.test(next) &&
    !UNSPACED.test(text.slice(-1) + next[0]);
  return text + (spaced ? ' ' : '') + next;
};

export const joinTexts = (texts: string[]) => texts.reduce(appended, '');

export const fitsPassage = (texts: string[], next: string) =>
  byteLength(joinTexts([...texts, next])) <= MAX_PASSAGE_BYTES;

type TextPosition = [startIndex: number, startOffset: number, endIndex: number, endOffset: number];
// What foliate's textWalker takes: names the parts of a text, given as the
// strings of its nodes, and has a range made of each.
type Segmenter = <T>(
  strs: string[],
  makeRange: (...at: TextPosition) => T,
  nodes?: Node[],
) => Iterable<[name: string, range: T]>;

const textAt = (strs: string[], [from, start, to, end]: TextPosition) =>
  strs
    .slice(from, to + 1)
    .map((str, i) => str.slice(i === 0 ? start : 0, i === to - from ? end : undefined))
    .join('');

const translationOf = (range: Range) =>
  range.startContainer.parentElement?.closest('.translation-target');

// Foliate's segmenter of a paragraph into sentences, with as many of them in
// each mark as a request takes. A mark keeps the name of its first sentence.
// Translation's text is not joined to the book's: only one may be read.
export const segmentPassages = (segment: Segmenter) =>
  function* (
    strs: string[],
    makeRange: (...at: TextPosition) => Range,
    nodes?: Node[],
  ): Generator<[string, Range]> {
    let open: { name: string; range: Range; texts: string[] } | null = null;
    for (const [name, at] of segment(strs, (...at) => at, nodes)) {
      const text = textAt(strs, at);
      const range = makeRange(...at);
      if (
        open &&
        fitsPassage(open.texts, text) &&
        translationOf(open.range) === translationOf(range)
      ) {
        open.range.setEnd(range.endContainer, range.endOffset);
        open.texts.push(text);
        continue;
      }
      if (open) yield [open.name, open.range];
      open = { name, range, texts: [text] };
    }
    if (open) yield [open.name, open.range];
  };

const TICKS_PER_SECOND = 10_000_000;
// How long before its first word a sentence is cut from the one before it, when
// the pause between them has room for it. Word times can be a little late.
const LEAD_TICKS = 0.12 * TICKS_PER_SECOND;
// How much text can be passed over in finding the next word, for each word not
// found since the last: a word the service spells its own way (“one” for 1)
// must not be taken for the same word further on.
const REACH_CHARS = 40;

// Where each word is in the text, or -1.
const placeWords = (text: string, words: TTSWordBoundary[]): number[] => {
  let from = 0;
  let missed = 0;
  return words.map(({ text: word }) => {
    const at = word.trim() ? text.indexOf(word.trim(), from) : -1;
    if (at < 0 || at - from > REACH_CHARS * (missed + 1)) {
      missed++;
      return -1;
    }
    missed = 0;
    from = at + word.trim().length;
    return at;
  });
};

// The first word of each sentence, or null when one has none.
const firstWords = (sentences: string[], words: TTSWordBoundary[]): number[] | null => {
  const places = placeWords(joinTexts(sentences), words);
  const pauseBefore = (i: number) =>
    words[i]!.offset - words[i - 1]!.offset - words[i - 1]!.duration;
  const firsts = [0];
  for (let i = 1; i < sentences.length; i++) {
    const start = joinTexts(sentences.slice(0, i + 1)).length - sentences[i]!.length;
    const next = places.findIndex((place) => place >= start);
    if (next <= 0) return null;
    // Words not found just before it can be of either sentence: the longest
    // pause among them is where the one ends and the other begins.
    let first = next;
    for (let j = next - 1; j > 0 && places[j]! < 0; j--) {
      if (pauseBefore(j) > pauseBefore(first)) first = j;
    }
    if (first <= firsts[i - 1]!) return null;
    firsts.push(first);
  }
  return firsts;
};

// The recording of each sentence, cut from that of all of them. Null when it
// can't be told where they begin, or the recording isn't an MP3.
export const splitSpeech = (
  { audio, boundaries }: SpeechSynthesisResult,
  sentences: string[],
): SpeechSynthesisResult[] | null => {
  const firsts = firstWords(sentences, boundaries);
  if (!firsts) return null;
  const cuts = firsts.slice(1).map((first) => {
    const { offset } = boundaries[first]!;
    const last = boundaries[first - 1]!;
    const pause = Math.max(0, offset - last.offset - last.duration);
    return (offset - Math.min(LEAD_TICKS, pause / 2)) / TICKS_PER_SECOND;
  });
  const pieces = cutMP3(audio, cuts);
  return (
    pieces &&
    pieces.map((piece, i) => ({
      audio: piece.audio,
      boundaries: boundaries.slice(firsts[i], firsts[i + 1]).map((word) => ({
        ...word,
        offset: word.offset - Math.round(piece.startSec * TICKS_PER_SECOND),
      })),
    }))
  );
};
