import { beforeEach, describe, it, expect, vi } from 'vitest';
import type { Book } from '@/types/book';
import type { AppService } from '@/types/system';

vi.mock('@/utils/coverScreenBridge', () => ({
  setCoverScreenBook: vi.fn().mockResolvedValue(undefined),
  startCoverScreen: vi.fn().mockResolvedValue(undefined),
  stopCoverScreen: vi.fn().mockResolvedValue(undefined),
}));

import { hideCoverScreen, showBookOnCoverScreen } from '@/services/coverScreen';
import { setCoverScreenBook, startCoverScreen, stopCoverScreen } from '@/utils/coverScreenBridge';

const mk = (over: Partial<Book>): Book =>
  ({ hash: 'h', title: 'T', author: 'A', format: 'EPUB', updatedAt: 0, ...over }) as Book;

const appService = {
  isAndroidApp: true,
  resolveFilePath: vi.fn().mockResolvedValue('/data/Books'),
} as unknown as AppService;

describe('showBookOnCoverScreen', () => {
  let n = 0;
  let hash = '';
  beforeEach(() => {
    hash = `book${++n}`;
    vi.mocked(setCoverScreenBook).mockReset().mockResolvedValue(undefined);
    vi.mocked(startCoverScreen).mockReset().mockResolvedValue(undefined);
  });

  it('sends the book with its cover file, then starts the session', async () => {
    await showBookOnCoverScreen(
      appService,
      mk({ hash, title: 'Dune', author: 'Herbert' }),
      25,
      'fit',
    );

    expect(setCoverScreenBook).toHaveBeenCalledWith({
      title: 'Dune',
      author: 'Herbert',
      coverPath: `/data/Books/${hash}/cover.png`,
      dim: 25,
      crop: false,
    });
    expect(startCoverScreen).toHaveBeenCalledOnce();
    expect(vi.mocked(setCoverScreenBook).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(startCoverScreen).mock.invocationCallOrder[0]!,
    );
  });

  it('ends on the last book when the focus goes away and back at once', async () => {
    await showBookOnCoverScreen(appService, mk({ hash, title: 'A' }), 0, 'fit');
    let bSent = () => {};
    vi.mocked(setCoverScreenBook).mockReturnValueOnce(
      new Promise<void>((resolve) => (bSent = resolve)),
    );
    const showingB = showBookOnCoverScreen(appService, mk({ title: 'B' }), 0, 'fit');
    await vi.waitFor(() => expect(setCoverScreenBook).toHaveBeenCalledTimes(2));
    await showBookOnCoverScreen(appService, mk({ hash, title: 'A' }), 0, 'fit');
    bSent();
    await showingB;

    const sent = vi.mocked(setCoverScreenBook).mock.calls.map(([request]) => request.title);
    expect(sent).toEqual(['A', 'B', 'A']);
  });

  it('asks native to crop when the cover should fill the screen', async () => {
    await showBookOnCoverScreen(appService, mk({ hash }), 0, 'crop');

    expect(setCoverScreenBook).toHaveBeenCalledWith(expect.objectContaining({ crop: true }));
  });

  it('does not start the session after a failed update, and recovers on the next', async () => {
    vi.mocked(setCoverScreenBook).mockRejectedValueOnce(new Error('bridge not ready'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await showBookOnCoverScreen(appService, mk({ hash }), 0, 'fit');
    await showBookOnCoverScreen(appService, mk({ hash }), 0, 'fit');

    expect(setCoverScreenBook).toHaveBeenCalledTimes(2);
    expect(startCoverScreen).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});

describe('hideCoverScreen', () => {
  beforeEach(() => void vi.mocked(stopCoverScreen).mockReset().mockResolvedValue(undefined));

  it('is not undone by a show that was still on its way', async () => {
    let bookSent = () => {};
    vi.mocked(setCoverScreenBook)
      .mockReset()
      .mockReturnValueOnce(new Promise<void>((resolve) => (bookSent = resolve)));
    vi.mocked(startCoverScreen).mockReset();

    const showing = showBookOnCoverScreen(appService, mk({ hash: 'left-early' }), 0, 'fit');
    await vi.waitFor(() => expect(setCoverScreenBook).toHaveBeenCalledOnce());
    await hideCoverScreen();
    bookSent();
    await showing;

    expect(startCoverScreen).not.toHaveBeenCalled();
  });

  it('stops the session and swallows a bridge failure', async () => {
    vi.mocked(stopCoverScreen).mockRejectedValueOnce(new Error('unsupported'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(hideCoverScreen()).resolves.toBeUndefined();
    expect(stopCoverScreen).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});
