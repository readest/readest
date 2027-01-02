// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@/types/book';

const state = vi.hoisted(() => ({
  readestCloud: true,
  runFileBookSize: vi.fn(async (): Promise<number | null> => null),
  listFiles: vi.fn(async (_params: { bookHash: string }) => ({ files: [] as unknown[] })),
}));
vi.mock('@/services/sync/file/runLibrarySync', () => ({ runFileBookSize: state.runFileBookSize }));
vi.mock('@/services/sync/cloudSyncProvider', () => ({
  isReadestCloudEnabled: () => state.readestCloud,
}));
vi.mock('@/libs/storage', () => ({ listFiles: state.listFiles }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: { getState: () => ({ settings: {} }) },
}));

const { getRemoteBookSize } = await import('@/services/remoteBookSize');

const makeBook = (overrides: Partial<Book> = {}) =>
  ({ hash: 'h1', format: 'EPUB', title: 'Lantern', uploadedAt: 1, ...overrides }) as Book;
const cloudFiles = {
  files: [
    { file_key: 'u1/Readest/Books/h1/cover.png', file_size: 90_000 },
    { file_key: 'u1/Readest/Books/h1/Lantern.epub', file_size: 40_000 },
  ],
};
const ask = (book: Book, isSignedIn = true) => getRemoteBookSize({} as never, book, isSignedIn);

describe('getRemoteBookSize', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.readestCloud = true;
    state.runFileBookSize.mockResolvedValue(null);
    state.listFiles.mockResolvedValue(cloudFiles);
  });

  it('takes the size BookOrbit listed, without a request', async () => {
    const metadata = { bookOrbitSeen: { size: 1234 } } as Book['metadata'];
    expect(await ask(makeBook({ metadata, uploadedAt: null }))).toBe(1234);
    expect(state.runFileBookSize).not.toHaveBeenCalled();
    expect(state.listFiles).not.toHaveBeenCalled();
  });

  it('asks the file sync first, as a download does', async () => {
    state.runFileBookSize.mockResolvedValue(777);
    expect(await ask(makeBook())).toBe(777);
    expect(state.listFiles).not.toHaveBeenCalled();
  });

  it('finds the book among its files in Readest Cloud', async () => {
    expect(await ask(makeBook())).toBe(40_000);
    expect(state.listFiles).toHaveBeenCalledWith({ bookHash: 'h1' });
  });

  it('asks nobody about a book that was never uploaded', async () => {
    expect(await ask(makeBook({ uploadedAt: null }))).toBeNull();
    expect(state.runFileBookSize).not.toHaveBeenCalled();
    expect(state.listFiles).not.toHaveBeenCalled();
  });

  it('leaves Readest Cloud alone when it is off or signed out', async () => {
    expect(await ask(makeBook(), false)).toBeNull();
    state.readestCloud = false;
    expect(await ask(makeBook())).toBeNull();
    expect(state.listFiles).not.toHaveBeenCalled();
  });

  it('knows no size when the server cannot be reached', async () => {
    state.listFiles.mockRejectedValue(new Error('List files failed'));
    expect(await ask(makeBook())).toBeNull();
  });
});
