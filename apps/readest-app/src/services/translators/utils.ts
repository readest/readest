import { Book } from '@/types/book';
import {
  code6392to6391,
  isSameLang,
  isValidLang,
  normalizedLangCode,
  normalizeToFullLang,
} from '@/utils/lang';
import { getLocale } from '@/utils/misc';

/**
 * Splits a long text into chunks of at most `maxLength` UTF-16 code units,
 * breaking on sentence ends, newlines or spaces whenever possible without
 * splitting a Unicode grapheme cluster. Shared by the providers whose upstream
 * APIs cap the length of a single request.
 */
export function splitTextIntoChunks(text: string, maxLength: number): string[] {
  if (text.length <= maxLength) return [text];

  const boundaries = Array.from(
    new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text),
    ({ index }) => index,
  );
  boundaries.push(text.length);

  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = start;
    for (const boundary of boundaries) {
      if (boundary <= start) continue;
      if (boundary - start > maxLength) break;
      end = boundary;
    }
    if (end === start) {
      throw new Error('translate cannot fit a grapheme cluster within the request limit');
    }

    const window = text.slice(start, end);
    let cut = end;
    const sentenceEnd = Math.max(
      window.lastIndexOf('. '),
      window.lastIndexOf('! '),
      window.lastIndexOf('? '),
      window.lastIndexOf('\n'),
    );
    if (sentenceEnd > maxLength / 2) {
      cut = start + sentenceEnd + 1;
    } else {
      const space = window.lastIndexOf(' ');
      if (space > maxLength / 2) cut = start + space + 1;
    }
    chunks.push(text.slice(start, cut));
    start = cut;
  }
  return chunks;
}

/**
 * Splits one sentence longer than `maxLength` at clause boundaries (`, ` `; ` or a
 * closing quote; never a colon, which introduces a quotation) into roughly equal pieces.
 * Pieces keep their trailing whitespace, so joining them restores the input.
 */
function splitAtClauses(text: string, maxLength: number): string[] {
  const boundary = /(?:[,;]["”’']?|[”’"])\s+/g;
  const pieces: string[] = [];
  let rest = text;
  while (rest.length > maxLength) {
    // Aim for the fewest equal pieces that fit, so long runs of short clauses are not
    // over-split into many tiny requests.
    const target = rest.length / Math.ceil(rest.length / maxLength);
    let best = -1;
    for (const match of rest.matchAll(boundary)) {
      const end = match.index + match[0].length;
      if (end < rest.length && Math.abs(end - target) < Math.abs(best - target)) best = end;
    }
    if (best <= 0) break;
    pieces.push(rest.slice(0, best));
    rest = rest.slice(best);
  }
  pieces.push(rest);
  return pieces;
}

// Multi-letter abbreviations whose trailing period is not a sentence end when
// followed by a capitalized name/number (`Mr. Smith`, `Vol. Two`, `Mt. Everest`).
// `Intl.Segmenter` splits before that capital, so these are glued back. Only
// abbreviations that essentially never end a sentence are listed: org suffixes
// that do (`Corp.`, `Inc.`, `Ltd.`) and `etc.` are deliberately excluded, because
// gluing those would swallow a real following sentence. Single-letter initialisms
// (B. C., A. D., U. S., e.g., i.e.) are matched by pattern in `endsWithAbbreviation`.
const ABBREVIATIONS = new Set(
  // honorifics and titles
  (
    'mr mrs ms messrs mme mlle dr prof mgr mons fr rev sr jr hon pres gov sen rep gen col maj capt lt sgt cmdr adm supt insp prin treas secy ' +
    // saints and place names
    'st mt ft pt ste ave blvd rd ln ct pl ter pkwy hwy natl intl fed terr bldg apt dept univ assn ' +
    // book and scholarly references
    'no nos fig figs vol vols ch chap pts bk bks ed eds edn pp para sec sect eq app introd pref fwd trans op cit ibid loc fol ' +
    // latin and scholarly connectives
    'vs cf ca approx viz al vv id ' +
    // months and weekdays
    'jan feb mar apr jun jul aug sep sept oct nov dec mon tue tues wed thu thur thurs fri sat sun'
  ).split(' '),
);

// `Intl.Segmenter` (UAX #29) does not know abbreviations, so it reports a false
// sentence boundary after them. A segment ending in an abbreviation period is
// therefore glued to the next one rather than treated as a sentence end.
const endsWithAbbreviation = (segment: string): boolean => {
  const trimmed = segment.replace(/\s+$/, '');
  if (/(?:^|[\s(])(?:[A-Za-z]\.)+$/.test(trimmed)) return true;
  const word = trimmed.match(/([A-Za-z]+)\.$/);
  return !!word && ABBREVIATIONS.has(word[1]!.toLowerCase());
};

/** Segments text into sentences, gluing back the false breaks at abbreviations. */
const segmentSentences = (text: string): string[] => {
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' });
  const sentences: string[] = [];
  for (const { segment } of segmenter.segment(text)) {
    const prev = sentences[sentences.length - 1];
    if (prev !== undefined && endsWithAbbreviation(prev)) {
      sentences[sentences.length - 1] = prev + segment;
    } else {
      sentences.push(segment);
    }
  }
  return sentences;
};

/**
 * Like `splitTextIntoChunks`, but packs whole sentences into chunks of at most `maxChunk`
 * and pre-splits only sentences longer than `maxSentence` at clause boundaries. Yandex
 * cuts long sentences mid-clause on its own; sending the clauses of such a sentence in
 * separate requests keeps each request a self-contained unit. Joining restores the input.
 *
 * Sentences come from `Intl.Segmenter` with abbreviation-aware gluing, not a naive
 * split on `.`, so dates like `A. D. 90` and references like `B. C.` are never cut
 * mid-clause.
 */
export function splitTextIntoSentenceChunks(
  text: string,
  maxChunk: number,
  maxSentence: number,
): string[] {
  const sentences = segmentSentences(text);
  const chunks: string[] = [];
  let current = '';
  const add = (piece: string, forceNew: boolean) => {
    if (current && (forceNew || current.length + piece.length > maxChunk)) {
      chunks.push(current);
      current = '';
    }
    current += piece;
  };
  for (const sentence of sentences) {
    const clauses =
      sentence.length > maxSentence ? splitAtClauses(sentence, maxSentence) : [sentence];
    clauses.forEach((clause, clauseIndex) => {
      splitTextIntoChunks(clause, maxChunk).forEach((part, partIndex) =>
        add(part, clauseIndex > 0 || partIndex > 0),
      );
    });
  }
  if (current) chunks.push(current);
  return chunks;
}

/** Translate To's "Book Language": write in each book's own language (#8262). */
export const BOOK_LANGUAGE = 'book';

/**
 * The language Translate To names for a book. Book Language is the language
 * the book declares, with Chinese kept in its script; a book that declares
 * none gives '', which callers fill with the system language as for System
 * Language.
 */
export const resolveTargetLang = (targetLang?: string | null, book?: Book | null): string => {
  if (targetLang !== BOOK_LANGUAGE) return targetLang || '';
  const declared = book?.metadata?.language;
  const lang = Array.isArray(declared) ? declared[0] : declared;
  if (!lang || !isValidLang(lang)) return '';
  const code = normalizedLangCode(lang);
  const short = code6392to6391(code) || code;
  return short === 'zh' ? normalizeToFullLang(lang) : short;
};

export const isTranslationAvailable = (book?: Book | null, translateTargetLang?: string | null) => {
  if (!book || book.format === 'PDF') {
    return false;
  }
  const targetLanguage = resolveTargetLang(translateTargetLang, book);

  const primaryLanguage = book.primaryLanguage || '';
  if (!primaryLanguage || primaryLanguage.toLowerCase() === 'und') {
    return false;
  }

  if (targetLanguage && isSameLang(primaryLanguage, targetLanguage)) {
    return false;
  }

  if (!targetLanguage && isSameLang(primaryLanguage, getLocale())) {
    return false;
  }

  return true;
};
