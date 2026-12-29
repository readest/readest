import type { BookMetadata } from '@/libs/document';
import { EPUB_STYLES } from '@/services/send/conversion/buildEpub';
import type { FileEntry } from '@zip.js/zip.js';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';
import type { ClosableFile } from '@/utils/file';
import { getMetadataHash } from '@/utils/book';
import { getSourceMetadata } from '@/utils/metadataEdits';
import { configureZip } from '@/utils/zip';
import { stableIdentifier } from '@/services/send/conversion/convertToEpub';
import type { NovelChapterLink } from './chapterList';

// Keep the ordered source identity without storing signed URLs in a shared EPUB.
export async function chapterFingerprint(
  url: string,
  chapters: NovelChapterLink[],
  opf: string,
  ncx: string,
) {
  const identity = JSON.stringify([
    url,
    opf,
    ncx,
    ...chapters.map(({ url, title }) => [url, title]),
  ]);
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity));
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

export interface NovelUpdate {
  hash: string;
  count: number;
  title: string;
  url: string;
}

export interface NovelPrefix {
  title: string;
  author: string;
  language: string;
  chapters: { title: string; entry: FileEntry }[];
  images: { path: string; mime: string; entry: FileEntry }[];
  cover: { path: string; mime: string; entry: FileEntry };
}

export function findNovel(books: Book[], url: string) {
  const id = stableIdentifier(url);
  const matches = books.filter(
    (book) =>
      !book.deletedAt &&
      book.format === 'EPUB' &&
      book.metadata &&
      getSourceMetadata(book.metadata).identifier === id,
  );
  const match = matches[0];
  if (
    matches.length !== 1 ||
    !match?.metaHash ||
    match.filePath ||
    books.some(
      (other) =>
        other !== match &&
        !other.deletedAt &&
        other.format === 'EPUB' &&
        other.metaHash === match.metaHash,
    )
  )
    return;
  return match;
}

/** Only accept a complete prefix of a full novel from this same chapter list. */
export async function withNovelPrefix<T>(
  service: Pick<AppService, 'loadBookContent'>,
  book: Book,
  url: string,
  chapters: NovelChapterLink[],
  use: (prefix: NovelPrefix) => Promise<T>,
): Promise<T | undefined> {
  await configureZip();
  const { BlobReader, ZipReader, TextWriter } = await import('@zip.js/zip.js');
  const { file } = await service.loadBookContent({ ...book, url: undefined });
  const reader = new ZipReader(new BlobReader(file));
  try {
    const entries = (await reader.getEntries()).filter((e) => !e.directory);
    const files = new Map(entries.map((e) => [e.filename, e]));
    const opf = files.get('content.opf');
    if (
      !opf ||
      opf.uncompressedSize > 4 * 1024 * 1024 ||
      files.size !== entries.length ||
      entries.some((e) => e.encrypted) ||
      files.has('META-INF/signatures.xml') ||
      files.has('META-INF/encryption.xml')
    )
      return;
    // Do not rebuild arbitrary or edited EPUBs. Only the chapter files,
    // images and the standard package created by this importer are understood.
    const container = files.get('META-INF/container.xml');
    const ncx = files.get('toc.ncx');
    const css = files.get('style.css');
    if (
      !container ||
      container.uncompressedSize > 16384 ||
      !css ||
      css.uncompressedSize > 16384 ||
      !files.has('mimetype') ||
      !ncx ||
      ncx.uncompressedSize > 4 * 1024 * 1024 ||
      (await css.getData(new TextWriter())) !== EPUB_STYLES
    )
      return;
    const roots = new DOMParser()
      .parseFromString(await container.getData(new TextWriter()), 'application/xml')
      .querySelectorAll('rootfile');
    if (roots.length !== 1 || roots[0]?.getAttribute('full-path') !== 'content.opf') return;
    const xml = await opf.getData(new TextWriter());
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const content = (tag: string) =>
      doc.getElementsByTagNameNS('http://purl.org/dc/elements/1.1/', tag)[0]?.textContent ?? '';
    const fingerprint = doc.querySelector('meta[name="readest-chapters"]')?.getAttribute('content');
    const spine = doc.querySelectorAll('spine > itemref');
    const count = spine.length;
    if (
      !fingerprint ||
      !count ||
      count > chapters.length ||
      content('identifier') !== stableIdentifier(url) ||
      new Set(chapters.map((c) => c.url)).size !== chapters.length ||
      fingerprint !==
        (await chapterFingerprint(
          url,
          chapters.slice(0, count),
          xml.replace('<meta name="readest-chapters" content="' + fingerprint + '"/>', ''),
          await ncx.getData(new TextWriter()),
        ))
    )
      return;

    const previous: NovelPrefix['chapters'] = [];
    for (const [i, item] of spine.entries()) {
      const id = 'chap' + (i + 1);
      const path = 'OEBPS/chapter' + (i + 1) + '.xhtml';
      const entry = files.get(path);
      if (
        !entry ||
        item.getAttribute('idref') !== id ||
        doc.getElementById(id)?.getAttribute('href') !== path
      )
        return;
      previous.push({ title: chapters[i]!.title, entry });
    }
    const images: NovelPrefix['images'] = [];
    let cover: NovelPrefix['cover'] | undefined;
    for (const item of doc.querySelectorAll('manifest > item')) {
      const mime = item.getAttribute('media-type') ?? '';
      if (!mime.startsWith('image/')) continue;
      const href = item.getAttribute('href') ?? '';
      const entry = files.get(href);
      if (!entry || !/^OEBPS\/(?:cover|images\/[a-f0-9]+)\.[a-z0-9+-]+$/i.test(href)) return;
      const image = { entry, mime, path: href.slice(6) };
      if (item.id === 'cover-image') cover = image;
      else images.push(image);
    }
    const { getEpubMetadata } = await import('foliate-js/epub.js');
    if (
      files.size !== 6 + count + images.length ||
      doc.querySelectorAll('manifest > item').length !== count + images.length + 3 ||
      !cover ||
      !content('title') ||
      getMetadataHash(getEpubMetadata(doc).metadata as unknown as BookMetadata) !== book.metaHash
    )
      return;
    return await use({
      title: content('title'),
      author: content('creator'),
      language: content('language'),
      chapters: previous,
      images,
      cover,
    });
  } finally {
    await Promise.all([reader.close(), (file as ClosableFile).close?.()]);
  }
}
