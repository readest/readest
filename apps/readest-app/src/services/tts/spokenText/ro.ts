import { abbreviations, BEFORE, capitalizeLike, type Rule } from './rules';

// The Romanian Edge voices don't know most abbreviations: "dl. Popescu" is
// read "dele Popescu" and "cap. XII" as letters.

const ROMAN_DIGITS: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
const ROMAN_TO_99 = '(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})';
const ROMAN = `M{0,3}(?:CM|CD|D?C{0,3})${ROMAN_TO_99}`;

const romanToNumber = (roman: string) =>
  [...roman].reduce((sum, c, i) => {
    const value = ROMAN_DIGITS[c]!;
    return sum + (value < (ROMAN_DIGITS[roman[i + 1] ?? ''] ?? 0) ? -value : value);
  }, 0);

const WORDS = {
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
  'prof. univ.': 'profesor universitar',
  'conf. univ.': 'conferențiar universitar',
  'lect. univ.': 'lector universitar',
  'ing.': 'inginer',
  'arh.': 'arhitect',
  'av.': 'avocat',
  'gh.': 'Gheorghe',
  'șt.': 'Ștefan',
  'şt.': 'Ștefan',
  'etc.': 'etcetera',
  'ș.a.': 'și altele',
  'ş.a.': 'și altele',
  'ș.a.m.d.': 'și așa mai departe',
  'ş.a.m.d.': 'și așa mai departe',
  'î.Hr.': 'înainte de Hristos',
  'î.hr.': 'înainte de Hristos',
  'd.Hr.': 'după Hristos',
  'd.hr.': 'după Hristos',
  'î.e.n.': 'înaintea erei noastre',
  'e.n.': 'era noastră',
  'cca.': 'circa',
  'aprox.': 'aproximativ',
  'de ex.': 'de exemplu',
  'nr. crt.': 'numărul curent',
};

// Read out only before a number: "cap", "art" and "sc" also end sentences.
const BEFORE_NUMBER = {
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

// Without a dot, dl is also a decilitre; lt. is also litres.
const BEFORE_NAME = {
  dl: 'domnul',
  dna: 'doamna',
  'lt.': 'locotenent',
  'jud.': 'județul',
  'com.': 'comuna',
};
const NAME = '(?=\\s*(?:\\p{Lu}|(?:dr|prof|conf|lect|ing|arh|av|col|lt)\\.))';
// col. is also co-authors, or a column: col. IV.
const NOT_NUMERAL = `(?!\\s*(?=[IVXLCDM]{2})${ROMAN}(?!\\p{L}))`;

// A street can start with a number: str. 1 Decembrie.
const STREETS = {
  'str.': 'strada',
  'bd.': 'bulevardul',
  'b-dul': 'bulevardul',
  'șos.': 'șoseaua',
  'şos.': 'șoseaua',
};

const MONTHS =
  'ianuarie februarie martie aprilie mai iunie iulie august septembrie octombrie noiembrie decembrie'.split(
    ' ',
  );

const FEMALE_SAINT =
  /^(?:Treime|Cruce|Liturghie|Vineri|Evanghelie|Carte|Împărt[ăa][șş]anie)$|[aă]$/iu;
const MALE_SAINT = /^(?:Toma|Luca|Mina|Sava|Nichita|Zaharia|Ilia|Anania|Iona|Varnava)$/i;
const SAINTS = /^(?:Apostoli|Arhangheli|Împăra[țţ]i|Mucenici|Părin[țţ]i|Trei)$/iu;

// Fonts from before Unicode: books made with them hold ª º þ Þ for Ș ș ț Ț.
const LEGACY_LETTERS: Record<string, string> = {
  ª: 'Ș',
  º: 'ș',
  þ: 'ț',
  Þ: 'Ț',
  ã: 'ă',
  Ã: 'Ă',
};
const LEGACY_WORD = /[þÞ]|[ªº]\p{L}|[aeiouãâî]º/iu;
// Text that has these is not from such a font: a Þ in it is Icelandic.
const UNICODE_LETTER = /[ășțşţ]/i;

const modernizeWord = (word: string, legacy: boolean) => {
  if (legacy) word = word.replace(/[ªºþÞãÃ]/g, (c) => LEGACY_LETTERS[c]!);
  // The spelling before 1993: cînd, pîine, sînt. An î after a vowel or one of
  // these prefixes starts a word of its own (neîntrerupt, subînțeles).
  if (/^s[îÎ]nt(?:em|e[țţ]i)?$/i.test(word)) return word.replace(/[îÎ]/, 'u');
  if (/^(?:sub|des|dez|super|din)î/i.test(word)) return word;
  return word.replace(/([bcdfghjklmnprsșştțţvxz])î(?=\p{L})/giu, (match, before: string) =>
    match.endsWith('Î') ? `${before}Â` : `${before}â`,
  );
};

export const romanianRules: Rule[] = [
  // A chapter heading that is only a numeral. A lone letter may be a drop cap,
  // and past 99 they are words and abbreviations too (CD, CV, MIX).
  [
    new RegExp(`^(\\s*)(?=[IVXLC]{2}|[IVX]\\.)(${ROMAN_TO_99})(?=\\.?\\s*$)`, 'gu'),
    (roman) => String(romanToNumber(roman)),
  ],
  [
    new RegExp(
      `(${BEFORE}(?:(?:cap|vol)\\.\\s*|(?:(?:sub)?capitolul|volumul|partea|cartea|actul|scena|tomul|anul)\\s+))(?=[IVX]|[LCDM][IVXLCDM])(${ROMAN})(?![\\p{L}\\p{N}-])`,
      'giu',
    ),
    (roman) =>
      roman !== roman.toUpperCase() ? null : roman === 'I' ? 'întâi' : String(romanToNumber(roman)),
  ],
  abbreviations({ 'sec.': 'secolul' }, '(?=\\s*[IVX]+(?![\\p{L}\\p{N}]))'),
  [
    new RegExp(`(${BEFORE})([Ss]f\\.)(?=\\s*\\p{Lu})`, 'gu'),
    (word, rest) => {
      const name = rest.match(/^\s*(\p{L}+)/u)?.[1] ?? '';
      if (SAINTS.test(name)) return capitalizeLike('sfinții', word);
      const female = FEMALE_SAINT.test(name) && !MALE_SAINT.test(name);
      return capitalizeLike(female ? 'sfânta' : 'sfântul', word);
    },
  ],
  [
    new RegExp(`(${BEFORE})(\\d{1,2}\\.(?:0?[1-9]|1[0-2])\\.\\d{4})(?!\\.?\\p{N})`, 'gu'),
    (date) => {
      const [day, month, year] = date.split('.').map(Number);
      return `${day} ${MONTHS[month! - 1]} ${year}`;
    },
  ],
  abbreviations(BEFORE_NUMBER, '(?=\\s*(?:\\d|(?:[IVXL]|[IVXLCDM]{2,})(?!\\p{L}|-\\p{Ll})))'),
  abbreviations({ 'alin.': 'alineatul' }, '(?=\\s*\\(\\d)'),
  abbreviations({ 'lit.': 'litera' }, '(?=\\s*\\p{Ll}\\))'),
  abbreviations(BEFORE_NAME, NAME),
  abbreviations({ 'col.': 'colonel' }, NOT_NUMERAL + NAME),
  abbreviations(STREETS, '(?=\\s*(?:\\d+\\s+)?\\p{Lu})'),
  abbreviations(WORDS, '(?=\\p{Lu}|[^\\p{L}\\p{N}-]|$)'),
  [
    /()(\p{L}+)/gu,
    (word, _rest, source) =>
      modernizeWord(word, LEGACY_WORD.test(source) && !UNICODE_LETTER.test(source)),
  ],
];
