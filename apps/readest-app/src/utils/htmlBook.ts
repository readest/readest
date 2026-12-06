import type { BookDoc, BookMetadata, SectionItem } from '@/libs/document';
import { CFI } from '@/libs/document';
import { detectLanguage } from './lang';
import { buildChapterFootnotes, extractFootnoteDefs } from './mdFootnotes';

// Turn sanitized HTML into an in-memory foliate-js book at runtime (no EPUB
// conversion); shared by the Markdown (.md) and HTML (.html) loaders. The
// document is split into one section per top-level heading so reading
// progress, the cross-device location cursor and TTS section tracking all work
// per chapter — the same contract fb2.js gives a single-file format.
// Layout/font/theme styling applies for free because the reader styles
// whatever HTML the view renders.

const XHTML_NS = 'http://www.w3.org/1999/xhtml';

// Minimal defaults so code blocks wrap inside the paginated column (long lines
// would otherwise overflow and break pagination) and tables/images stay legible
// under every theme. `currentColor` keeps borders readable in dark / e-ink.
const SECTION_STYLE = `
img { max-width: 100%; height: auto; }
pre { white-space: pre-wrap; overflow-wrap: break-word; }
pre, code { font-family: monospace; }
table { border-collapse: collapse; }
th, td { border: 1px solid currentColor; padding: 0.2em 0.5em; }
blockquote { margin-inline: 1em; }
.md-footnotes { margin-block-start: 2em; font-size: 0.9em; }
.md-footnotes hr { width: 30%; margin-inline-start: 0; border: 0; border-top: 1px solid currentColor; opacity: 0.4; }
sup a, .footnote-backref { text-decoration: none; }
.footnote-backref { margin-inline-start: 0.4em; }
`;

const wrapXhtml = (inner: string, dir: 'ltr' | 'rtl'): string =>
  '<?xml version="1.0" encoding="utf-8"?>\n' +
  `<html xmlns="${XHTML_NS}"${dir === 'rtl' ? ' dir="rtl"' : ''}><head><meta charset="utf-8"/>` +
  `<style>${SECTION_STYLE}</style></head><body>${inner}</body></html>`;

const slugify = (text: string): string =>
  text
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, '')
    .replace(/[\s_]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'section';

const isExternalUri = (uri: string): boolean => /^(?:https?|mailto|tel):/i.test(uri);

const IMG_SRC = /(<img\b[^>]*?\ssrc=")([^"]*)(")/g;

interface TocNode {
  label: string;
  href: string;
  subitems?: TocNode[];
}

type HtmlSection = SectionItem & {
  load: () => string;
  loadContent: () => Promise<string>;
  unload: () => void;
};

/**
 * @param safeHtml body markup that already went through `sanitizeHtml`
 * @param metadata the book's metadata as the caller resolved it (title,
 *   identifier and defaults included); an empty language is detected from
 *   the text
 * @param coverBlob an explicit cover; with none and no `coverImageUrl`, the
 *   first image when the document came with its images, else the generated one
 * @param dir the document's reading direction; drives page progression and
 *   is stamped on every section so the text lays out that way too
 * @param loadImage reads an image the markup links by relative path, for a
 *   document that came with its images; a section's images become blob URLs
 *   when it renders and are revoked when it unloads
 */
export function buildHtmlBook(
  safeHtml: string,
  metadata: BookMetadata,
  coverBlob: Blob | null,
  dir: 'ltr' | 'rtl' = 'ltr',
  loadImage?: (src: string) => Promise<Blob | null>,
): BookDoc {
  const docBody = new DOMParser().parseFromString(safeHtml, 'text/html').body;
  // A file that declares no language is read in the language of its text, so
  // Read Aloud offers that language's voices instead of English ones (#6936).
  const language = metadata.language || detectLanguage(docBody.textContent ?? '');
  const firstImage = docBody.querySelector('img[src]')?.getAttribute('src');

  // Lift the collected footnote definitions out before anything else looks at
  // the document: they are re-emitted per chapter below, and taking them out
  // here also keeps the generated "Footnotes" heading out of the TOC.
  const footnoteDefs = extractFootnoteDefs(docBody);

  // Ensure every id is unique (including author-provided ids on raw HTML /
  // footnotes), then give each heading a stable slug id for TOC anchors and
  // internal-link resolution. A repeated author id is renamed on its later
  // occurrences: `idMap` and getElementById both resolve an id once, so two
  // headings sharing one would collapse onto the first. Every original id is
  // reserved up front so a generated name never lands on a later one.
  const idEls = Array.from(docBody.querySelectorAll('[id]')).filter((el) => el.id);
  const originalIds = new Set(idEls.map((el) => el.id));
  const usedIds = new Set<string>();
  const uniqueId = (base: string): string => {
    let id = base;
    let n = 1;
    while (usedIds.has(id) || (id !== base && originalIds.has(id))) id = `${base}-${n++}`;
    usedIds.add(id);
    return id;
  };
  for (const el of idEls) el.id = uniqueId(el.id);
  // All six heading levels, so the TOC mirrors the document outline in full
  // and deep headings stay linkable by anchor (issue #5357).
  const headingEls = Array.from(docBody.querySelectorAll('h1, h2, h3, h4, h5, h6'));
  for (const h of headingEls) {
    if (!h.id) h.id = uniqueId(slugify(h.textContent ?? ''));
  }

  // Split the top-level nodes into sections at <h1> boundaries. Content before
  // the first <h1> becomes a leading preamble section (only when it has real
  // content). A document with no <h1> stays a single section.
  const hasContent = (nodes: ChildNode[]): boolean =>
    nodes.some(
      (n) =>
        n.nodeType === Node.ELEMENT_NODE ||
        (n.nodeType === Node.TEXT_NODE && !!n.textContent?.trim()),
    );
  const groups: ChildNode[][] = [];
  let current: ChildNode[] = [];
  for (const node of Array.from(docBody.childNodes)) {
    if (node.nodeType === Node.ELEMENT_NODE && (node as Element).tagName === 'H1') {
      if (hasContent(current)) groups.push(current);
      current = [node];
    } else {
      current.push(node);
    }
  }
  if (hasContent(current)) groups.push(current);
  if (groups.length === 0) groups.push([]);

  // Give each chapter its own endnote list, numbered from 1, so a reference in
  // chapter 2 resolves within chapter 2 instead of jumping to the end of the
  // book. Must run before the ids below are mapped to sections.
  groups.forEach((nodes, index) => {
    const notes = buildChapterFootnotes(nodes, index, footnoteDefs, uniqueId);
    if (notes) nodes.push(notes);
  });

  // Serialize each section to well-formed XHTML. The input carries HTML5 void
  // tags (<br>, <hr>, <img>) that are parse errors under application/xhtml+xml,
  // so XMLSerializer (not innerHTML) is required. Map every id to its section.
  const serializer = new XMLSerializer();
  const idMap = new Map<string, number>();
  const xhtml = groups.map((nodes, index) => {
    for (const node of nodes) {
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const el = node as Element;
      if (el.id) idMap.set(el.id, index);
      for (const child of Array.from(el.querySelectorAll('[id]'))) {
        if (child.id) idMap.set(child.id, index);
      }
    }
    return wrapXhtml(nodes.map((n) => serializer.serializeToString(n)).join(''), dir);
  });

  // Build a nested heading outline as the TOC, each entry linking to its
  // section index plus heading anchor.
  const root: TocNode[] = [];
  const stack: { level: number; subitems: TocNode[] }[] = [{ level: 0, subitems: root }];
  for (const h of headingEls) {
    const label = (h.textContent ?? '').trim();
    if (!label) continue;
    const level = Number(h.tagName.slice(1));
    const item: TocNode = { label, href: `${idMap.get(h.id) ?? 0}#${h.id}`, subitems: [] };
    while (stack[stack.length - 1]!.level >= level) stack.pop();
    stack[stack.length - 1]!.subitems.push(item);
    stack.push({ level, subitems: item.subitems! });
  }
  const prune = (items: TocNode[]): TocNode[] =>
    items.map(({ label, href, subitems }) => ({
      label,
      href,
      subitems: subitems && subitems.length ? prune(subitems) : undefined,
    }));
  const toc = prune(root);

  // The same transform pipeline EPUB/MOBI content goes through: the reader
  // attaches its content transformers (proofread, simplecc, punctuation, ...)
  // to `book.transformTarget`, and the paginator renders `loadContent()` via
  // srcdoc when it is defined. Transformed content is cached per section and
  // invalidated by unload() (the paginator unloads a section whenever its view
  // is destroyed, e.g. on the viewer recreation a proofread rule change
  // triggers), so rule changes show up on the next load. createDocument()
  // stays raw, mirroring EPUB: TTS replays this same pipeline itself, and a
  // pre-transformed document would double-apply the transformers.
  const transformTarget = new EventTarget();
  const transformed: (string | undefined)[] = new Array(xhtml.length).fill(undefined);
  const imageUrls: string[][] = xhtml.map(() => []);
  // A section can be in two views at once (a footnote popup shows the note's
  // own chapter), so its image URLs are revoked when the last one unloads it.
  const owners: number[] = xhtml.map(() => 0);
  // The serialized markup double-quotes every attribute and escapes `&`.
  const linkImages = async (str: string, index: number): Promise<string> => {
    if (!loadImage) return str;
    const urls = new Map<string, string>();
    const sources = new Set(Array.from(str.matchAll(IMG_SRC), (m) => m[2]!));
    await Promise.all(
      Array.from(sources, async (src) => {
        const blob = await loadImage(src.replaceAll('&amp;', '&')).catch(() => null);
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        imageUrls[index]!.push(url);
        urls.set(src, url);
      }),
    );
    return str.replace(IMG_SRC, (match, head, src, tail) =>
      urls.has(src) ? `${head}${urls.get(src)}${tail}` : match,
    );
  };
  const transformSection = async (index: number): Promise<string> => {
    const cached = transformed[index];
    if (cached !== undefined) return cached;
    const str = await linkImages(xhtml[index]!, index);
    let result = str;
    try {
      const detail: { data: string | Promise<string>; type: string } = {
        data: str,
        type: 'application/xhtml+xml',
      };
      // Readonly, mirroring foliate's Loader.createURL dispatch. These sections
      // carry no spine CFI, so selection-scoped proofread rules fall back to
      // matching their sectionHref against this name; both are the section
      // index ("<index>", or "<index>#<anchor>" via split('#')[0]).
      Object.defineProperty(detail, 'name', { value: String(index) });
      transformTarget.dispatchEvent(new CustomEvent('data', { detail }));
      const out = await detail.data;
      // '' is the reader transform handler's error fallback.
      if (typeof out === 'string' && out) result = out;
    } catch {
      // Keep the raw section on any transform failure.
    }
    transformed[index] = result;
    return result;
  };

  const urls: (string | undefined)[] = new Array(xhtml.length).fill(undefined);
  const sections: HtmlSection[] = xhtml.map((str, index) => ({
    id: String(index),
    // A per-section spine CFI base. foliate-js builds location CFIs as
    // `section.cfi ?? CFI.fake.fromIndex(index)`; an empty string defeats that
    // `??` fallback, so every saved position would collapse to a section-less
    // CFI and reopening would resume from the start. Set the same fake spine
    // CFI foliate would synthesize so positions round-trip across reopens.
    cfi: CFI.fake.fromIndex(index),
    size: new TextEncoder().encode(str).length,
    linear: 'yes',
    load: () => {
      if (urls[index] === undefined) {
        urls[index] = URL.createObjectURL(new Blob([str], { type: 'application/xhtml+xml' }));
      }
      return urls[index]!;
    },
    loadContent: () => {
      owners[index]!++;
      return transformSection(index);
    },
    unload: () => {
      transformed[index] = undefined;
      owners[index] = Math.max(0, owners[index]! - 1);
      if (owners[index]) return;
      for (const url of imageUrls[index]!.splice(0)) URL.revokeObjectURL(url);
    },
    loadText: async () => str,
    createDocument: async () => new DOMParser().parseFromString(str, 'application/xhtml+xml'),
  }));

  const book = {
    metadata: { ...metadata, language },
    rendition: { layout: 'reflowable' as const },
    dir,
    toc,
    sections,
    transformTarget,
    splitTOCHref: (href: string): string[] => (href ? href.split('#') : []),
    getTOCFragment: (doc: Document, id: string): Element | null => doc.getElementById(id),
    resolveHref: (href: string) => {
      const [a, b] = href.split('#');
      if (a) {
        const index = Number(a);
        if (!Number.isInteger(index) || index < 0 || index >= sections.length) return null;
        return { index, anchor: (doc: Document) => (b ? doc.getElementById(b) : null) };
      }
      if (!b) return null;
      const index = idMap.get(b);
      if (index === undefined) return null;
      return { index, anchor: (doc: Document) => doc.getElementById(b) };
    },
    isExternal: (uri: string): boolean => isExternalUri(uri),
    getCover: async (): Promise<Blob | null> =>
      coverBlob ??
      (loadImage && firstImage && !metadata.coverImageUrl
        ? await loadImage(firstImage).catch(() => null)
        : null),
    destroy: () => {
      for (const url of [...urls, ...imageUrls.flat()]) if (url) URL.revokeObjectURL(url);
    },
  };

  return book as unknown as BookDoc;
}
