/** What an email without a book attachment becomes in the inbox. */
export type BodyCapture =
  | { kind: 'url'; url: string }
  | { kind: 'html'; filename: string; html: string };

// `<`, `>` and `"` never appear unencoded in a URL; plain-text mail wraps
// links as `text <https://...>`.
const URL_PATTERN = /https?:\/\/[^\s<>"]+/g;

// Text around a shared link: a note, a forward header, a signature. A
// forwarded newsletter runs to thousands of characters, and its first link is
// a tracking redirect ("View in browser"), not the article.
const MAX_LINK_NOTE_CHARS = 500;

const filenameFromSubject = (subject = ''): string => {
  const title = subject
    .replace(/^\s*(?:fwd?\s*:\s*)+/i, '')
    .replace(/#[\p{L}\p{N}_-]{1,40}/u, '')
    .replace(/[\\/]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return `${title || 'Email'}.html`;
};

/** A body that only shares a link captures the link; a longer one with HTML
 *  (a forwarded newsletter) is the document itself. */
export const captureFromBody = (email: {
  subject?: string;
  text?: string;
  html?: string;
}): BodyCapture | null => {
  const text = email.text ?? '';
  const url = text.match(URL_PATTERN)?.[0];
  const note = text.replace(URL_PATTERN, '').replace(/\s+/g, ' ').trim();
  if (url && note.length <= MAX_LINK_NOTE_CHARS) return { kind: 'url', url };
  if (email.html) {
    return { kind: 'html', filename: filenameFromSubject(email.subject), html: email.html };
  }
  return url ? { kind: 'url', url } : null;
};
