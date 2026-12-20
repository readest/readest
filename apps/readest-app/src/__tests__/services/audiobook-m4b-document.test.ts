// @vitest-environment node
import { readFile } from 'node:fs/promises';
import type { IAudioMetadata } from 'music-metadata';
import { parseBlob } from 'music-metadata';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { openM4bDocument } from '@/services/audiobook/m4bDocument';

vi.mock('music-metadata', () => ({ parseBlob: vi.fn() }));

beforeEach(() => {
  vi.mocked(parseBlob).mockReset();
});

describe('openM4bDocument (#9153)', () => {
  it('reads the title, author and length of an M4B', async () => {
    const actual = await vi.importActual<typeof import('music-metadata')>('music-metadata');
    vi.mocked(parseBlob).mockImplementation(actual.parseBlob);
    const bytes = await readFile(
      new URL('../fixtures/data/audiobook/chapters-nero.m4b', import.meta.url),
    );
    const file = new File([new Uint8Array(bytes)], 'chapters-nero.m4b', { type: 'audio/mp4' });

    const doc = await openM4bDocument(file);

    expect(doc.metadata.title).toBe("Baby's Songbook - chapter parsing excerpt");
    expect(doc.metadata.author).toBe('Walter Crane');
    expect(doc.media?.duration).toBeCloseTo(10, 1);
    expect(doc.sections).toEqual([]);
    expect(await doc.getCover()).toBeNull();
  });

  it('prefers the album as the title and returns the embedded cover', async () => {
    vi.mocked(parseBlob).mockResolvedValue({
      format: { duration: 3600, chapters: [], trackInfo: [], tagTypes: [] },
      common: {
        title: 'Chapter 1',
        album: 'The Whole Book',
        artist: 'An Author',
        picture: [{ format: 'image/jpeg', data: new Uint8Array([1, 2, 3]) }],
      },
    } as unknown as IAudioMetadata);

    const doc = await openM4bDocument(new File(['audio'], 'book.m4b'));

    expect(doc.metadata.title).toBe('The Whole Book');
    const cover = await doc.getCover();
    expect(cover?.type).toBe('image/jpeg');
    expect(cover?.size).toBe(3);
  });
});
