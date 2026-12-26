import type { BookDoc, SectionItem } from '@/libs/document';
import { CFI } from '@/libs/document';
import { sanitizeHtml } from '@/utils/sanitize';
import type { FeedManifest, FeedArticleEntry } from './feedManifest';

const XHTML_NS = 'http://www.w3.org/1999/xhtml';

const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const FEED_STYLE = `
img { max-width: 100%; height: auto; }
pre { white-space: pre-wrap; overflow-wrap: break-word; }
pre, code { font-family: monospace; }
table { border-collapse: collapse; }
th, td { border: 1px solid currentColor; padding: 0.2em 0.5em; }
blockquote { margin-inline: 1em; }
`;

const wrapXhtml = (inner: string): string =>
  '<?xml version="1.0" encoding="utf-8"?>\n' +
  `<html xmlns="${XHTML_NS}"><head><meta charset="utf-8"/><style>${FEED_STYLE}</style></head><body>${inner}</body></html>`;

const isExternalUri = (uri: string): boolean => /^(?:https?|mailto|tel):/i.test(uri);

type FeedSection = SectionItem & { load: () => string };

export async function makeFeedBook(
  manifest: FeedManifest,
  loadArticleHtml: (entry: FeedArticleEntry) => Promise<string>,
): Promise<BookDoc> {
  // Sort entries by publishedAt ascending; entries without a date go last,
  // preserving their relative manifest order. Do NOT mutate manifest.entries.
  const sortedEntries = [...manifest.entries].sort((a, b) => {
    const aDate = a.publishedAt ? new Date(a.publishedAt).getTime() : Infinity;
    const bDate = b.publishedAt ? new Date(b.publishedAt).getTime() : Infinity;
    return aDate - bDate;
  });

  const htmls = await Promise.all(sortedEntries.map((e) => loadArticleHtml(e)));

  const serializer = new XMLSerializer();

  const xhtml = sortedEntries.map((entry, i) => {
    const rawHtml = htmls[i]!;
    const safeHtml = sanitizeHtml(rawHtml);
    const docBody = new DOMParser().parseFromString(safeHtml, 'text/html').body;
    const inner = Array.from(docBody.childNodes)
      .map((n) => serializer.serializeToString(n))
      .join('');
    const h1 = `<h1>${escapeHtml(entry.title)}</h1>`;
    return wrapXhtml(h1 + inner);
  });

  const urls: (string | undefined)[] = new Array(xhtml.length).fill(undefined);

  const sections: FeedSection[] = sortedEntries.map((entry, index) => {
    const str = xhtml[index]!;
    return {
      id: String(entry.slot),
      cfi: CFI.fake.fromIndex(entry.slot),
      size: new TextEncoder().encode(str).length,
      linear: 'yes',
      load: () => {
        if (urls[index] === undefined) {
          urls[index] = URL.createObjectURL(new Blob([str], { type: 'application/xhtml+xml' }));
        }
        return urls[index]!;
      },
      loadText: async () => str,
      createDocument: async () => {
        const doc = new DOMParser().parseFromString(str, 'application/xhtml+xml');
        if (doc.querySelector('parsererror')) {
          return new DOMParser().parseFromString(str, 'text/html');
        }
        return doc;
      },
    };
  });

  const toc = sortedEntries.map((e) => ({ label: e.title, href: String(e.slot) }));

  // Takes the article's part off `parts`.
  const indexOfCFI = (parts: ReturnType<typeof CFI.parse>) => {
    const slot = CFI.fake.toIndex((parts.parent ?? parts).shift());
    return sections.findIndex((s) => s.id === String(slot));
  };

  const book = {
    metadata: {
      title: manifest.title,
      author: '',
      language: 'en',
      identifier: manifest.feedUrl,
    },
    rendition: { layout: 'reflowable' as const },
    dir: 'ltr',
    toc,
    sections,
    splitTOCHref: (href: string): string[] => (href ? href.split('#') : []),
    getTOCFragment: (doc: Document, id: string): Element | null => doc.getElementById(id),
    resolveHref: (href: string) => {
      const [a, b] = href.split('#');
      if (a) {
        const slot = Number(a);
        const index = sections.findIndex((s) => s.id === String(slot));
        if (index < 0) return null;
        return { index, anchor: (doc: Document) => (b ? doc.getElementById(b) : null) };
      }
      return null;
    },
    // An article's slot comes from a hash of its id, so it says nothing about
    // the order. Articles that aren't in this feed (any more) come before the
    // rest, in no order.
    compareCFI: (a: string, b: string) => {
      const [indexA, indexB] = [indexOfCFI(CFI.parse(a)), indexOfCFI(CFI.parse(b))];
      if (indexA < 0 && indexB < 0) return 0;
      return indexA - indexB || CFI.compare(a, b);
    },
    resolveCFI: (cfi: string) => {
      const parts = CFI.parse(cfi);
      const index = indexOfCFI(parts);
      return {
        index: index >= 0 ? index : 0,
        anchor: (doc: Document) => CFI.toRange(doc, parts),
      };
    },
    isExternal: (uri: string): boolean => isExternalUri(uri),
    getCover: async (): Promise<Blob | null> => null,
    destroy: () => {
      for (const url of urls) if (url) URL.revokeObjectURL(url);
    },
  };

  return book as unknown as BookDoc;
}
