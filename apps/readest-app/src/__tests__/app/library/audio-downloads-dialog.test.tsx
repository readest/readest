// @vitest-environment happy-dom
import React from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import AudioDownloadsDialog from '@/app/library/components/AudioDownloadsDialog';
import { ttsDownloadManager } from '@/services/tts/ttsDownloadManager';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { type TTSDownloadItem, useTTSDownloadStore } from '@/store/ttsDownloadStore';
import type { Book } from '@/types/book';
import type { SystemSettings } from '@/types/settings';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (text: string, options?: Record<string, string | number>) =>
    text.replace(/\{\{(\w+)\}\}/g, (_, key) => String(options?.[key] ?? '')),
}));
vi.mock('@/components/Dialog', () => ({
  default: ({ children, title }: { children: React.ReactNode; title: string }) => (
    <div>
      <h1>{title}</h1>
      {children}
    </div>
  ),
}));

const row = (bookHash: string, chapterKey: string, extra: Partial<TTSDownloadItem>) => ({
  id: `${bookHash}:${chapterKey}`,
  bookHash,
  chapterKey,
  label: chapterKey,
  startSection: 1,
  endSection: 3,
  status: 'pending' as const,
  done: 0,
  total: 0,
  createdAt: 1,
  priority: 1,
  ...extra,
});

const hamlet = { hash: 'hamlet', title: 'Hamlet' } as Book;
const paradise = { hash: 'paradise', title: 'This Side of Paradise' } as Book;

beforeEach(() => {
  useSettingsStore.setState({
    settings: { globalViewSettings: { isEink: false } } as SystemSettings,
  });
  useLibraryStore.setState({ library: [hamlet, paradise] });
  useTTSDownloadStore.setState({
    items: Object.fromEntries(
      [
        row('hamlet', 'Act I', { status: 'in_progress', done: 2, total: 5 }),
        row('hamlet', 'Act II', {}),
        row('paradise', 'Book One', { status: 'failed', error: 'offline' }),
      ].map((item) => [item.id, item]),
    ),
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useTTSDownloadStore.setState({ items: {} });
});

test('lists every book’s queued chapters and manages them', () => {
  const cancel = vi.spyOn(ttsDownloadManager, 'cancelItem').mockImplementation(() => {});
  const queue = vi.spyOn(ttsDownloadManager, 'queueChapter').mockImplementation(() => {});
  const onOpenBook = vi.fn();
  render(<AudioDownloadsDialog onClose={() => {}} onOpenBook={onOpenBook} />);

  expect(screen.getByText('Downloading 2/5')).toBeTruthy();
  expect(screen.getByText('Waiting…')).toBeTruthy();
  expect(screen.getByText('Download failed')).toBeTruthy();

  fireEvent.click(screen.getByLabelText('Stop downloading: Act I'));
  expect(cancel).toHaveBeenCalledWith('hamlet:Act I');
  fireEvent.click(screen.getByLabelText('Resume download: Book One'));
  expect(queue).toHaveBeenCalledWith('paradise', {
    key: 'Book One',
    label: 'Book One',
    depth: 0,
    startSection: 1,
    endSection: 3,
  });
  fireEvent.click(screen.getByText('This Side of Paradise'));
  expect(onOpenBook).toHaveBeenCalledWith(paradise);
});
