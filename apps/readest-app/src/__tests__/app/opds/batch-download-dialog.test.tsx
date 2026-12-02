// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OPDSPublication } from '@/types/opds';

const env = vi.hoisted(() => ({ isAndroidApp: true }));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: env }),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));
vi.mock('@/store/deviceStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/store/deviceStore')>()),
  useDeviceControlStore: () => ({
    acquireBackKeyInterception: vi.fn(),
    releaseBackKeyInterception: vi.fn(),
  }),
}));

const { BatchDownloadDialog } = await import('@/app/opds/components/BatchDownloadDialog');
const { eventDispatcher } = await import('@/utils/event');

const book: OPDSPublication = {
  metadata: { title: 'Queued book' },
  links: [
    { rel: 'http://opds-spec.org/acquisition', href: 'book.epub', type: 'application/epub+zip' },
  ],
  images: [],
};

describe('BatchDownloadDialog', () => {
  afterEach(cleanup);

  it('stays open while the queue runs, and closes as completed once it is done', async () => {
    let finish!: (failed: string[]) => void;
    const onDownload = vi.fn(() => new Promise<string[]>((resolve) => (finish = resolve)));
    const onClose = vi.fn();
    render(<BatchDownloadDialog publications={[book]} onDownload={onDownload} onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    expect(onDownload).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: 'Escape' });
    eventDispatcher.dispatchSync('native-key-down', { keyName: 'Back' });
    fireEvent.click(document.querySelector('.overlay')!);
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => finish([]));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledWith(true);
  });

  it('lists a language-map title in the interface language, and names it when it fails', async () => {
    localStorage.setItem('i18nextLng', 'ja-JP');
    try {
      const localized: OPDSPublication = {
        ...book,
        metadata: { title: { en: 'Book title', ja: '巻の題名' } },
      };
      const onDownload = vi.fn(async () => Promise.reject(new Error('offline')));
      render(
        <BatchDownloadDialog
          publications={[localized]}
          onDownload={onDownload}
          onClose={vi.fn()}
        />,
      );
      expect(screen.getByText('巻の題名')).toBeTruthy();

      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Download' })));
      expect(screen.getByRole('alert').textContent).toBe('Failed to download: 巻の題名');
    } finally {
      localStorage.removeItem('i18nextLng');
    }
  });
});
