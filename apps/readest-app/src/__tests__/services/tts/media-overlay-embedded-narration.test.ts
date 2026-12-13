import { describe, expect, it } from 'vitest';

import { DocumentLoader } from '@/libs/document';
import { hasEmbeddedNarration } from '@/services/tts/mediaOverlay';

const CONTAINER = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

const opf = (audioItem: string) => `<?xml version="1.0" encoding="UTF-8"?>
<package version="3.0" unique-identifier="bookid" xmlns="http://www.idpf.org/2007/opf">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">narrated</dc:identifier>
    <dc:title>Narrated</dc:title>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="ch1" href="Text/ch1.xhtml" media-type="application/xhtml+xml" media-overlay="smil1"/>
    <item id="smil1" href="Smil/ch1.smil" media-type="application/smil+xml"/>
    ${audioItem}
  </manifest>
  <spine><itemref idref="ch1"/></spine>
</package>`;

const AUDIO_ITEM = '<item id="audio1" href="Audio/part%201.mp3" media-type="audio/mpeg"/>';

const SMIL = `<smil xmlns="http://www.w3.org/ns/SMIL" version="3.0"><body><par>
  <text src="../Text/ch1.xhtml#s1"/>
  <audio src="../Audio/part%201.mp3" clipBegin="0s" clipEnd="3s"/>
</par></body></smil>`;

const openEpub = async ({ audio, audioItem }: { audio: boolean; audioItem: string }) => {
  const { ZipWriter, BlobWriter, TextReader, Uint8ArrayReader } = await import('@zip.js/zip.js');
  const writer = new ZipWriter(new BlobWriter('application/epub+zip'));
  await writer.add('mimetype', new TextReader('application/epub+zip'), { level: 0 });
  await writer.add('META-INF/container.xml', new TextReader(CONTAINER));
  await writer.add('OPS/content.opf', new TextReader(opf(audioItem)));
  await writer.add(
    'OPS/Text/ch1.xhtml',
    new TextReader(
      '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>1</title></head><body><p id="s1">One</p></body></html>',
    ),
  );
  await writer.add('OPS/Smil/ch1.smil', new TextReader(SMIL));
  if (audio) {
    await writer.add('OPS/Audio/part 1.mp3', new Uint8ArrayReader(new Uint8Array(64)), {
      level: 0,
    });
  }
  const bytes = await (await writer.close()).arrayBuffer();
  const file = new File([bytes], 'narrated.epub', { type: 'application/epub+zip' });
  return (await new DocumentLoader(file).open()).book;
};

describe('hasEmbeddedNarration', () => {
  it('finds the recording of a read-aloud EPUB', async () => {
    const book = await openEpub({ audio: true, audioItem: AUDIO_ITEM });
    expect(await hasEmbeddedNarration(book)).toBe(true);
  });

  it('finds none once the audio files are gone, whether or not the manifest still lists them', async () => {
    const listed = await openEpub({ audio: false, audioItem: AUDIO_ITEM });
    expect(listed.sections[0]!.mediaOverlay?.href).toBe('OPS/Smil/ch1.smil');
    expect(await hasEmbeddedNarration(listed)).toBe(false);

    const unlisted = await openEpub({ audio: false, audioItem: '' });
    expect(await hasEmbeddedNarration(unlisted)).toBe(false);
  });

  it('finds none when a streamed book cannot read its SMIL', async () => {
    const book = await openEpub({ audio: true, audioItem: AUDIO_ITEM });
    book.loadText = async () => {
      throw new Error('offline');
    };
    expect(await hasEmbeddedNarration(book)).toBe(false);
  });

  it('returns false when getSize is undefined and loadBlob cannot provide audio', async () => {
    const book = await openEpub({ audio: false, audioItem: AUDIO_ITEM });
    book.getSize = undefined;
    book.loadBlob = async () => null as unknown as Blob;
    expect(await hasEmbeddedNarration(book)).toBe(false);

    book.loadBlob = async () => new Blob([]);
    expect(await hasEmbeddedNarration(book)).toBe(false);

    book.loadBlob = async () => {
      throw new Error('missing');
    };
    expect(await hasEmbeddedNarration(book)).toBe(false);
  });

  it('returns true when getSize is undefined but loadBlob returns non-empty audio', async () => {
    const book = await openEpub({ audio: true, audioItem: AUDIO_ITEM });
    book.getSize = undefined;
    expect(await hasEmbeddedNarration(book)).toBe(true);
  });

  it('returns false when getSize returns undefined for a missing audio entry', async () => {
    const book = await openEpub({ audio: false, audioItem: AUDIO_ITEM });
    book.getSize = (() => undefined) as unknown as (href: string) => number;
    expect(await hasEmbeddedNarration(book)).toBe(false);
  });

  it('returns false when getSize throws synchronously', async () => {
    const book = await openEpub({ audio: false, audioItem: AUDIO_ITEM });
    book.getSize = () => {
      throw new Error('corrupt zip entry');
    };
    expect(await hasEmbeddedNarration(book)).toBe(false);
  });
});
