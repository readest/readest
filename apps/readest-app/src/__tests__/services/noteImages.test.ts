// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { unzipSync } from 'fflate';
import {
  NOTE_IMAGE_MAX_COUNT,
  appendNoteImageRefs,
  buildMarkdownExportWithImages,
  deleteNoteImage,
  importNoteImage,
  noteImageRelativePath,
  resolveNoteImageSrc,
  stripNoteImageRefs,
  type NoteImageStore,
} from '@/services/noteImages';
import { partialMD5 } from '@/utils/md5';
import { computeTextureContentId } from '@/services/imageService';
import { BookNote } from '@/types/book';

// A 1x1 transparent PNG (magic bytes carry image/png + 1x1 dimensions).
const PNG_1X1_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const pngBytes = () => Uint8Array.from(atob(PNG_1X1_BASE64), (c) => c.charCodeAt(0));
const pngFile = (name = 'photo.png') => new File([pngBytes()], name, { type: 'image/png' });

interface MockStore extends NoteImageStore {
  files: Map<string, ArrayBuffer>;
  writes: number;
}

const makeStore = (): MockStore => {
  const files = new Map<string, ArrayBuffer>();
  const store = {
    files,
    writes: 0,
    createDir: vi.fn().mockResolvedValue(undefined),
    writeFile: vi
      .fn()
      .mockImplementation(async (path: string, _base: string, content: ArrayBuffer) => {
        store.writes++;
        files.set(path, content);
      }),
    deleteFile: vi.fn().mockImplementation(async (path: string) => {
      files.delete(path);
    }),
    deleteDir: vi.fn().mockResolvedValue(undefined),
    exists: vi.fn().mockImplementation(async (path: string) => files.has(path)),
    openFile: vi.fn().mockImplementation(async (path: string) => {
      const bytes = files.get(path);
      if (!bytes) throw new Error(`missing ${path}`);
      return new File([bytes], path.split('/').pop()!, { type: 'image/png' });
    }),
    resolveFilePath: vi.fn().mockImplementation(async (path: string) => `/root/Images/${path}`),
    getImageURL: vi.fn().mockImplementation(async (path: string) => `asset://${path}`),
  };
  return store as unknown as MockStore;
};

describe('importNoteImage', () => {
  it('stores the file under Images/note-images/<contentId>/<filename> and returns its metadata', async () => {
    const store = makeStore();

    const attachment = await importNoteImage(store, pngFile());

    expect(attachment.filename).toBe('photo.png');
    expect(attachment.mimeType).toBe('image/png');
    expect(attachment.width).toBe(1);
    expect(attachment.height).toBe(1);
    expect(attachment.byteSize).toBe(pngBytes().length);
    expect(attachment.alt).toBe('photo.png');
    expect(attachment.id).toBeTruthy();
    expect(attachment.contentId).toMatch(/^[0-9a-f]{32}$/);
    expect(noteImageRelativePath(attachment)).toBe(`note-images/${attachment.contentId}/photo.png`);
    expect(store.files.has(noteImageRelativePath(attachment))).toBe(true);
  });

  it('derives contentId from partial hash, size and filename, so the same file dedups', async () => {
    const store = makeStore();
    const file = pngFile();

    const first = await importNoteImage(store, file);
    const expectedContentId = computeTextureContentId(
      await partialMD5(file),
      file.size,
      'photo.png',
    );
    expect(first.contentId).toBe(expectedContentId);

    const writesAfterFirst = store.writes;
    const second = await importNoteImage(store, pngFile());

    expect(second.contentId).toBe(first.contentId);
    expect(second.id).not.toBe(first.id);
    // The file was already there: no second write.
    expect(store.writes).toBe(writesAfterFirst);
  });

  it('rejects non-image input', async () => {
    const store = makeStore();
    const text = new File(['hello'], 'note.txt', { type: 'text/plain' });

    await expect(importNoteImage(store, text)).rejects.toThrow(/not an image/i);
  });

  it('caps the number of images per note at 5', () => {
    expect(NOTE_IMAGE_MAX_COUNT).toBe(5);
  });
});

describe('deleteNoteImage', () => {
  const makeNote = (contentId: string, id = 'note-1'): BookNote => ({
    id,
    type: 'annotation',
    cfi: 'cfi',
    note: '',
    createdAt: 1000,
    updatedAt: 1000,
    attachments: [
      {
        id: 'img-1',
        contentId,
        filename: 'photo.png',
        mimeType: 'image/png',
        byteSize: 10,
        createdAt: 1000,
      },
    ],
  });

  it('removes the file once no live note references its contentId', async () => {
    const store = makeStore();
    const attachment = makeNote('abc').attachments![0]!;
    store.files.set(noteImageRelativePath(attachment), new ArrayBuffer(10));

    await deleteNoteImage(store, attachment, []);

    expect(store.files.has(noteImageRelativePath(attachment))).toBe(false);
  });

  it('keeps the file while another live note still references it', async () => {
    const store = makeStore();
    const attachment = makeNote('abc').attachments![0]!;
    store.files.set(noteImageRelativePath(attachment), new ArrayBuffer(10));

    await deleteNoteImage(store, attachment, [makeNote('abc', 'note-2')]);

    expect(store.files.has(noteImageRelativePath(attachment))).toBe(true);
  });

  it('does not count tombstoned notes as references', async () => {
    const store = makeStore();
    const attachment = makeNote('abc').attachments![0]!;
    store.files.set(noteImageRelativePath(attachment), new ArrayBuffer(10));
    const tombstoned = { ...makeNote('abc', 'note-2'), deletedAt: 2000 };

    await deleteNoteImage(store, attachment, [tombstoned]);

    expect(store.files.has(noteImageRelativePath(attachment))).toBe(false);
  });
});

describe('resolveNoteImageSrc', () => {
  const attachment = {
    id: 'img-1',
    contentId: 'abc',
    filename: 'photo.png',
    mimeType: 'image/png',
    byteSize: 10,
    createdAt: 1000,
  };

  it('resolves a stored file to a display URL', async () => {
    const store = makeStore();
    store.files.set(noteImageRelativePath(attachment), new ArrayBuffer(10));

    await expect(resolveNoteImageSrc(store, attachment)).resolves.toBe(
      'asset:///root/Images/note-images/abc/photo.png',
    );
  });

  it('falls back to the remote URL when the local file is missing', async () => {
    const store = makeStore();

    await expect(
      resolveNoteImageSrc(store, { ...attachment, remoteUrl: 'https://cdn.example.com/a.png' }),
    ).resolves.toBe('https://cdn.example.com/a.png');
  });

  it('returns null when the file is missing and there is no remote URL', async () => {
    const store = makeStore();

    await expect(resolveNoteImageSrc(store, attachment)).resolves.toBeNull();
  });
});

describe('stripNoteImageRefs / appendNoteImageRefs', () => {
  const attachment = (id: string) => ({
    id,
    contentId: `content-${id}`,
    filename: 'photo.png',
    mimeType: 'image/png',
    byteSize: 10,
    createdAt: 1000,
  });

  it('hides attachment reference lines from the visible text', () => {
    expect(stripNoteImageRefs('hello\n![](attachment:img-1)\nworld')).toBe('hello\nworld');
    expect(stripNoteImageRefs('![](attachment:img-1)')).toBe('');
    expect(stripNoteImageRefs('hello\n![](attachment:img-1)')).toBe('hello');
    expect(stripNoteImageRefs('plain note')).toBe('plain note');
  });

  it('re-appends surviving references once, at the end', () => {
    const attachments = [attachment('img-1'), attachment('img-2')];
    expect(appendNoteImageRefs('hello', attachments)).toBe(
      'hello\n![](attachment:img-1)\n![](attachment:img-2)',
    );
    // Already-referenced text must not duplicate the references.
    expect(appendNoteImageRefs('hello\n![](attachment:img-1)', attachments)).toBe(
      'hello\n![](attachment:img-1)\n![](attachment:img-2)',
    );
    expect(appendNoteImageRefs('', attachments)).toBe(
      '![](attachment:img-1)\n![](attachment:img-2)',
    );
    expect(appendNoteImageRefs('plain note', [])).toBe('plain note');
  });
});

describe('buildMarkdownExportWithImages', () => {
  const attachment = (id: string, contentId: string) => ({
    id,
    contentId,
    filename: 'photo.png',
    mimeType: 'image/png',
    byteSize: 10,
    createdAt: 1000,
  });

  it('zips the markdown with uniquely named attachment files and relative links', async () => {
    const store = makeStore();
    const first = attachment('img-1', 'aaaaaaaabbbb');
    const second = attachment('img-2', 'ccccccccdddd');
    store.files.set(noteImageRelativePath(first), pngBytes().buffer as ArrayBuffer);
    store.files.set(noteImageRelativePath(second), pngBytes().buffer as ArrayBuffer);
    const markdown =
      'note one\n![](attachment:img-1)\nnote two\n![](attachment:img-2)\n![](attachment:gone)';

    const result = await buildMarkdownExportWithImages(store, markdown, [first, second], 'Book.md');

    expect(result.markdown).toBe(
      'note one\n![](attachments/aaaaaaaa-photo.png)\n' +
        'note two\n![](attachments/cccccccc-photo.png)\n[图片]',
    );
    expect(result.zip).not.toBeNull();
    const entries = unzipSync(result.zip!);
    expect(Object.keys(entries).sort()).toEqual([
      'Book.md',
      'attachments/aaaaaaaa-photo.png',
      'attachments/cccccccc-photo.png',
    ]);
    expect(new TextDecoder().decode(entries['Book.md'])).toBe(result.markdown);
    expect(entries['attachments/aaaaaaaa-photo.png']).toEqual(pngBytes());
  });

  it('percent-encodes spaces and parentheses in exported image references', async () => {
    const store = makeStore();
    const spaced = { ...attachment('img-1', 'aaaaaaaabbbb'), filename: 'blue sample (1).png' };
    store.files.set(noteImageRelativePath(spaced), pngBytes().buffer as ArrayBuffer);

    const result = await buildMarkdownExportWithImages(
      store,
      'note\n![](attachment:img-1)',
      [spaced],
      'Book.md',
    );

    // The reference is encoded so CommonMark keeps the image; the file in
    // the zip keeps its real, unencoded name.
    expect(result.markdown).toBe('note\n![](attachments/aaaaaaaa-blue%20sample%20%281%29.png)');
    const entries = unzipSync(result.zip!);
    expect(Object.keys(entries).sort()).toEqual([
      'Book.md',
      'attachments/aaaaaaaa-blue sample (1).png',
    ]);
  });

  it('returns no zip and untouched markdown when no image is referenced', async () => {
    const store = makeStore();

    const result = await buildMarkdownExportWithImages(store, 'plain note', [], 'Book.md');

    expect(result).toEqual({ markdown: 'plain note', zip: null });
  });

  it('falls back to a placeholder when the image file is missing', async () => {
    const store = makeStore();
    const missing = attachment('img-1', 'aaaaaaaabbbb');

    const result = await buildMarkdownExportWithImages(
      store,
      'note\n![](attachment:img-1)',
      [missing],
      'Book.md',
    );

    expect(result).toEqual({ markdown: 'note\n[图片]', zip: null });
  });
});
