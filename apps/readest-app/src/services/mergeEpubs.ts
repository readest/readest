import {
  BlobReader,
  BlobWriter,
  TextReader,
  TextWriter,
  ZipReader,
  ZipWriter,
} from '@zip.js/zip.js';
import { EPUB } from 'foliate-js/epub.js';
import type { TranslationFunc } from '@/hooks/useTranslation';
import { ImportError } from '@/services/errors';
import type { Book, BookNote } from '@/types/book';
import type { SystemSettings } from '@/types/settings';
import type { AppService } from '@/types/system';
import type { ClosableFile } from '@/utils/file';
import { md5 } from '@/utils/md5';
import { stubTranslation as _, uniqueId } from '@/utils/misc';
import { configureZip } from '@/utils/zip';

const mime = 'application/epub+zip';
const container = (
  id: string,
) => `<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="${id}.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`;

type Link = { label: string; href: string | null; subitems?: Link[]; type?: string[] };

const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

const epubNS = 'http://www.idpf.org/2007/ops';

function navList(doc: Document, type: string) {
  const existing = doc.getElementById(type);
  if (existing) return existing;
  const nav = doc.createElementNS(doc.documentElement.namespaceURI, 'nav');
  nav.setAttributeNS(epubNS, 'epub:type', type);
  const list = nav.appendChild(doc.createElementNS(nav.namespaceURI, 'ol'));
  list.id = type;
  doc.querySelector('body')!.append(nav);
  return list;
}

function addNcx(list: Element, links: Link[], linkTo: (href: string | null) => string) {
  const element = (name: string) => list.ownerDocument.createElementNS(list.namespaceURI, name);
  for (const { label, href, subitems } of links) {
    const point = element('navPoint');
    point.id = (list.id || 'point') + '-' + list.children.length;
    const caption = element('navLabel');
    const text = element('text');
    text.textContent = label;
    caption.append(text);
    const target = element('content');
    target.setAttribute('src', linkTo(href));
    point.append(caption, target);
    if (subitems?.length) addNcx(point, subitems, linkTo);
    list.append(point);
  }
}

function addLinks(list: Element, links: Link[], linkTo: (href: string | null) => string) {
  for (const { label, href, subitems, type } of links) {
    const li = list.ownerDocument.createElementNS(list.namespaceURI, 'li');
    const link = list.ownerDocument.createElementNS(list.namespaceURI, href ? 'a' : 'span');
    if (href) link.setAttribute('href', linkTo(href));
    if (type?.length) link.setAttributeNS(epubNS, 'epub:type', type.join(' '));
    link.textContent = label;
    li.append(link);
    if (subitems?.length) {
      const nested = list.ownerDocument.createElementNS(list.namespaceURI, 'ol');
      addLinks(nested, subitems, linkTo);
      li.append(nested);
    }
    list.append(li);
  }
}

/**
 * A book's bookmarks, highlights, drawings and form answers, moved to where its
 * sections are in the merged book: after `offset` others. What was derived from
 * the old place (pages, other readers' positions) is left for the reader to work
 * out again. The notebook isn't at a place in the book, and stays with it.
 */
function moveNotes(notes: BookNote[], offset: number): BookNote[] {
  const move = (cfi: string) =>
    cfi.replace(
      /^epubcfi\(\/\d+\/(\d+)(\[[^\]]*\])?/,
      (_match, step) => `epubcfi(/6/${Number(step) + offset * 2}`,
    );
  return notes
    .filter((note) => note.cfi && !note.deletedAt && note.type !== 'notebook')
    .map((note) => {
      const cfi = move(note.cfi);
      return {
        ...note,
        // Two of the books can hold the same note: copies of one book sync theirs.
        // A form answer's id is made from its place (see withFormValue).
        id: note.type === 'form' ? `form-${md5(cfi)}` : uniqueId(),
        cfi,
        ...(note.ink && {
          ink: note.ink.map((stroke) =>
            stroke.anchor ? { ...stroke, anchor: move(stroke.anchor) } : stroke,
          ),
        }),
        bookHash: undefined,
        metaHash: undefined,
        page: undefined,
        xpointer0: undefined,
        xpointer1: undefined,
        crosspoint: undefined,
      };
    });
}

/** Two books are both named. More would make a title too long; the contents list them all. */
const mergedTitle = (books: Book[], _: TranslationFunc) => {
  const { title } = books[0]!;
  return books.length > 2
    ? _('{{title}} + {{count}} more', { title, count: books.length - 1 })
    : books.map((book) => book.title).join(' + ');
};

/** One EPUB of several, in their order, and the notes of each at their new places. */
export async function mergeEpubs(
  appService: AppService,
  books: Book[],
  settings: SystemSettings,
  translate: TranslationFunc,
): Promise<{ file: File; booknotes: BookNote[] }> {
  if (books.length < 2 || books.some((book) => book.format !== 'EPUB'))
    throw new Error('Select at least two EPUBs');
  await configureZip();
  const output = new ZipWriter(new BlobWriter(mime));
  // The importer samples the start of the ZIP and also compares metadata.
  // Give even a repeat merge a distinct container path and identifier.
  const id = `collection-${crypto.randomUUID()}`;
  await output.add('mimetype', new TextReader(mime), {
    level: 0,
    extendedTimestamp: false,
    dataDescriptor: false,
  });
  await output.add('META-INF/container.xml', new TextReader(container(id)));

  const parser = new DOMParser();
  const opf = parser.parseFromString(
    `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
       <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
         <dc:identifier id="uid">urn:readest:${id}</dc:identifier>
         <dc:title/><meta property="dcterms:modified">${new Date().toISOString().slice(0, 19)}Z</meta>
       </metadata>
       <manifest><item id="nav" properties="nav" href="nav.xhtml" media-type="application/xhtml+xml"/></manifest>
       <spine/>
     </package>`,
    'application/xml',
  );
  let nav = parser.parseFromString(
    `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
       <head><title/></head><body/>
     </html>`,
    'application/xhtml+xml',
  );
  const booknotes: BookNote[] = [];
  const fields = new Set<string>();
  const spine = opf.querySelector('spine')!;
  let rtl = false;
  let hasCover = false;
  for (const [i, sourceBook] of books.entries()) {
    // Open one local copy at a time, without falling back to a download.
    const { file } = await appService.loadBookContent({ ...sourceBook, url: undefined });
    const reader = new ZipReader(new BlobReader(file));
    let epub: InstanceType<typeof EPUB> | undefined;
    try {
      const entries = (await reader.getEntries()).filter((e) => !e.directory);
      const byPath = new Map(entries.map((e) => [e.filename, e]));
      if (
        byPath.has('META-INF/encryption.xml') ||
        byPath.has('META-INF/signatures.xml') ||
        entries.some((e) => e.encrypted)
      ) {
        throw new ImportError(_('Protected EPUBs cannot be merged'));
      }
      epub = new EPUB({
        entries,
        sha1: undefined,
        loadText: (path: string) => byPath.get(path)?.getData(new TextWriter()) ?? null,
        loadBlob: (path: string) => byPath.get(path)?.getData(new BlobWriter()) ?? null,
        getSize: (path: string) => byPath.get(path)?.uncompressedSize ?? 0,
      });
      const book = await epub.init();
      const { resources, sections } = book;
      if (!resources || !sections?.[0] || sections.length !== resources.spine?.length)
        throw new ImportError(_('The book file is corrupted'));
      const source: Document = resources.opf;
      const legacy = source.documentElement.getAttribute('version') === '2.0';
      if (!i && legacy) {
        opf.documentElement.setAttribute('version', '2.0');
        opf.querySelector('metadata > meta')!.remove();
        const item = opf.querySelector('manifest > item')!;
        item.removeAttribute('properties');
        item.setAttribute('media-type', 'application/x-dtbncx+xml');
        item.setAttribute('href', 'toc.ncx');
        spine.setAttribute('toc', 'nav');
        nav = parser.parseFromString(
          `<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
             <head><meta name="dtb:uid" content="urn:readest:${id}"/></head>
             <docTitle><text/></docTitle><navMap/>
           </ncx>`,
          'application/xml',
        );
      }
      if (legacy !== spine.hasAttribute('toc'))
        throw new ImportError(_('Choose EPUBs of the same version'));
      const direction: string = book.dir ?? '';
      if (
        book.rendition?.layout === 'pre-paginated' ||
        source.querySelector('[media-overlay]') ||
        (i && (direction === 'rtl') !== rtl)
      ) {
        throw new ImportError(_('This book format is not supported'));
      }
      rtl = direction === 'rtl';
      // An undeclared direction is left to the pages, as in the source.
      if (!legacy && !i && direction) spine.setAttribute('page-progression-direction', direction);
      else if (spine.getAttribute('page-progression-direction') !== direction)
        spine.removeAttribute('page-progression-direction');
      const config = await appService.loadBookConfig(sourceBook, settings);
      booknotes.push(...moveNotes(config.booknotes ?? [], spine.childElementCount));
      for (const field of source.querySelectorAll('metadata > creator, metadata > language')) {
        const key = field.localName + ':' + field.textContent;
        if (fields.has(key)) continue;
        fields.add(key);
        const tag = opf.createElementNS(
          'http://purl.org/dc/elements/1.1/',
          'dc:' + field.localName,
        );
        tag.textContent = field.textContent;
        opf.querySelector('metadata')!.append(tag);
      }
      // Keep each book's directory tree intact so chapter, image and CSS links still resolve.
      const prefix = `b${i + 1}`;
      const copied = new Set<string>();
      for (const item of source.querySelectorAll('manifest > item')) {
        if (item.getAttribute('media-type') === 'application/x-dtbncx+xml') continue;
        const { href } = resources.getItemByID(item.id);
        const entry = book.entries.get(href);
        const path: string = entry?.filename ?? href;
        if (/(^|\/)\.\.(\/|$)|^\/|\\/.test(path))
          throw new ImportError(_('The book file is corrupted'));
        // A package can list a file twice, or one it doesn't have: such books read fine.
        if (entry && !copied.has(path)) {
          copied.add(path);
          const { compressionMethod, signature, uncompressedSize } = entry;
          const data = await entry.getData(new BlobWriter(), { passThrough: true });
          await output.add(prefix + '/' + path, new BlobReader(data), {
            passThrough: true,
            compressionMethod,
            signature,
            uncompressedSize,
          });
        }
        const isCover =
          !hasCover &&
          resources.cover?.id === item.id &&
          /^image\//.test(resources.cover.mediaType);
        if (isCover) hasCover = true;
        item.id = prefix + '-' + item.id;
        if (!book.isExternal(href)) item.setAttribute('href', prefix + '/' + encodePath(path));
        if (item.hasAttribute('fallback'))
          item.setAttribute('fallback', prefix + '-' + item.getAttribute('fallback'));
        const properties =
          item
            .getAttribute('properties')
            ?.split(/\s+/)
            .filter((p) => p && p !== 'nav' && p !== 'cover-image') ?? [];
        if (isCover && legacy) {
          const cover = opf.createElementNS(opf.documentElement.namespaceURI, 'meta');
          cover.setAttribute('name', 'cover');
          cover.setAttribute('content', item.id);
          opf.querySelector('metadata')!.append(cover);
        } else if (isCover) properties.push('cover-image');
        if (properties.length) item.setAttribute('properties', properties.join(' '));
        else item.removeAttribute('properties');
        opf.querySelector('manifest')!.append(item);
      }
      for (const ref of source.querySelectorAll('spine > itemref')) {
        ref.removeAttribute('id');
        ref.setAttribute('idref', prefix + '-' + ref.getAttribute('idref'));
        spine.append(ref);
      }
      // Foliate resolves paths to ZIP names but keeps a filename's # escaped.
      const linkTo = (href: string | null) => {
        if (!href) return '';
        const hash = href.indexOf('#');
        const path = hash < 0 ? href : href.slice(0, hash);
        const fragment = hash < 0 ? '' : encodeURI(href.slice(hash));
        return prefix + '/' + encodePath(book.entries.get(path)?.filename ?? path) + fragment;
      };
      const links = [{ label: sourceBook.title, href: sections[0].id, subitems: book.toc }];
      if (legacy) addNcx(nav.querySelector('navMap')!, links, linkTo);
      else addLinks(navList(nav, 'toc'), links, linkTo);
      // The collection starts at the first book's cover and start of text.
      if (!i && book.landmarks?.length) {
        const guide = source.querySelector('guide');
        if (guide && book.landmarks === resources.guide) {
          for (const [n, ref] of guide.querySelectorAll('reference').entries()) {
            ref.setAttribute('href', linkTo(book.landmarks[n].href));
          }
          opf.documentElement.append(guide);
        } else if (!legacy) addLinks(navList(nav, 'landmarks'), book.landmarks, linkTo);
      }
      if (legacy && book.pageList?.length) {
        const original = parser.parseFromString(
          await book.loadText(resources.ncxPath),
          'application/xml',
        );
        const pages =
          nav.querySelector('pageList') ??
          nav.documentElement.appendChild(
            nav.createElementNS(nav.documentElement.namespaceURI, 'pageList'),
          );
        for (const [n, page] of original.querySelectorAll('pageList > pageTarget').entries()) {
          page.removeAttribute('id');
          page.removeAttribute('playOrder');
          page.setAttribute('value', String(pages.childElementCount + 1));
          page.querySelector('content')!.setAttribute('src', linkTo(book.pageList[n]!.href));
          pages.append(page);
        }
      } else if (book.pageList?.length) {
        addLinks(navList(nav, 'page-list'), book.pageList, linkTo);
      }
    } finally {
      epub?.destroy();
      await Promise.all([reader.close(), (file as ClosableFile).close?.()]);
    }
  }
  const title = mergedTitle(books, translate);
  opf.querySelector('title')!.textContent = title;
  nav.querySelector('title, docTitle > text')!.textContent = title;
  const serializer = new XMLSerializer();
  await output.add(`${id}.opf`, new TextReader(serializer.serializeToString(opf)));
  await output.add(
    spine.hasAttribute('toc') ? 'toc.ncx' : 'nav.xhtml',
    new TextReader(serializer.serializeToString(nav)),
  );
  return { file: new File([await output.close()], `${id}.epub`, { type: mime }), booknotes };
}
