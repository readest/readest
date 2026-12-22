/** The on-screen keyboard's letters by language, a row at a time from the top. */
export const KEYBOARD_LAYOUTS: Record<string, string[]> = {
  en: ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'],
  fr: ['àâçéèêëîïôùûœ', 'azertyuiop', 'qsdfghjklm', 'wxcvbn'],
  de: ['qwertzuiopü', 'asdfghjklöä', 'yxcvbnmß'],
  es: ['áéíóúü¿¡', 'qwertyuiop', 'asdfghjklñ', 'zxcvbnm'],
  it: ['àèéìòù', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm'],
  pt: ['áâãàéêíóôõú', 'qwertyuiop', 'asdfghjklç', 'zxcvbnm'],
};

export const SYMBOL_ROWS = ['1234567890-', '@#$%&*()_+=', '/\\|<>[]{}~^', '.,:;!?\'"`€£'];
