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
// text here instead of being rendered. `attachment:` is not a URL scheme
// DOMPurify knows either: references resolve to real display URLs before
// parsing, and unavailable images show the placeholder.
//
// Only actual image tokens are rewritten, in one left-to-right pass:
// image syntax inside code spans/blocks or escaped with a backslash is
// literal text the user wrote, and unmatched openers are left verbatim
// without rescanning the rest of the note for each one.
export type NoteImagePlaceholder = (alt: string) => string;

const defaultPlaceholder: NoteImagePlaceholder = (alt) => (alt ? `[Image: ${alt}]` : '[Image]');

const replaceImageRefs = (
  text: string,
  imageSrcs: Record<string, string> | undefined,
  placeholder: NoteImagePlaceholder,
): string => {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('![', i);
    if (open === -1) break;
    const altEnd = text.slice(open + 2, open + 502).indexOf(']');
    if (altEnd === -1) {
      // No closing bracket within a sane alt length: not an image token.
      // If there is no ']' at all, no later opener can match either.
      if (!text.includes(']', open)) break;
      out += text.slice(i, open + 2);
      i = open + 2;
      continue;
    }
    const close = open + 2 + altEnd;
    const alt = text.slice(open + 2, close);
    let j = close + 1;
    let backslashes = 0;
    while (open - 1 - backslashes >= 0 && text[open - 1 - backslashes] === '\\') backslashes++;
    if (text[j] !== '(' || backslashes % 2 === 1) {
      out += text.slice(i, open + 2);
      i = open + 2;
      continue;
    }
    j++;
    while (j < text.length && /\s/.test(text[j]!)) j++;
    if (text.startsWith('attachment:', j)) {
      const idMatch = /^[^\s)]+/.exec(text.slice(j + 'attachment:'.length, j + 512));
      let k = j + 'attachment:'.length + (idMatch?.[0].length ?? 0);
      while (k < text.length && /\s/.test(text[k]!)) k++;
      if (!idMatch || text[k] !== ')') {
        out += text.slice(i, open + 2);
        i = open + 2;
        continue;
      }
      const src = imageSrcs?.[idMatch[0]];
      out += text.slice(i, open) + (src ? `![${alt}](${src})` : placeholder(alt));
      i = k + 1;
    } else if (text.slice(j, j + 5).toLowerCase() === 'data:') {
      const end = text.indexOf(')', j);
      if (end === -1) break;
      out += text.slice(i, open) + placeholder(alt);
      i = end + 1;
    } else {
      out += text.slice(i, open + 2);
      i = open + 2;
    }
  }
  return out + text.slice(i);
};

// Apply `replaceImageRefs` outside fenced code blocks and inline code
// spans, where image syntax is literal.
const replaceOutsideCode = (
  note: string,
  imageSrcs: Record<string, string> | undefined,
  placeholder: NoteImagePlaceholder,
): string => {
  const lines = note.split('\n');
  const out: string[] = [];
  let fence: string | null = null;
  let chunk: string[] = [];
  const flush = () => {
    if (chunk.length === 0) return;
    out.push(replaceOutsideInlineCode(chunk.join('\n'), imageSrcs, placeholder));
    chunk = [];
  };
  for (const line of lines) {
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      out.push(line);
      if (fenceMatch && fenceMatch[1]![0] === fence[0] && fenceMatch[1]!.length >= fence.length) {
        fence = null;
      }
    } else if (fenceMatch) {
      flush();
      fence = fenceMatch[1]!;
      out.push(line);
    } else {
      chunk.push(line);
    }
  }
  flush();
  return out.join('\n');
};

const replaceOutsideInlineCode = (
  text: string,
  imageSrcs: Record<string, string> | undefined,
  placeholder: NoteImagePlaceholder,
): string => {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const tick = text.indexOf('`', i);
    if (tick === -1) break;
    let runEnd = tick;
    while (text[runEnd] === '`') runEnd++;
    const run = text.slice(tick, runEnd);
    const close = text.indexOf(run, runEnd);
    if (close === -1) break;
    out += replaceImageRefs(text.slice(i, tick), imageSrcs, placeholder);
    out += text.slice(tick, close + run.length);
    i = close + run.length;
  }
  return out + replaceImageRefs(text.slice(i), imageSrcs, placeholder);
};

export const parseNoteMarkdown = (
  note: string,
  imageSrcs?: Record<string, string>,
  placeholder: NoteImagePlaceholder = defaultPlaceholder,
) => {
  // Resolved attachment sources are the app's own (blob: on web,
  // asset://localhost/... on Tauri), but the sanitizer's URI allowlist
  // cannot tell them from an asset: URL a synced or imported note
  // carries, and strips the scheme. Swap in inert placeholder URLs
  // before parsing and restore the trusted sources afterwards, so
  // only sources this app resolved survive.
  const trusted = new Map<string, string>();
  const swapped: Record<string, string> = {};
  for (const [id, src] of Object.entries(imageSrcs ?? {})) {
    const token = `https://note-image.invalid/${trusted.size}`;
    trusted.set(token, src);
    swapped[id] = token;
  }
  const html = sanitizeNoteHtml(
    noteMarkdown.parse(replaceOutsideCode(note, swapped, placeholder), {
      async: false,
    }),
  );
  if (trusted.size === 0) return html;
  return html.replace(
    /<img([^>]*?)\ssrc="(https:\/\/note-image\.invalid\/\d+)"([^>]*?)>/gi,
    (match, before: string, token: string, after: string) => {
      const src = trusted.get(token);
      if (!src) return match;
      const escaped = src.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
      return `<img${before} src="${escaped}"${after}>`;
    },
  );
};
