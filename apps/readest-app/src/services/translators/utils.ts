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

// Abbreviations that must be followed by a name (a person or a place): their
// trailing period is never a sentence end, even before a capitalized word
// (`Mr. Smith`, `Mt. Everest`).
// `sr`/`jr` are suffixes ("John Smith Jr."), not prefixes: they can end a
// sentence, so they are not glued unconditionally.
const NAME_PREFIXES = new Set(
  'mr mrs ms messrs mme mlle dr prof mgr mons fr rev hon pres gov sen rep gen col maj capt lt sgt cmdr adm supt insp prin treas secy mt ste'.split(
    ' ',
  ),
);

// Prefixes that double as units/ordinals: after a number they end the sentence
// (`6 ft.`, `1st.`); otherwise they are place/saint prefixes (`Ft. Knox`,
// `St. Paul`) and glue the name that follows.
const NUMBER_SENSITIVE_PREFIXES = new Set(['st', 'ft', 'pt']);

// Other abbreviations are glued only when what follows is a continuation — a
// lowercase word, a number, or another initial — not a fresh capitalized
// sentence. That keeps `No. 5` / `Jan. 5` together while leaving `No. She left.`
// and `He sat. She left.` as two sentences: `no`, `sat`, `sun`, … double as
// ordinary words. Org suffixes that can end a sentence (`Corp.`, `Inc.`, `Ltd.`)
// and `etc.` are deliberately absent.
const ABBREVIATIONS = new Set(
  // street and place suffixes
  (
    'ave blvd rd ln ct pl ter pkwy hwy natl intl fed terr bldg apt dept univ assn ' +
    // book and scholarly references
    'no nos fig figs vol vols ch chap pts bk bks ed eds edn pp para sec sect eq app introd pref fwd trans op cit ibid loc fol ' +
    // latin and scholarly connectives
    'vs cf ca approx viz al vv id ' +
    // months and weekdays
    'jan feb mar apr jun jul aug sep sept oct nov dec mon tue tues wed thu thur thurs fri sat sun'
  ).split(' '),
);

const startsWithInitial = (segment: string) => /^[A-Za-z]\./.test(segment);
const startsWithContinuation = (segment: string) => /^[a-z0-9]/.test(segment);

// `Intl.Segmenter` (UAX #29) does not know abbreviations, so it reports a false
// sentence boundary after them. Decide whether to glue the next segment back
// using what follows, so a real sentence end is not swallowed.
const shouldGlue = (prev: string, next: string): boolean => {
  const trimmed = prev.replace(/\s+$/, '');
  const word = trimmed.match(/([A-Za-z]+)\.$/);
  if (word) {
    const abbrev = word[1]!.toLowerCase();
    if (NAME_PREFIXES.has(abbrev)) return true;
    if (NUMBER_SENSITIVE_PREFIXES.has(abbrev)) {
      const before = trimmed.slice(0, trimmed.length - word[0]!.length);
      // An attached digit is an ordinal (1st.); a spaced number before ft/pt is a
      // unit (6 ft.), but before st it is a numbered place (10 St. James), which
      // still glues the name that follows.
      const isOrdinalOrUnit = abbrev === 'st' ? /\d$/.test(before) : /\d\s*$/.test(before);
      if (isOrdinalOrUnit) {
        return startsWithContinuation(next) || startsWithInitial(next);
      }
      return true;
    }
    if (ABBREVIATIONS.has(abbrev)) {
      return startsWithContinuation(next) || startsWithInitial(next);
    }
  }
  // A terminal run of letter-periods (U.S., A. D., J. R. R., or a lone letter).
  if (/(?:^|[\s(])(?:[A-Za-z]\.[ \t]*)+$/.test(trimmed)) {
    // A number, a lowercase word, or another initial always continues it.
    if (startsWithContinuation(next) || startsWithInitial(next)) return true;
    // A capitalized word glues only after a spaced multi-letter run (personal
    // initials or A. D. taking a name/year: `J. R. R. Tolkien`, `U. S. Grant`).
    // A compact acronym (`U.S.`) or a lone sentence-final letter (`plan B.`)
    // ends the sentence instead of swallowing what follows.
    return /(?:[A-Za-z]\.[ \t]+)+[A-Za-z]\.$/.test(trimmed);
  }
  return false;
};

/** Segments text into sentences, gluing back the false breaks at abbreviations. */
const segmentSentences = (text: string): string[] => {
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' });
  const segments = Array.from(segmenter.segment(text), ({ segment }) => segment);
  const sentences: string[] = [];
  for (let i = 0; i < segments.length; i++) {
    const prev = sentences[sentences.length - 1];
    if (prev !== undefined && shouldGlue(prev, segments[i]!)) {
      sentences[sentences.length - 1] = prev + segments[i]!;
    } else {
      sentences.push(segments[i]!);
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
