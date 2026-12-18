// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import AudiobookPairingDialog from '@/app/reader/components/audiobook/AudiobookPairingDialog';
import type { BookDoc } from '@/libs/document';
import type { AudiobookChapter, PairedAudiobook } from '@/types/book';

const h = vi.hoisted(() => {
  const chapters: AudiobookChapter[] = Array.from({ length: 300 }, (_, index) => ({
    id: `audio-0:${index}`,
    fileId: 'audio-0',
    label: `Track ${index + 1}`,
    start: index * 60,
    end: (index + 1) * 60,
  }));
  const association: PairedAudiobook = {
    version: 1,
    files: [
      {
        id: 'audio-0',
        name: 'book.m4b',
        path: 'book-hash/audiobook/book.m4b',
        duration: chapters.length * 60,
      },
    ],
    chapters,
    mappings: chapters.map((chapter, index) => ({
      ebookChapterId: `chapter-${index + 1}.xhtml`,
      audioChapterId: chapter.id,
    })),
    createdAt: 1,
  };
  return {
    association,
    config: { audiobook: association as PairedAudiobook | undefined, updatedAt: 1 },
    book: { hash: 'book-hash', title: 'A Very Good Book', format: 'EPUB' },
  };
});

vi.mock('@/components/Dialog', () => ({
  default: ({ title, children }: { title: string; children: ReactNode }) => (
    <div role='dialog' aria-label={title}>
      {children}
    </div>
  ),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (value: string, params?: Record<string, string | number>) =>
    Object.entries(params ?? {}).reduce(
      (result, [key, replacement]) => result.replace(`{{${key}}}`, String(replacement)),
      value,
    ),
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: null, envConfig: {} }),
}));

vi.mock('@/hooks/useFileSelector', () => ({
  useFileSelector: () => ({ selectFiles: vi.fn() }),
}));

vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: (selector: (state: unknown) => unknown) =>
    selector({
      getConfig: () => h.config,
      getBookData: () => ({ book: h.book }),
      setConfig: vi.fn(),
      saveConfig: vi.fn(),
    }),
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: {
    getState: () => ({
      getViewSettings: vi.fn(),
      setViewSettings: vi.fn(),
    }),
  },
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: {} }),
}));

const bookDoc = {
  toc: Array.from({ length: 300 }, (_, index) => ({
    id: index,
    label: `Chapter ${index + 1}`,
    href: `chapter-${index + 1}.xhtml`,
    index,
  })),
} as unknown as BookDoc;

describe('AudiobookPairingDialog', () => {
  beforeEach(() => {
    h.config.audiobook = h.association;
  });

  afterEach(cleanup);

  it('identifies the ebook on the first pairing step', () => {
    h.config.audiobook = undefined;
    render(<AudiobookPairingDialog bookKey='book-hash-view' bookDoc={bookDoc} onClose={vi.fn()} />);

    expect(screen.getByRole('dialog', { name: 'Pair Audiobook' })).toBeTruthy();
    expect(screen.getByText(/Pair a local recording with “A Very Good Book”/)).toBeTruthy();
  });

  it('shows book context and mounts only one audio option list while editing a large mapping', () => {
    const { container } = render(
      <AudiobookPairingDialog bookKey='book-hash-view' bookDoc={bookDoc} onClose={vi.fn()} />,
    );

    expect(container.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe(
      'Manage Audiobook',
    );
    expect(container.textContent).toContain('A Very Good Book');
    const editButton = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Edit Mapping',
    );
    fireEvent.click(editButton!);

    expect(container.textContent).toContain('Review Chapter Mapping');
    expect(container.textContent).toContain('Save Changes');
    expect(container.querySelectorAll('[role="option"]')).toHaveLength(0);

    fireEvent.click(container.querySelector('button[aria-label="Audio for Chapter 1"]')!);
    expect(container.querySelectorAll('[role="option"]')).toHaveLength(301);
  });

  it('realigns the chapters after a row when its switch is on', () => {
    const count = 6;
    h.config.audiobook = {
      ...h.association,
      chapters: h.association.chapters.slice(0, count),
      mappings: h.association.mappings.slice(0, count),
    };
    const smallDoc = { toc: bookDoc.toc!.slice(0, count) } as BookDoc;
    render(
      <AudiobookPairingDialog bookKey='book-hash-view' bookDoc={smallDoc} onClose={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit Mapping' }));
    const openRow = (chapter: number) =>
      fireEvent.click(screen.getByRole('button', { name: `Audio for Chapter ${chapter}` }));
    const rows = () =>
      Array.from({ length: count }, (_, index) =>
        screen
          .getByRole('button', { name: `Audio for Chapter ${index + 1}` })
          .textContent!.replace(/ · .*/, ''),
      );
    const realign = () =>
      screen.getByRole('checkbox', { name: /Realign Later Chapters/ }) as HTMLInputElement;

    // Off by default: a pick changes only its own row.
    openRow(2);
    expect(realign().checked).toBe(false);
    fireEvent.click(screen.getByRole('option', { name: 'Track 1 · 1:00' }));
    expect(rows()).toEqual(['Track 1', 'Track 1', 'Track 3', 'Track 4', 'Track 5', 'Track 6']);

    // Skip Chapter 1: its track moves to Chapter 2 and every later row follows.
    openRow(1);
    fireEvent.click(realign());
    fireEvent.click(screen.getByRole('option', { name: 'No audio' }));
    expect(rows()).toEqual(['No audio', 'Track 1', 'Track 2', 'Track 3', 'Track 4', 'Track 5']);

    // The switch stays on: shift back from Chapter 3, to the end of the tracks.
    openRow(3);
    expect(realign().checked).toBe(true);
    fireEvent.click(screen.getByRole('option', { name: 'Track 5 · 1:00' }));
    expect(rows()).toEqual(['No audio', 'Track 1', 'Track 5', 'Track 6', 'No audio', 'No audio']);
  });
});
