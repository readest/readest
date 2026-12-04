import { buildEpub, renderEpubChapter } from '@/services/send/conversion/buildEpub';
import type { BookDoc } from '@/libs/document';
import type { EpubChapter, EpubImage } from '@/services/send/conversion/types';
import type { Book, BookConfig } from '@/types/book';

export type PdfPageBlock =
  | { kind: 'text' | 'heading' | 'footnote'; text: string }
  | { kind: 'picture'; src: string; caption: string };

const IDENTIFIER_PREFIX = 'urn:readest:pdf-epub:v1:';

export function pdfSourceHash(identifier: string | undefined) {
  const hash = identifier?.startsWith(IDENTIFIER_PREFIX)
    ? identifier.slice(IDENTIFIER_PREFIX.length)
    : undefined;
  return hash && /^[0-9a-f]{32}$/.test(hash) ? hash : undefined;
}

export function findPdfEbook(book: Book, books: Book[]) {
  if (book.format === 'EPUB') {
    const hash = pdfSourceHash(book.metadata?.identifier);
    return books.find((b) => b.format === 'PDF' && b.hash === hash && !b.deletedAt);
  }
  return books.find(
    (b) =>
      b.format === 'EPUB' && !b.deletedAt && pdfSourceHash(b.metadata?.identifier) === book.hash,
  );
}

// Both spines use one section per source page. An EPUB CFI can also
// carry a text offset within that section, regardless of screen pagination.
export function pdfEbookPage(location: string | undefined, pageCount: number) {
  const step = Number(/^epubcfi\(\/6\/(\d+)(?=[\[!/,)])/u.exec(location ?? '')?.[1]);
  if (!Number.isSafeInteger(step) || step % 2 || step < 2 || step > pageCount * 2) {
    return undefined;
  }
  return step / 2;
}

export function mapPdfEbookPosition(
  source: string | undefined,
  target: string | undefined,
  pageCount: number,
) {
  const page = pdfEbookPage(source, pageCount);
  if (!page) return undefined;
  return pdfEbookPage(target, pageCount) === page ? target : `epubcfi(/6/${page * 2})`;
}

export function mapPdfEbookConfig(source: BookConfig, target: BookConfig, pageCount: number) {
  const location = mapPdfEbookPosition(source.location, target.location, pageCount);
  if (!location || location === target.location) return undefined;
  return {
    ...target,
    location,
    xpointer: '',
    progress: undefined,
    updatedAt: source.updatedAt,
  };
}

const imageExtension = (mime: string) => (mime === 'image/jpeg' ? 'jpg' : 'png');

export type PdfEbookGetPage = (index: number) => Promise<{
  chapter: EpubChapter;
  images: EpubImage[];
  recognized: boolean;
  error?: unknown;
}>;

export function createPdfEbookPages(
  readPage: (index: number) => Promise<PdfPageBlock[]>,
  renderPage: (index: number) => Promise<Blob | null>,
  signal: AbortSignal,
): PdfEbookGetPage {
  const pages = new Map<number, ReturnType<PdfEbookGetPage>>();
  let pending = Promise.resolve();
  const prepare = async (index: number) => {
    signal.throwIfAborted();
    const page = index + 1;
    let readError: unknown;
    const blocks = await readPage(index).catch((error: unknown) => {
      readError = error;
      return [];
    });
    signal.throwIfAborted();
    const doc = document.implementation.createHTMLDocument();
    const pageImages: EpubImage[] = [];
    for (const [blockIndex, block] of blocks.entries()) {
      if (block.kind === 'picture') {
        const match = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/u.exec(block.src);
        if (!match) throw new Error('Invalid PDF illustration');
        const mime = match[1]!;
        const path = `images/p${page}-${blockIndex + 1}.${imageExtension(mime)}`;
        const data = atob(match[2]!);
        const bytes = new Uint8Array(data.length);
        for (let i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i);
        pageImages.push({ path, mime, bytes: bytes.buffer });
        const figure = doc.createElement('figure');
        const img = doc.createElement('img');
        img.src = path;
        img.alt = block.caption;
        figure.append(img);
        if (block.caption) {
          const caption = doc.createElement('figcaption');
          caption.textContent = block.caption;
          figure.append(caption);
        }
        doc.body.append(figure);
      } else {
        const element = doc.createElement(block.kind === 'heading' ? 'h2' : 'p');
        element.textContent = block.text;
        doc.body.append(element);
      }
    }
    if (!blocks.length) {
      const image = await renderPage(index);
      if (!image) throw new Error('Could not retain the original PDF page');
      const path = `images/page-${page}.${imageExtension(image.type)}`;
      pageImages.push({ path, mime: image.type, bytes: await image.arrayBuffer() });
      const element = doc.createElement('img');
      element.src = path;
      element.alt = String(page);
      doc.body.append(element);
    }
    return {
      chapter: { title: String(page), html: doc.body.innerHTML },
      images: pageImages,
      recognized: blocks.length > 0,
      error: readError,
    };
  };
  return (index) => {
    const cached = pages.get(index);
    if (cached) return cached;
    const page = pending.then(() => prepare(index));
    pages.set(index, page);
    pending = page.then(
      () => {},
      () => {
        pages.delete(index);
      },
    );
    return page;
  };
}

export async function buildPdfEbook(
  metadata: { sourceHash: string; title: string; author: string; language: string },
  pageCount: number,
  startIndex: number,
  getPage: PdfEbookGetPage,
  cover: Blob | null | Promise<Blob | null>,
  signal: AbortSignal,
  onProgress?: (done: number) => void,
) {
  const pages = new Array<Awaited<ReturnType<PdfEbookGetPage>>>(pageCount);
  for (let n = 0; n < pageCount; n++) {
    signal.throwIfAborted();
    const index = (startIndex + n) % pageCount;
    pages[index] = await getPage(index);
    onProgress?.(n + 1);
  }
  signal.throwIfAborted();
  const firstError = pages.find((page) => page.error)?.error;
  if (firstError && !pages.some((page) => page.recognized)) throw firstError;

  const image = await cover;
  const coverImage = image
    ? {
        path: `cover.${imageExtension(image.type)}`,
        mime: image.type,
        bytes: await image.arrayBuffer(),
      }
    : undefined;
  return buildEpub(
    pages.map((page) => page.chapter),
    { ...metadata, identifier: IDENTIFIER_PREFIX + metadata.sourceHash },
    pages.flatMap((page) => page.images),
    coverImage,
  );
}

export function createPdfEbookPreview(
  title: string,
  language: string,
  pageCount: number,
  getPage: PdfEbookGetPage,
): BookDoc {
  let closed = false;
  const urls = new Set<string>();
  const objectUrl = (blob: Blob) => {
    const url = URL.createObjectURL(blob);
    urls.add(url);
    return url;
  };
  const sections = Array.from({ length: pageCount }, (_, index) => {
    let loaded: Promise<string> | undefined;
    const createDocument = async () => {
      const { chapter, images } = await getPage(index);
      if (closed) throw new DOMException('Reader closed', 'AbortError');
      const doc = new DOMParser().parseFromString(
        renderEpubChapter(chapter, language, true),
        'application/xhtml+xml',
      );
      const resources = new Map(images.map((image) => [image.path, image]));
      for (const img of doc.querySelectorAll('img')) {
        const image = resources.get(img.getAttribute('src') ?? '');
        if (image)
          img.setAttribute('src', objectUrl(new Blob([image.bytes], { type: image.mime })));
      }
      return doc;
    };
    return {
      id: String(index),
      cfi: `epubcfi(/6/${(index + 1) * 2})`,
      linear: 'yes',
      size: 1024,
      createDocument,
      load: () =>
        (loaded ??= createDocument().then((doc) =>
          objectUrl(
            new Blob([new XMLSerializer().serializeToString(doc)], {
              type: 'application/xhtml+xml',
            }),
          ),
        )),
    };
  });
  return {
    metadata: { title, author: '', language },
    rendition: { layout: 'reflowable' },
    dir: 'ltr',
    sections,
    splitTOCHref: () => [],
    getCover: async () => null,
    destroy: () => {
      closed = true;
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    },
  };
}
