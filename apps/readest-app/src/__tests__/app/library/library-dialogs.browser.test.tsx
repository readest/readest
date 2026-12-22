import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { userEvent } from 'vitest/browser';
import type { Book } from '@/types/book';
import type { SystemSettings } from '@/types/settings';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: {} }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/services/tts/libraryAudio', () => ({ openLibraryAudio: () => new Promise(() => {}) }));

import AudioDownloadsDialog from '@/app/library/components/AudioDownloadsDialog';
import ComicFolder from '@/app/library/components/ComicFolder';
import LibraryAudioDialog from '@/app/library/components/LibraryAudioDialog';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useTTSDownloadStore } from '@/store/ttsDownloadStore';

await import('@/styles/globals.css');

const LONG = 'The Adventures of a Very Patient Reader '.repeat(6).trim();
const books = [
  { hash: 'a', title: 'Hamlet' },
  { hash: 'b', title: 'Emma' },
] as Book[];

beforeEach(() => {
  useSettingsStore.setState({
    settings: { globalViewSettings: { isEink: false } } as SystemSettings,
  });
});
afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('dir');
  useTTSDownloadStore.setState({ items: {} });
});

/** A cut-off line shows its first letters, and the ellipsis comes after them. */
const expectCutAtEnd = (text: string) => {
  const line = screen.getByText(text);
  expect(line.scrollWidth).toBeGreaterThan(line.clientWidth);
  expect(getComputedStyle(line).direction).toBe('ltr');
  const range = document.createRange();
  range.setStart(line.firstChild!, 0);
  range.setEnd(line.firstChild!, 1);
  const letter = range.getBoundingClientRect();
  const box = line.getBoundingClientRect();
  expect(letter.left).toBeGreaterThanOrEqual(box.left - 1);
  expect(letter.right).toBeLessThanOrEqual(box.right + 1);
};

describe('the offline audio dialog', () => {
  it('stays open when Escape closes its list of books', async () => {
    const onClose = vi.fn();
    render(<LibraryAudioDialog books={books} onClose={onClose} />);
    const select = screen.getByLabelText<HTMLSelectElement>('Book');
    await userEvent.click(select);
    expect(select.matches(':open')).toBe(true);
    await userEvent.keyboard('{Escape}');
    expect(select.matches(':open')).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('a long English name in a right-to-left UI', () => {
  beforeEach(() => document.documentElement.setAttribute('dir', 'rtl'));

  it('is cut at its end in the audio downloads', () => {
    useLibraryStore.setState({ library: [{ hash: 'a', title: LONG }] as Book[] });
    const item = {
      id: 'a:1',
      bookHash: 'a',
      chapterKey: '1',
      label: LONG + '!',
      startSection: 0,
      endSection: 1,
      status: 'pending' as const,
      done: 0,
      total: 0,
      createdAt: 1,
      priority: 1,
    };
    useTTSDownloadStore.setState({ items: { [item.id]: item } });
    render(<AudioDownloadsDialog onClose={() => {}} />);
    expectCutAtEnd(LONG);
    expectCutAtEnd(LONG + '!');
  });

  it('is cut at its end in the comic folder dialog', () => {
    render(<ComicFolder onImport={async () => true} />);
    const page = new File(['x'], `${LONG}.jpg`, { type: 'image/jpeg' });
    Object.defineProperty(page, 'webkitRelativePath', { value: `${LONG}/${LONG}.jpg` });
    fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [page] } });
    expectCutAtEnd(LONG);
    expectCutAtEnd(`${LONG}.jpg`);
  });
});
