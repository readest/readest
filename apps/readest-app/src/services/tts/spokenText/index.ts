import type { TTSWordBoundary } from '@/libs/edgeTTS';
import { code6392to6391, normalizedLangCode } from '@/utils/lang';
import { romanianRules } from './ro';
import type { Rule } from './rules';

// What a voice is given when it would misread the text as printed: decomposed
// letters (s + U+0326, as in EPUBs made on macOS), which the Edge voices read
// as noise, and what the rules of a language spell out. `edits` say which spans
// of `text` replace which spans of the source, so that word highlighting can go
// back to the words on the page.

// The rules of each language, by its ISO 639-1 code: to cover another language,
// add its own. Where two rules meet, the first one wins.
const RULES: Record<string, Rule[]> = {
  ro: romanianRules,
};

interface Edit {
  start: number;
  end: number;
  text: string;
}

const applyRules = (source: string, rules: Rule[]): Edit[] => {
  const edits: Edit[] = [];
  for (const [pattern, spell] of rules) {
    for (const match of source.matchAll(pattern)) {
      const span = match[2]!;
      const start = match.index! + match[1]!.length;
      const end = start + span.length;
      const rest = source.slice(end);
      let text = spell(span, rest, source);
      if (text === null || text === span) continue;
      // The dot of an abbreviation can also be the one that ends the sentence.
      if (span.endsWith('.') && /^[\s\p{Pe}\p{Pf}”"]*$/u.test(rest)) text += '.';
      // Printed without a space: dl.Popescu, nr.5.
      if (span.endsWith('.') && /^[\p{L}\p{N}]/u.test(rest)) text += ' ';
      if (!edits.some((edit) => start < edit.end && edit.start < end)) {
        edits.push({ start, end, text });
      }
    }
  }
  return edits.sort((a, b) => a.start - b.start);
};

export interface SpokenText {
  text: string;
  // The words the voice reports, as the source writes them.
  toSourceBoundaries(boundaries: TTSWordBoundary[]): TTSWordBoundary[];
}

const applyEdits = (source: string, edits: Edit[]): SpokenText => {
  let text = '';
  let from = 0;
  const spans = edits.map((edit) => {
    text += source.slice(from, edit.start);
    const start = text.length;
    text += edit.text;
    from = edit.end;
    return { start, end: text.length, edit };
  });
  text += source.slice(from);

  // Where an offset of `text` is in the source; inside an edit, its near side.
  const toSource = (offset: number, isEnd: boolean) => {
    let shift = 0;
    for (const { start, end, edit } of spans) {
      if (isEnd ? offset <= start : offset < start) break;
      if (offset < end) return isEnd ? edit.end : edit.start;
      shift = edit.end - end;
    }
    return offset + shift;
  };

  const toSourceBoundaries = (boundaries: TTSWordBoundary[]) => {
    const result: TTSWordBoundary[] = [];
    let cursor = 0;
    let lastEnd = 0;
    for (const boundary of boundaries) {
      const word = boundary.text.trim();
      const index = word ? text.indexOf(word, cursor) : -1;
      if (index < 0) {
        result.push({ ...boundary });
        continue;
      }
      cursor = index + word.length;
      const start = toSource(index, false);
      const end = toSource(cursor, true);
      const last = result[result.length - 1];
      // Several spoken words for one on the page ("ș.a."): one long word.
      if (last && start < lastEnd) {
        last.duration = boundary.offset + boundary.duration - last.offset;
        continue;
      }
      result.push({ ...boundary, text: source.slice(start, end) });
      lastEnd = end;
    }
    return result;
  };
  return { text, toSourceBoundaries };
};

// A letter and its marks, or the letters of a Hangul syllable.
const DECOMPOSED = /\p{L}\p{M}+|[\u1100-\u1112][\u1161-\u1175][\u11A8-\u11C2]?/gu;

/** The text to speak instead of `source`, or null when it is fine as it is. */
export const getSpokenText = (source: string, lang: string): SpokenText | null => {
  const composing: Edit[] = [];
  for (const { 0: letter, index } of source.matchAll(DECOMPOSED)) {
    const text = letter.normalize('NFC');
    // Not shorter: letters that NFC takes apart (Hindi ड़) or only reorders.
    if (text.length < letter.length)
      composing.push({ start: index!, end: index! + letter.length, text });
  }
  const composed = composing.length ? applyEdits(source, composing) : null;
  const text = composed?.text ?? source;
  const code = normalizedLangCode(lang);
  const edits = applyRules(text, RULES[code6392to6391(code) || code] ?? []);
  if (!edits.length) return composed;
  const spelled = applyEdits(text, edits);
  if (!composed) return spelled;
  return {
    text: spelled.text,
    toSourceBoundaries: (boundaries) =>
      composed.toSourceBoundaries(spelled.toSourceBoundaries(boundaries)),
  };
};
