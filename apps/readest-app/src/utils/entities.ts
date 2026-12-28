let decoder: HTMLTextAreaElement | null = null;

/**
 * The text with its HTML entities decoded once.
 *
 * One reused element decodes them: a textarea's content is parsed as text, so
 * nothing in it can load or run. Parsing a new document per text cost seconds
 * on a large Anki deck.
 */
export const decodeEntities = (s: string) => {
  if (!s.includes('&')) return s;
  decoder ??= document.createElement('textarea');
  decoder.innerHTML = s;
  return decoder.value;
};
