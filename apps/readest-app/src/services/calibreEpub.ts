import {
  BlobReader,
  BlobWriter,
  TextReader,
  TextWriter,
  ZipReader,
  ZipWriter,
} from '@zip.js/zip.js';

const DC = 'http://purl.org/dc/elements/1.1/';
const OPF = 'http://www.idpf.org/2007/opf';
const OCF = 'urn:oasis:names:tc:opendocument:xmlns:container';

export class CalibreCorruptMetadata extends Error {}

function parseXml(xml: string, namespace: string, name: string) {
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  if (
    document.documentElement.namespaceURI !== namespace ||
    document.documentElement.localName !== name
  ) {
    throw new CalibreCorruptMetadata('Invalid EPUB metadata XML');
  }
  return document;
}

/** Prepare an EPUB copy. The caller owns staging and replacing the original. */
export async function prepareCalibreEpub(
  book: Blob,
  fields: Partial<
    Record<
      | 'title'
      | 'creator'
      | 'language'
      | 'publisher'
      | 'description'
      | 'date'
      | 'subject'
      | 'series'
      | 'seriesIndex',
      string[]
    >
  >,
): Promise<Blob | null> {
  const input = new ZipReader(new BlobReader(book));
  try {
    const entries = await input.getEntries();
    const byName = new Map(entries.map((entry) => [entry.filename, entry]));
    if (byName.size !== entries.length || byName.has('META-INF/signatures.xml')) {
      throw new Error('Signed or ambiguous EPUB archives cannot be edited');
    }
    const text = async (name: string) => {
      const entry = byName.get(name);
      if (!entry || entry.directory || entry.uncompressedSize > 4 * 1024 * 1024) {
        throw new CalibreCorruptMetadata('Missing or oversized EPUB metadata');
      }
      return entry.getData(new TextWriter(), { checkSignature: true });
    };
    const mimetype = await text('mimetype');
    if (mimetype !== 'application/epub+zip')
      throw new CalibreCorruptMetadata('Invalid EPUB mimetype');
    const container = parseXml(await text('META-INF/container.xml'), OCF, 'container');
    const rootfiles = container.getElementsByTagNameNS(OCF, 'rootfile');
    const path = rootfiles.length === 1 ? rootfiles[0]?.getAttribute('full-path') : null;
    if (!path) throw new Error('The EPUB must have one package document');
    const opf = parseXml(await text(path), OPF, 'package');
    const metadata = Array.from(opf.documentElement.children).find(
      (node) => node.namespaceURI === OPF && node.localName === 'metadata',
    );
    if (!metadata) throw new CalibreCorruptMetadata('Missing EPUB metadata element');

    let changed = false;
    for (const [field, requested] of Object.entries(fields)) {
      if (field === 'series' || field === 'seriesIndex') {
        const name = field === 'series' ? 'calibre:series' : 'calibre:series_index';
        const entries = Array.from(metadata.children).filter(
          (node) =>
            node.namespaceURI === OPF &&
            node.localName === 'meta' &&
            node.getAttribute('name') === name,
        );
        if (
          entries.length === requested.length &&
          entries[0]?.getAttribute('content') === requested[0]
        )
          continue;
        entries.forEach((entry) => entry.remove());
        if (requested[0]) {
          const meta = opf.createElementNS(OPF, 'meta');
          meta.setAttribute('name', name);
          meta.setAttribute('content', requested[0]);
          metadata.appendChild(meta);
        }
        changed = true;
        continue;
      }
      const nodes = Array.from(metadata.children).filter(
        (node) => node.namespaceURI === DC && node.localName === field,
      );
      // The form edits the primary language. Preserve other EPUB languages,
      // and use the standard undefined language when there would be none.
      let values = requested;
      if (field === 'language') {
        values = [
          ...new Set([...requested, ...nodes.slice(1).map((node) => node.textContent ?? '')]),
        ];
        if (!values.length) values = ['und'];
      }
      if (JSON.stringify(nodes.map((node) => node.textContent ?? '')) === JSON.stringify(values))
        continue;
      if (nodes.slice(values.length).some((node) => node.hasAttribute('id'))) {
        throw new Error('An EPUB metadata entry is still referenced by its ID');
      }
      changed = true;
      for (const [index, value] of values.entries()) {
        const node = nodes[index] ?? metadata.appendChild(opf.createElementNS(DC, `dc:${field}`));
        node.textContent = value;
      }
      nodes.slice(values.length).forEach((node) => node.remove());
    }
    if (!changed) return null;

    const output = new ZipWriter(new BlobWriter('application/epub+zip'));
    try {
      await output.add('mimetype', new TextReader(mimetype), {
        level: 0,
        dataDescriptor: false,
        extendedTimestamp: false,
        zip64: false,
      });
      for (const entry of entries) {
        if (entry.filename === 'mimetype') continue;
        if (entry.filename === path) {
          await output.add(path, new TextReader(new XMLSerializer().serializeToString(opf)));
        } else if (entry.directory) {
          await output.add(entry.filename, undefined, { directory: true });
        } else {
          if (entry.encrypted) throw new Error('Encrypted EPUB archives cannot be edited');
          const raw = await entry.getData(new BlobWriter(), {
            passThrough: true,
            checkOverlappingEntry: true,
          });
          await output.add(entry.filename, new BlobReader(raw), {
            passThrough: true,
            compressionMethod: entry.compressionMethod,
            uncompressedSize: entry.uncompressedSize,
            signature: entry.signature,
          });
        }
      }
    } catch (error) {
      await output.close().catch(() => undefined);
      throw error;
    }
    return await output.close();
  } finally {
    await input.close();
  }
}
