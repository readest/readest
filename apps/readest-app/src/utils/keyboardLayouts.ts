/** The on-screen keyboard's letters by language, a row at a time from the top. */
export const KEYBOARD_LAYOUTS: Record<string, string[]> = {
  en: ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'],
  fr: ['àâçéèêëîïôùûœ', 'azertyuiop', 'qsdfghjklm', 'wxcvbn'],
  de: ['qwertzuiopü', 'asdfghjklöä', 'yxcvbnmß'],
  es: ['áéíóúü¿¡', 'qwertyuiop', 'asdfghjklñ', 'zxcvbnm'],
  it: ['àèéìòù', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm'],
  pt: ['áâãàéêíóôõú', 'qwertyuiop', 'asdfghjklç', 'zxcvbnm'],
  ko: ['ㅂㅈㄷㄱㅅㅛㅕㅑㅐㅔ', 'ㅁㄴㅇㄹㅎㅗㅓㅏㅣ', 'ㅋㅌㅊㅍㅠㅜㅡ'],
  ja: ['qwertyuiop', 'asdfghjklー', 'zxcvbnm'],
  'zh-CN': ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'],
  'zh-TW': [
    'ㄅㄉˇˋㄓˊ˙ㄚㄞㄢㄦ',
    'ㄆㄊㄍㄐㄔㄗㄧㄛㄟㄣ',
    'ㄇㄋㄎㄑㄕㄘㄨㄜㄠㄤ',
    'ㄈㄌㄏㄒㄖㄙㄩㄝㄡㄥ',
  ],
};

const SHIFTED: Record<string, string> = {
  ㅂ: 'ㅃ',
  ㅈ: 'ㅉ',
  ㄷ: 'ㄸ',
  ㄱ: 'ㄲ',
  ㅅ: 'ㅆ',
  ㅐ: 'ㅒ',
  ㅔ: 'ㅖ',
  // 'ß'.toUpperCase() is 'SS'
  ß: 'ẞ',
};
/** What the keys of a row type with Shift. */
export const shiftRow = (row: string) =>
  Array.from(row, (letter) => SHIFTED[letter] ?? letter.toUpperCase()).join('');

/**
 * The languages whose letters stand for words to choose from, with the signs offered until a letter
 * is typed: first the comma and the period.
 */
export const WORD_LANGS: Record<string, string> = {
  ja: '、。「」？！・『』（）…〜',
  'zh-CN': '，。？！、：；“”《》（）…',
  'zh-TW': '，。？！、：；「」『』《》（）…',
};

export const SYMBOL_ROWS = ['1234567890-', '@#$%&*()_+=', '/\\|<>[]{}~^', '.,:;!?\'"`€£'];
