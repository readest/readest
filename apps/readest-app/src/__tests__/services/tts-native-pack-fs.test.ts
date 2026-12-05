import { beforeEach, describe, expect, test, vi } from 'vitest';

// An in-memory file behind plugin-fs open(): records every write/read call so
// the tests can check how much each IPC message carries.
const fsState = vi.hoisted(() => ({
  files: new Map<string, Uint8Array>(),
  writeSizes: [] as number[],
  readSizes: [] as number[],
}));

vi.mock('@tauri-apps/plugin-fs', () => ({
  BaseDirectory: { AppCache: 1 },
  SeekMode: { Start: 0 },
  writeFile: vi.fn(),
  open: vi.fn(async (path: string, options: { truncate?: boolean }) => {
    if (options.truncate || !fsState.files.has(path)) fsState.files.set(path, new Uint8Array());
    let position = 0;
    return {
      async write(data: Uint8Array) {
        fsState.writeSizes.push(data.length);
        const old = fsState.files.get(path)!;
        const next = new Uint8Array(Math.max(old.length, position + data.length));
        next.set(old);
        next.set(data, position);
        fsState.files.set(path, next);
        position += data.length;
        return data.length;
      },
      async seek(offset: number) {
        position = offset;
        return offset;
      },
      async read(buffer: Uint8Array) {
        fsState.readSizes.push(buffer.length);
        const file = fsState.files.get(path)!;
        const chunk = file.subarray(position, position + buffer.length);
        buffer.set(chunk);
        position += chunk.length;
        return chunk.length || null;
      },
      async close() {},
    };
  }),
}));

import { writeFile } from '@tauri-apps/plugin-fs';
import { createNativePackFs, PACK_IO_CHUNK_BYTES } from '@/services/tts/providers/bookCacheStore';

describe('native TTS pack file IO', () => {
  beforeEach(() => {
    fsState.files.clear();
    fsState.writeSizes.length = 0;
    fsState.readSizes.length = 0;
  });

  // On Android a binary IPC payload travels as one JSON number per byte: a
  // 120 MB chapter pack in one writeFile call froze the page and took the app
  // to several GB until the OS killed it.
  test('writes a large pack in bounded slices, never in one message', async () => {
    const packFs = createNativePackFs('tts-cache/book/packs');
    const data = new Uint8Array(PACK_IO_CHUNK_BYTES * 3 + 123).map((_, i) => i % 251);

    await packFs.write('1-abc.mp3', data);

    expect(writeFile).not.toHaveBeenCalled();
    expect(fsState.writeSizes.length).toBe(4);
    expect(Math.max(...fsState.writeSizes)).toBeLessThanOrEqual(PACK_IO_CHUNK_BYTES);
    expect(fsState.files.get('tts-cache/book/packs/1-abc.mp3')).toEqual(data);
  });

  test('rewriting a pack replaces the old bytes', async () => {
    const packFs = createNativePackFs('d');
    await packFs.write('p.mp3', new Uint8Array(1000).fill(7));
    await packFs.write('p.mp3', new Uint8Array(10).fill(9));
    expect(fsState.files.get('d/p.mp3')).toEqual(new Uint8Array(10).fill(9));
  });

  test('reads a large range in bounded slices', async () => {
    const packFs = createNativePackFs('d');
    const data = new Uint8Array(PACK_IO_CHUNK_BYTES * 2 + 50).map((_, i) => i % 13);
    await packFs.write('p.mp3', data);

    const range = await packFs.readRange('p.mp3', 10, PACK_IO_CHUNK_BYTES * 2);

    expect(Math.max(...fsState.readSizes)).toBeLessThanOrEqual(PACK_IO_CHUNK_BYTES);
    expect(new Uint8Array(range)).toEqual(data.slice(10, 10 + PACK_IO_CHUNK_BYTES * 2));
  });
});
