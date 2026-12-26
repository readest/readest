// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { AppService } from '@/types/system';
import type { Book } from '@/types/book';
import type { EnvConfigType } from '@/services/environment';
import type { DBSendInboxItem } from '@/types/sendRecords';
import { pageNavigateHeaders } from '@/services/send/conversion/httpHeaders';

const appService = {} as AppService;
const envConfig = {} as EnvConfigType;
const user = { id: 'u1' };

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService, envConfig }),
}));
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user }),
}));
vi.mock('@/services/environment', () => ({
  getAPIBaseUrl: () => 'https://api.test/api',
  isTauriAppPlatform: () => true,
}));
vi.mock('@/utils/fetch', () => ({ fetchWithAuth: vi.fn() }));
vi.mock('@/services/ingestService', () => ({ ingestFile: vi.fn() }));
vi.mock('@/services/send/conversion/conversionWorker', () => ({
  convertToEpubWithWorker: vi.fn(),
  convertFileIfNeeded: vi.fn(),
}));
vi.mock('@/services/webBrowser/browserFetch', () => ({ browserFetch: vi.fn() }));
vi.mock('@/services/send/devicePrefs', () => ({ isInboxDrainEnabled: () => true }));
vi.mock('@/services/send/inboxDrainer', () => ({
  DEFAULT_MAX_ITEMS_PER_PASS: 5,
  drainInbox: vi.fn(async () => ({ processed: 0, failed: 0 })),
}));

import { drainInbox } from '@/services/send/inboxDrainer';
import { browserFetch } from '@/services/webBrowser/browserFetch';
import { convertToEpubWithWorker } from '@/services/send/conversion/conversionWorker';
import { useInboxDrainer } from '@/hooks/useInboxDrainer';
import { ingestFile } from '@/services/ingestService';
import { useLibraryStore } from '@/store/libraryStore';

const { readFlowState } = await import('@/services/sync/dataFlow/log');
const mockedDrain = vi.mocked(drainInbox);

const advance = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

const setVisibility = (state: DocumentVisibilityState) => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
};

// The throttle outlives the hook (it must survive remounts), so each test
// starts an hour after the previous one to clear it.
let clock = Date.UTC(2026, 0, 1);

beforeEach(() => {
  vi.useFakeTimers();
  clock += 60 * 60_000;
  vi.setSystemTime(clock);
  setVisibility('visible');
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('useInboxDrainer', () => {
  test('reports a pass that failed', async () => {
    localStorage.clear();
    mockedDrain.mockRejectedValueOnce(new Error('HTTP 403'));
    renderHook(() => useInboxDrainer());
    await advance(0);

    expect(readFlowState().entries[0]).toMatchObject({ connector: 'send', error: 'HTTP 403' });
  });

  test('does not report a drain that ran before the session was ready', async () => {
    localStorage.clear();
    mockedDrain.mockRejectedValueOnce(new Error('Not authenticated'));
    renderHook(() => useInboxDrainer());
    await advance(0);

    expect(readFlowState().entries).toEqual([]);
  });

  test('reports imported and failed items as book pulls', async () => {
    localStorage.clear();
    mockedDrain.mockResolvedValueOnce({ processed: 2, failed: 1 });
    renderHook(() => useInboxDrainer());
    await advance(0);

    const { entries } = readFlowState();
    expect(entries.find((e) => !e.error)).toMatchObject({
      connector: 'send',
      direction: 'pull',
      kind: 'books',
      count: 2,
    });
    expect(entries.find((e) => e.error)).toMatchObject({ connector: 'send' });
  });

  test('drains on mount, then polls every 5 minutes instead of every minute', async () => {
    renderHook(() => useInboxDrainer());
    await advance(0);
    expect(mockedDrain).toHaveBeenCalledTimes(1);

    await advance(4 * 60_000);
    expect(mockedDrain).toHaveBeenCalledTimes(1);

    await advance(60_000);
    expect(mockedDrain).toHaveBeenCalledTimes(2);
  });

  test('skips the periodic poll while the window is hidden', async () => {
    renderHook(() => useInboxDrainer());
    await advance(0);
    setVisibility('hidden');

    await advance(15 * 60_000);
    expect(mockedDrain).toHaveBeenCalledTimes(1);
  });

  test('drains on foreground return, at most once a minute', async () => {
    renderHook(() => useInboxDrainer());
    await advance(0);
    expect(mockedDrain).toHaveBeenCalledTimes(1);

    await advance(59_000);
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
    await advance(0);
    expect(mockedDrain).toHaveBeenCalledTimes(1);

    await advance(1_000);
    document.dispatchEvent(new Event('visibilitychange'));
    await advance(0);
    expect(mockedDrain).toHaveBeenCalledTimes(2);
  });

  test('keeps the throttle across remounts', async () => {
    const first = renderHook(() => useInboxDrainer());
    await advance(0);
    first.unmount();

    const second = renderHook(() => useInboxDrainer());
    await advance(0);
    expect(mockedDrain).toHaveBeenCalledTimes(1);
    second.unmount();

    await advance(60_000);
    renderHook(() => useInboxDrainer());
    await advance(0);
    expect(mockedDrain).toHaveBeenCalledTimes(2);
  });

  test('saves the deletion of the copy a newer file replaced', async () => {
    const updateBooks = vi.fn();
    useLibraryStore.setState({ library: [], updateBooks });
    const book = { hash: 'new', title: 'Dune' } as Book;
    const replaced = { ...book, hash: 'old', deletedAt: 1 };
    vi.mocked(ingestFile).mockImplementationOnce(async ({ retired }) => {
      retired?.push(replaced);
      return book;
    });
    renderHook(() => useInboxDrainer());
    await advance(0);
    const { importItem } = mockedDrain.mock.calls[0]![0];

    await importItem(new File(['epub'], 'Dune.epub'), { id: 'i1' } as DBSendInboxItem);
    expect(updateBooks).toHaveBeenCalledWith(envConfig, [replaced, book]);
  });

  test('fetches an emailed link natively on Tauri, where the webview fetch fails CORS', async () => {
    const page = '<html><body><article>Article text</article></body></html>';
    vi.mocked(browserFetch).mockResolvedValueOnce(new Response(page, { status: 200 }));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch (example.substack.com)');
      }),
    );
    const book = new File(['epub'], 'Post.epub');
    vi.mocked(convertToEpubWithWorker).mockResolvedValueOnce({
      file: book,
      title: 'Post',
      author: '',
    });
    renderHook(() => useInboxDrainer());
    await advance(0);
    const { resolvePayload } = mockedDrain.mock.calls[0]![0];
    const item = { id: 'i1', kind: 'url', url: 'https://example.substack.com/p/post' };

    await expect(resolvePayload(item as DBSendInboxItem)).resolves.toBe(book);
    expect(browserFetch).toHaveBeenCalledWith(item.url, { headers: pageNavigateHeaders() });
    expect(convertToEpubWithWorker).toHaveBeenCalledWith({
      kind: 'article',
      html: page,
      url: item.url,
    });
  });
});
