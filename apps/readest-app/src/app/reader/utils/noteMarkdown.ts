import DOMPurify from 'dompurify';
import { Marked } from 'marked';
import markedKatex from 'marked-katex-extension';

// Parser for user-written annotation notes, shared by the sidebar note list
// and the annotation bubble popup so a note previews the same in both (#5785).
// A scoped instance: `.use()` mutates in place, and the export dialog still
// parses with the shared `marked` singleton.
const noteMarkdown = new Marked({ gfm: true }).use(
  markedKatex({
    // Bad math renders red inline with the error on hover instead of throwing.
    throwOnError: false,
    // The default emits MathML + HTML and needs katex.min.css to hide one; no
    // KaTeX stylesheet is loaded here, so equations would render twice.
    output: 'mathml',
    // The default needs a space before the opening `$`, so `word\n$x$` renders
    // as plain text with no error. Cost: `$5 and $10` is math (`\$` escapes).
    nonStandard: true,
  }),
);

// Notes reach dangerouslySetInnerHTML in the sidebar and the popup, and they
// can come from annotation imports and sync, not only the local editor, so the
// HTML is sanitized here once for both sinks. The export preview reuses it for
// the same reason: titles and highlighted text come from book files.
// `utils/sanitize.ts#sanitizeHtml` is not reused: its tag allowlist has no
// MathML and would strip the KaTeX output, which the mathMl profile keeps.
export const sanitizeNoteHtml = (html: string) =>
  stripDataImageSrcs(
    DOMPurify.sanitize(html, {
      USE_PROFILES: { html: true, mathMl: true },
      FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select'],
      // DOMPurify's default URI allowlist has no `blob:` — a local image the
      // app resolves to a `blob:` URL (web) would lose its `src` and render
      // broken. Same-origin `blob:` URLs the app created from the user's own
      // files are safe to show, so the default pattern is repeated here with
      // `blob` added. `data:` is handled separately below, not here: DOMPurify
      // has no option to remove `img` from its data-URI tags.
      ALLOWED_URI_REGEXP:
        /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|matrix|blob):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
    }),
  );

// Notes never persist `data:` image URLs: they are per-session, and one
// would bloat `config.json` past the sync request limit. DOMPurify keeps
// `data:image/*` in `<img src>` by default and offers no switch to turn
// that off, so any that survive sanitizing lose their `src` here — applied
// after DOMPurify, which has normalized attribute quotes to double quotes.
// The Markdown form is replaced with placeholder text before parsing (below).
// The editor only writes `![](attachment:<id>)` references (see
// services/noteImages.ts).
const stripDataImageSrcs = (html: string): string =>
  html.replace(/<img([^>]*?)\ssrc="data:[^"]*"([^>]*?)>/gi, '<img$1$2>');

// Notes never persist `blob:` / `data:` image URLs: both are per-session,
// and a `data:` URL would bloat `config.json` past the sync request limit.
// The editor only writes `![](attachment:<id>)` references (see
// services/noteImages.ts), but a note arriving from sync or import could
// still carry a `data:` image, so those refs are replaced with placeholder
// text here instead of being rendered.
const replaceDataImageRefs = (note: string): string =>
  note.replace(/!\[([^\]]*)\]\(\s*data:[^)]*\)/gi, (_match, alt: string) =>
    alt ? `[图片：${alt}]` : '[图片]',
  );

// `attachment:` is not a URL scheme DOMPurify knows: it strips the `src`
// and leaves a broken `<img>`. Resolve references to real display URLs
// before parsing, and show placeholder text for images that are not
// available (not downloaded yet, or deleted on another device).
const resolveAttachmentRefs = (note: string, imageSrcs?: Record<string, string>): string =>
  note.replace(
    /!\[([^\]]*)\]\(\s*attachment:([^)\s]+)\s*\)/g,
    (_match, alt: string, id: string) => {
      const src = imageSrcs?.[id];
      if (src) return `![${alt}](${src})`;
      return alt ? `[图片：${alt}]` : '[图片]';
    },
  );

export const parseNoteMarkdown = (note: string, imageSrcs?: Record<string, string>) =>
  sanitizeNoteHtml(
    noteMarkdown.parse(resolveAttachmentRefs(replaceDataImageRefs(note), imageSrcs), {
      async: false,
    }),
  );
