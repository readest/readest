const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;

/**
 * About how many tokens `text` takes: a CJK character about one, other text
 * about four characters each. Gemini counted within 5% of it on an English and
 * a classical Chinese novel, and about a fifth fewer on modern Chinese: near
 * enough for any model to size requests by.
 */
export const estimateTokens = (text: string): number => {
  const cjk = text.match(CJK)?.length ?? 0;
  return cjk + (text.length - cjk) / 4;
};
