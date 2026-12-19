import { createSegmenter } from '../../public/workers/library-search-algorithms.js';

export interface TextMatch {
  start: number;
  end: number;
}

export const compileSearchRegex = (pattern: string, matchCase: boolean): RegExp => {
  try {
    return new RegExp(pattern, matchCase ? 'g' : 'gi');
  } catch {
    const error = new Error('Invalid regular expression');
    Object.assign(error, { code: 'INVALID_REGEX' });
    throw error;
  }
};

export const findRegexMatches = (text: string, regex: RegExp, limit = Infinity): TextMatch[] => {
  const matches: TextMatch[] = [];
  regex.lastIndex = 0;
  for (const match of text.matchAll(regex)) {
    if (match[0].length === 0) continue;
    matches.push({ start: match.index, end: match.index + match[0].length });
    if (matches.length >= limit) break;
  }
  return matches;
};

// Soft hyphens (U+00AD) are invisible line-break hints, and tools like
// Calibre's Polish EPUB put them inside most words, so search ignores them:
// match on the text without them, then map spans back with `toSource`.
// Returns null when the text has none.
export const stripSoftHyphens = (text: string) => {
  if (!text.includes('\u00AD')) return null;
  const offsets: number[] = [];
  for (let index = 0; index < text.length; index++) {
    if (text.charCodeAt(index) !== 0xad) offsets.push(index);
  }
  return {
    text: text.replace(/\u00AD/g, ''),
    toSource: ({ start, end }: TextMatch): TextMatch => ({
      start: offsets[start]!,
      end: offsets[end - 1]! + 1,
    }),
  };
};

// Matches arrive in end order. Track word starts with one bit per UTF-16 offset
// so overlapping phrases can share words without keeping the whole word list.
export function* wholeWordMatches(text: string, spans: Iterator<TextMatch, void>, locale = 'en') {
  let match = spans.next().value;
  if (!match) return;

  const starts = new Uint8Array(Math.ceil(text.length / 8));
  const bit = (index: number) => 1 << (index & 7);
  for (const word of createSegmenter(locale).segment(text)) {
    const end = word.index + word.segment.length;
    if (word.isWordLike) starts[word.index >>> 3]! |= bit(word.index);
    while (match.end <= end) {
      const { start } = match;
      if (word.isWordLike && match.end === end && starts[start >>> 3]! & bit(start)) yield match;
      match = spans.next().value;
      if (!match) return;
    }
  }
}
