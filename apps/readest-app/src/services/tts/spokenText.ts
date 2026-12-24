import type { TTSWordBoundary } from '@/libs/edgeTTS';
import { code6392to6391, normalizedLangCode } from '@/utils/lang';

// What a voice is given when it would misread the text as printed. The Edge
// voices read decomposed letters (s + U+0326, as in EPUBs made on macOS) as
// noise, and the Romanian ones don't know most abbreviations: "dl. Popescu"
// is read "dele Popescu" and "cap. XII" as letters. `edits` say which spans of
// `text` replace which spans of the source, so that word highlighting can go
// back to the words on the page.

interface Edit {
  start: number;
  end: number;
  text: string;
}

const isRomanian = (lang: string) => {
  const code = normalizedLangCode(lang);
  return (code6392to6391(code) || code) === 'ro';
};

const ROMAN_DIGITS: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
const ROMAN_TO_99 = '(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})';
const ROMAN = `M{0,3}(?:CM|CD|D?C{0,3})${ROMAN_TO_99}`;

const romanToNumber = (roman: string) =>
  [...roman].reduce((sum, c, i) => {
    const value = ROMAN_DIGITS[c]!;
    return sum + (value < (ROMAN_DIGITS[roman[i + 1] ?? ''] ?? 0) ? -value : value);
  }, 0);

const WORDS: Record<string, string> = {
  'dl.': 'domnul',
  'd-l': 'domnul',
  'd-lui': 'domnului',
  'dna.': 'doamna',
  'd-ra': 'domnișoara',
  'd-voastră': 'dumneavoastră',
  'dv.': 'dumneavoastră',
  'dra.': 'domnișoara',
  'dr.': 'doctor',
  'prof.': 'profesor',
  'univ.': 'universitar',
  'ing.': 'inginer',
  'arh.': 'arhitect',
  'av.': 'avocat',
  'col.': 'colonel',
  'lt.': 'locotenent',
  'gh.': 'Gheorghe',
  'șt.': 'Ștefan',
  'etc.': 'etcetera',
  'ș.a.': 'și altele',
  'ș.a.m.d.': 'și așa mai departe',
  'î.hr.': 'înainte de Hristos',
  'd.hr.': 'după Hristos',
  'î.e.n.': 'înaintea erei noastre',
  'e.n.': 'era noastră',
  'cca.': 'circa',
  'aprox.': 'aproximativ',
  'de ex.': 'de exemplu',
  'nr. crt.': 'numărul curent',
};

// Read out only before a number: "cap", "art" and "sc" also end sentences.
const BEFORE_NUMBER: Record<string, string> = {
  'nr.': 'numărul',
  'pag.': 'pagina',
  'pg.': 'pagina',
  'p.': 'pagina',
  'pp.': 'paginile',
  'cap.': 'capitolul',
  'vol.': 'volumul',
  'fig.': 'figura',
  'art.': 'articolul',
  'alin.': 'alineatul',
  'bl.': 'blocul',
  'sc.': 'scara',
  'et.': 'etajul',
  'ap.': 'apartamentul',
};

// Without a dot, dl is also a decilitre.
const BEFORE_NAME: Record<string, string> = {
  dl: 'domnul',
  dna: 'doamna',
  'str.': 'strada',
  'bd.': 'bulevardul',
  'b-dul': 'bulevardul',
  'jud.': 'județul',
  'com.': 'comuna',
  'șos.': 'șoseaua',
};

const MONTHS =
  'ianuarie februarie martie aprilie mai iunie iulie august septembrie octombrie noiembrie decembrie'.split(
    ' ',
  );

const FEMALE_SAINT = /^(?:Treime|Cruce|Liturghie|Vineri|Împărtășanie)$|[aă]$/iu;
const MALE_SAINT = /^(?:Toma|Luca|Mina|Sava|Nichita|Zaharia|Ilia|Anania|Iona|Varnava)$/i;

// The start of a word. A captured character, as WebKit's older versions can't
// parse a lookbehind.
const BEFORE = '(^|[^\\p{L}\\p{N}.-])';
const alternatives = (words: Record<string, string>) =>
  Object.keys(words)
    .sort((a, b) => b.length - a.length)
    .map((word) => {
      const escaped = word
        .replace(/[\\.]/g, '\\$&')
        .replace(/ /g, '\\s')
        .replace('hr', '\\s?[Hh]r');
      const first = escaped[0]!;
      // Lowercase or capitalised only: DNA is not "doamna".
      return `[${first}${first.toUpperCase()}${first === 'ș' ? 'şŞ' : ''}]${escaped.slice(1)}`;
    })
    .join('|');

const capitalizeLike = (word: string, source: string) =>
  /^\p{Lu}/u.test(source) ? word[0]!.toUpperCase() + word.slice(1) : word;

type Rule = [RegExp, (word: string, rest: string) => string | null];

const lookUp =
  (words: Record<string, string>) =>
  (word: string): string =>
    capitalizeLike(
      words[
        word
          .toLowerCase()
          .replace('ş', 'ș')
          .replace(/\s(?=hr)/, '')
          .replace(/\s/g, ' ')
      ]!,
      word,
    );

// Each pattern captures what precedes the span to replace, then the span.
// Where two rules meet, the first one wins.
const ROMANIAN_RULES: Rule[] = [
  // A chapter heading that is only a numeral. A lone letter may be a drop cap,
  // and past 99 they are words and abbreviations too (CD, CV, MIX).
  [
    new RegExp(`^(\\s*)(?=[IVXLC]{2}|[IVX]\\.)(${ROMAN_TO_99})(?=\\.?\\s*$)`, 'gu'),
    (roman) => String(romanToNumber(roman)),
  ],
  [
    new RegExp(
      `((?:capitolul|cap\\.|volumul|vol\\.|partea|cartea|actul|scena|tomul|anul)\\s+)(?=[IVX]|[LCDM][IVXLCDM])(${ROMAN})(?![\\p{L}\\p{N}-])`,
      'giu',
    ),
    (roman) =>
      roman !== roman.toUpperCase() ? null : roman === 'I' ? 'întâi' : String(romanToNumber(roman)),
  ],
  [new RegExp(`${BEFORE}([Ss]ec\\.)(?=\\s*[IVX]+(?![\\p{L}\\p{N}]))`, 'gu'), () => 'secolul'],
  [
    new RegExp(`${BEFORE}([Ss]f\\.)(?=\\s*\\p{Lu})`, 'gu'),
    (word, rest) => {
      const name = rest.match(/^\s*(\p{L}+)/u)?.[1] ?? '';
      const female = FEMALE_SAINT.test(name) && !MALE_SAINT.test(name);
      return capitalizeLike(female ? 'sfânta' : 'sfântul', word);
    },
  ],
  [
    new RegExp(`${BEFORE}(\\d{1,2}\\.(?:0?[1-9]|1[0-2])\\.\\d{4})(?![\\p{N}.])`, 'gu'),
    (date) => {
      const [day, month, year] = date.split('.').map(Number);
      return `${day} ${MONTHS[month! - 1]} ${year}`;
    },
  ],
  [
    new RegExp(
      `${BEFORE}(${alternatives(BEFORE_NUMBER)})(?=\\s*(?:\\d|(?:[IVXL]|[IVXLCDM]{2,})(?!\\p{L})))`,
      'gu',
    ),
    lookUp(BEFORE_NUMBER),
  ],
  [new RegExp(`${BEFORE}([Aa]lin\\.)(?=\\s*\\(\\d)`, 'gu'), lookUp(BEFORE_NUMBER)],
  [
    new RegExp(`${BEFORE}([Ll]it\\.)(?=\\s*\\p{Ll}\\))`, 'gu'),
    (word) => capitalizeLike('litera', word),
  ],
  [new RegExp(`${BEFORE}(${alternatives(BEFORE_NAME)})(?=\\s*\\p{Lu})`, 'gu'), lookUp(BEFORE_NAME)],
  [
    new RegExp(`${BEFORE}(${alternatives(WORDS)})(?=\\p{Lu}|[^\\p{L}\\p{N}-]|$)`, 'gu'),
    lookUp(WORDS),
  ],
];

// Fonts from before Unicode: books made with them hold ª º þ Þ for Ș ș ț Ț.
const LEGACY_LETTERS: Record<string, string> = {
  ª: 'Ș',
  º: 'ș',
  þ: 'ț',
  Þ: 'Ț',
  ã: 'ă',
  Ã: 'Ă',
};
const LEGACY_WORD = /[þÞ]|[ªº]\p{L}|\p{L}[ªº]/u;

const modernizeWord = (word: string, legacy: boolean) => {
  if (legacy) word = word.replace(/[ªºþÞãÃ]/g, (c) => LEGACY_LETTERS[c]!);
  // The spelling before 1993: cînd, pîine, sînt. An î after a vowel or one of
  // these prefixes starts a word of its own (neîntrerupt, subînțeles).
  if (/^s[îÎ]nt(?:em|eți)?$/i.test(word)) return word.replace(/[îÎ]/, 'u');
  if (/^(?:sub|des|dez|super|din)î/i.test(word)) return word;
  return word.replace(/([bcdfghjklmnprsștțvxz])î(?=\p{L})/giu, (match, before: string) =>
    match.endsWith('Î') ? `${before}Â` : `${before}â`,
  );
};

const romanianEdits = (source: string): Edit[] => {
  const edits: Edit[] = [];
  const add = (start: number, end: number, text: string | null) => {
    if (text === null || text === source.slice(start, end)) return;
    if (!edits.some((edit) => start < edit.end && edit.start < end)) {
      edits.push({ start, end, text });
    }
  };
  for (const [pattern, spell] of ROMANIAN_RULES) {
    for (const match of source.matchAll(pattern)) {
      const span = match[2]!;
      const start = match.index! + match[1]!.length;
      const end = start + span.length;
      const rest = source.slice(end);
      let text = spell(span, rest);
      // The dot of an abbreviation can also be the one that ends the sentence.
      if (text && span.endsWith('.') && /^[\s\p{Pe}\p{Pf}”"]*$/u.test(rest)) text += '.';
      // Printed without a space: dl.Popescu, nr.5.
      if (text && span.endsWith('.') && /^[\p{L}\p{N}]/u.test(rest)) text += ' ';
      add(start, end, text);
    }
  }
  const legacy = LEGACY_WORD.test(source);
  for (const { 0: word, index } of source.matchAll(/\p{L}+/gu)) {
    add(index!, index! + word.length, modernizeWord(word, legacy));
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

/** The text to speak instead of `source`, or null when it is fine as it is. */
export const getSpokenText = (source: string, lang: string): SpokenText | null => {
  const composing: Edit[] = [];
  for (const { 0: letter, index } of source.matchAll(/\p{L}\p{M}+/gu)) {
    const text = letter.normalize('NFC');
    if (text !== letter) composing.push({ start: index!, end: index! + letter.length, text });
  }
  const composed = composing.length ? applyEdits(source, composing) : null;
  const text = composed?.text ?? source;
  const edits = isRomanian(lang) ? romanianEdits(text) : [];
  if (!edits.length) return composed;
  const spelled = applyEdits(text, edits);
  if (!composed) return spelled;
  return {
    text: spelled.text,
    toSourceBoundaries: (boundaries) =>
      composed.toSourceBoundaries(spelled.toSourceBoundaries(boundaries)),
  };
};
