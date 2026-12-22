/** A text to put in the field for the first `length` letters typed. */
export interface Candidate {
  text: string;
  length: number;
}

type Word = [cost: number, text: string];

const TONES = 'ˊˇˋ˙';
/** Words that need more letters than were typed come after those that don't by this much. */
const COMPLETION_COST = 10;

/** Words by how they are typed: a list from apps/readest-lite/scripts/keyboard-words.py. */
export class WordList {
  // One string and not a map: a Kindle has little memory, and a map of it takes long to build.
  constructor(private readonly lines: string) {}

  /** Where the first line that isn't sorted before `key` starts. */
  private seek(key: string) {
    let low = 0;
    let high = this.lines.length;
    while (low < high) {
      const start = this.lines.lastIndexOf('\n', ((low + high) >> 1) - 1) + 1;
      if (this.lines.slice(start, start + key.length) < key) low = this.next(start);
      else high = start;
    }
    return low;
  }

  private next(start: number) {
    return this.lines.indexOf('\n', start) + 1;
  }

  private wordsAt(start: number): Word[] {
    const [, ...words] = this.lines.slice(start, this.next(start) - 1).split(' ');
    return words.map((word) => [Number(word.slice(0, 2)), word.slice(2)]);
  }

  private words(key: string): Word[] {
    const start = this.seek(`${key} `);
    return this.lines.startsWith(`${key} `, start) ? this.wordsAt(start) : [];
  }

  private completions(prefix: string): Word[] {
    let start = this.seek(`${prefix}*`);
    if (this.lines.startsWith(`${prefix}*`, start)) return this.wordsAt(start);
    const words: Word[] = [];
    for (; this.lines.startsWith(prefix, start); start = this.next(start)) {
      words.push(...this.wordsAt(start));
    }
    return words;
  }

  /** The likeliest run of words for as many of the letters as words can be found for. */
  private sentence(typed: string): Candidate & { cost: number } {
    const best: { cost: number; text: string }[] = [{ cost: 0, text: '' }];
    for (let from = 0; from < typed.length; from++) {
      const before = best[from];
      if (!before) continue;
      for (let to = from + 1; to <= typed.length; to++) {
        const key = typed.slice(from, to);
        const start = this.seek(key);
        if (!this.lines.startsWith(key, start)) break;
        if (this.lines[start + key.length] !== ' ' || TONES.includes(typed[to]!)) continue;
        const [cost, text] = this.wordsAt(start)[0]!;
        if (before.cost + cost < (best[to]?.cost ?? Infinity)) {
          best[to] = { cost: before.cost + cost, text: before.text + text };
        }
      }
    }
    const length = best.length - 1;
    return { ...best[length]!, length };
  }

  candidates(typed: string): Candidate[] {
    const found = new Map<string, Candidate>();
    const add = (text: string, length: number) => {
      if (length && !found.has(text)) found.set(text, { text, length });
    };
    const sentence = this.sentence(typed);
    const completions = this.completions(typed).map(
      ([cost, text]): Word => [cost + COMPLETION_COST, text],
    );
    const whole = [...this.words(typed), ...completions];
    if (sentence.length === typed.length) whole.push([sentence.cost, sentence.text]);
    whole.sort(([a], [b]) => a - b);
    for (const [, text] of whole) add(text, typed.length);
    add(sentence.text, sentence.length);
    for (let length = typed.length - 1; length > 0; length--) {
      if (TONES.includes(typed[length]!)) continue;
      for (const [, text] of this.words(typed.slice(0, length))) add(text, length);
    }
    return [...found.values()];
  }
}

const KANA_ROWS: Record<string, string> = {
  '': 'あ い う え お',
  k: 'か き く け こ',
  g: 'が ぎ ぐ げ ご',
  s: 'さ し す せ そ',
  z: 'ざ じ ず ぜ ぞ',
  t: 'た ち つ て と',
  d: 'だ ぢ づ で ど',
  n: 'な に ぬ ね の',
  h: 'は ひ ふ へ ほ',
  b: 'ば び ぶ べ ぼ',
  p: 'ぱ ぴ ぷ ぺ ぽ',
  m: 'ま み む め も',
  y: 'や い ゆ いぇ よ',
  r: 'ら り る れ ろ',
  w: 'わ うぃ う うぇ を',
  f: 'ふぁ ふぃ ふ ふぇ ふぉ',
  v: 'ゔぁ ゔぃ ゔ ゔぇ ゔぉ',
  j: 'じゃ じ じゅ じぇ じょ',
  sh: 'しゃ し しゅ しぇ しょ',
  ch: 'ちゃ ち ちゅ ちぇ ちょ',
  ts: 'つぁ つぃ つ つぇ つぉ',
  th: 'てゃ てぃ てゅ てぇ てょ',
  dh: 'でゃ でぃ でゅ でぇ でょ',
  x: 'ぁ ぃ ぅ ぇ ぉ',
  xy: 'ゃ ぃ ゅ ぇ ょ',
};
const KANA: Record<string, string> = { nn: 'ん', xtu: 'っ', xtsu: 'っ' };
for (const [consonant, row] of Object.entries(KANA_ROWS)) {
  row.split(' ').forEach((kana, i) => {
    KANA[consonant + 'aiueo'[i]] = kana;
    // き → きゃ きぃ きゅ きぇ きょ
    if (i === 1 && /^[kgsztdnhbpmr]$/.test(consonant)) {
      Array.from('ゃぃゅぇょ', (small, j) => {
        KANA[`${consonant}y${'aiueo'[j]}`] = kana + small;
      });
    }
  });
}

/** Turns the romaji that `typed` ends with into kana once it is complete: `ほnd` → `ほんd`. */
export const toKana = (typed: string) =>
  typed
    .replace(/n(?=[^aiueoyn])/, 'ん')
    .replace(/([a-z])(?=\1)(?!n)|t(?=ch)/, 'っ')
    .replace(/[a-z]+$/, (romaji) => KANA[romaji] ?? romaji);

const toKatakana = (kana: string) =>
  kana.replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));

/** What the letters typed on the keyboard of `lang` can stand for, the likeliest first. */
export const getCandidates = (lang: string, typed: string, words: WordList): Candidate[] => {
  if (lang !== 'ja') return words.candidates(typed);
  const kana = typed.replace(/n$/, 'ん').replace(/[a-z]+$/, '');
  if (!kana) return [];
  const candidates = words.candidates(kana);
  const partial = candidates.findIndex(({ length }) => length < kana.length);
  const asTyped = [kana, toKatakana(kana)].map((text) => ({ text, length: kana.length }));
  candidates.splice(partial < 0 ? candidates.length : partial, 0, ...asTyped);
  return candidates.filter(({ text }, i) => candidates.findIndex((c) => c.text === text) === i);
};
