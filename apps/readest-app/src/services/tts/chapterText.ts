// Paragraph extraction shared by the AI recognition dialog and the SSML
// playback pipeline, so the text the model sees matches the text spoken.

const CHAPTER_PARAGRAPH_SELECTOR = 'p, li, blockquote, h1, h2, h3, h4';

const isSpeakable = (text: string): boolean => {
  const compact = text.replace(/\s+/g, '');
  return compact.length > 0 && !/^[\p{P}\p{S}]+$/u.test(compact);
};

export const paragraphsOfBody = (body: ParentNode | null | undefined): string[] => {
  if (!body) return [];
  return Array.from(body.querySelectorAll(CHAPTER_PARAGRAPH_SELECTOR))
    .map((el) => el.textContent?.trim() ?? '')
    .filter(isSpeakable);
};

export const paragraphsOfContents = (
  contents: readonly { doc?: Document | null }[] | undefined,
): string[] => {
  const out: string[] = [];
  for (const content of contents ?? []) out.push(...paragraphsOfBody(content?.doc?.body));
  return out;
};
