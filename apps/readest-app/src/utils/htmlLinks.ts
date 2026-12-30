import { openReadingLink } from './open';

/**
 * For a click in rendered HTML or Markdown (a note, a description): follow the
 * link it hit outside the app. Left alone, a link loads over Readest itself,
 * and the apps have no way back. Returns whether there was a link.
 */
export const followHtmlLink = (event: React.SyntheticEvent): boolean => {
  const link = (event.target as Element).closest('a');
  if (!link) return false;
  event.preventDefault();
  event.stopPropagation();
  const href = link.getAttribute('href') ?? '';
  if (/^(https?:\/\/|mailto:)/i.test(href)) openReadingLink(href);
  return true;
};
