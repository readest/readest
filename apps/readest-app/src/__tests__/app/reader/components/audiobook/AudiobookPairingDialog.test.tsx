// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import AudiobookPairingDialog from '@/app/reader/components/audiobook/AudiobookPairingDialog';
import type { BookDoc } from '@/libs/document';
import type { AudiobookChapter, PairedAudiobook } from '@/types/book';
import { eventDispatcher } from '@/utils/event';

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
    appService: null as Record<string, unknown> | null,
    selectFiles: vi.fn(),
    parseAudiobookFile: vi.fn(),
    saveConfig: vi.fn(),
    previewStop: vi.fn(),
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
  useEnv: () => ({ appService: h.appService, envConfig: {} }),
}));

vi.mock('@/hooks/useFileSelector', () => ({
  useFileSelector: () => ({ selectFiles: h.selectFiles }),
}));

vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: (selector: (state: unknown) => unknown) =>
    selector({
      getConfig: () => h.config,
      getBookData: () => ({ book: h.book }),
      setConfig: vi.fn(),
      saveConfig: h.saveConfig,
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

vi.mock('@/services/audiobook/metadata', () => ({
  parseAudiobookFile: h.parseAudiobookFile,
}));

vi.mock('@/services/audiobook/preview', () => ({
  AudiobookPreviewPlayer: class {
    stop = h.previewStop;
    toggle = vi.fn();
    dispose = vi.fn();
  },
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
    h.appService = null;
    h.selectFiles.mockReset();
    h.parseAudiobookFile.mockReset();
    h.saveConfig.mockReset();
    h.previewStop.mockReset();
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

  // The dialog around it closes on both keys, and drops the edited rows.
  it.each([
    ['Escape', () => void fireEvent.keyDown(document.activeElement!, { key: 'Escape' })],
    [
      'Back',
      () => act(() => void eventDispatcher.dispatchSync('native-key-down', { keyName: 'Back' })),
    ],
  ])('keeps %s for an open audio chapter picker', (_key, press) => {
    const smallDoc = { toc: bookDoc.toc!.slice(0, 3) } as BookDoc;
    render(
      <AudiobookPairingDialog bookKey='book-hash-view' bookDoc={smallDoc} onClose={vi.fn()} />,
    );
    const dialogKey = vi.fn();
    screen.getByRole('dialog').addEventListener('keydown', dialogKey);
    eventDispatcher.onSync('native-key-down', dialogKey);
    onTestFinished(() => eventDispatcher.offSync('native-key-down', dialogKey));
    fireEvent.click(screen.getByRole('button', { name: 'Edit Mapping' }));
    const row = screen.getByRole('button', { name: 'Audio for Chapter 1' });
    fireEvent.click(row);
    expect(screen.queryByRole('listbox')).not.toBeNull();

    press();
    expect(dialogKey, 'the dialog gets no key').not.toHaveBeenCalled();
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(row);

    press();
    expect(dialogKey).toHaveBeenCalledTimes(1);
  });

  it('adds new audio files to a local pairing and keeps its existing rows', async () => {
    const episode = (fileId: string, number: number): AudiobookChapter => ({
      id: `${fileId}:0`,
      fileId,
      label: `Episode ${number}`,
      start: 0,
      end: 60,
    });
    h.config.audiobook = {
      version: 1,
      files: [
        {
          id: 'audio-0',
          name: 'ep1.mp3',
          path: 'book-hash/audiobook/1-audio-0-ep1.mp3',
          duration: 60,
        },
        {
          id: 'audio-1',
          name: 'ep3.mp3',
          path: 'book-hash/audiobook/1-audio-1-ep3.mp3',
          duration: 60,
        },
      ],
      chapters: [episode('audio-0', 1), episode('audio-1', 3)],
      mappings: [
        { ebookChapterId: 'chapter-1.xhtml', audioChapterId: 'audio-0:0' },
        { ebookChapterId: 'chapter-3.xhtml', audioChapterId: 'audio-1:0' },
      ],
      createdAt: 1,
    };
    const appService = {
      isIOSApp: false,
      loadLibraryBooks: vi.fn().mockResolvedValue([]),
      createDir: vi.fn().mockResolvedValue(undefined),
      copyFile: vi.fn().mockResolvedValue(undefined),
      writeFile: vi.fn().mockResolvedValue(undefined),
      deleteFile: vi.fn().mockResolvedValue(undefined),
      deleteDir: vi.fn().mockResolvedValue(undefined),
    };
    h.appService = appService;
    const already = new File(['old'], 'ep1.mp3', { type: 'audio/mpeg' });
    const missing = new File(['new'], 'ep2.mp3', { type: 'audio/mpeg' });
    h.selectFiles.mockResolvedValue({ files: [{ file: missing }, { file: already }] });
    h.parseAudiobookFile.mockImplementation(async (file: File, id: string) => ({
      id,
      name: file.name,
      duration: 60,
      chapters: [episode(id, 2)],
    }));
    h.saveConfig.mockResolvedValue(undefined);
    const onClose = vi.fn();

    render(<AudiobookPairingDialog bookKey='book-hash-view' bookDoc={bookDoc} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add Audio' }));

    await screen.findByText('Review Chapter Mapping');
    expect(h.parseAudiobookFile).toHaveBeenCalledOnce();
    expect(h.parseAudiobookFile).toHaveBeenCalledWith(missing, 'audio-2');
    expect(screen.getByRole('button', { name: 'Audio for Chapter 1' }).textContent).toContain(
      'Episode 1',
    );
    expect(screen.getByRole('button', { name: 'Audio for Chapter 3' }).textContent).toContain(
      'Episode 3',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Audio for Chapter 2' }));
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'No audio',
      'Episode 1 · 1:00',
      'Episode 2 · 1:00',
      'Episode 3 · 1:00',
    ]);
    fireEvent.click(screen.getByRole('option', { name: 'Episode 2 · 1:00' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(appService.writeFile).toHaveBeenCalledOnce();
    expect(appService.writeFile).toHaveBeenCalledWith(expect.any(String), 'Books', missing);
    expect(appService.deleteFile).not.toHaveBeenCalled();
    const saved = h.saveConfig.mock.calls[0]![2].audiobook as PairedAudiobook;
    expect(saved.files.map((file) => file.name)).toEqual(['ep1.mp3', 'ep2.mp3', 'ep3.mp3']);
    expect(saved.mappings).toEqual([
      { ebookChapterId: 'chapter-1.xhtml', audioChapterId: 'audio-0:0' },
      { ebookChapterId: 'chapter-2.xhtml', audioChapterId: 'audio-2:0' },
      { ebookChapterId: 'chapter-3.xhtml', audioChapterId: 'audio-1:0' },
    ]);
  });

  it('keeps the copy of a picked recording for its previews until the dialog closes', async () => {
    const events: string[] = [];
    const picked = Object.assign(new File(['new'], 'ep2.mp3', { type: 'audio/mpeg' }), {
      close: async () => void events.push('close'),
      discardTemporaryCopy: async () => void events.push('discard'),
    });
    h.appService = {
      isIOSApp: false,
      loadLibraryBooks: vi.fn().mockResolvedValue([]),
      openFile: vi.fn().mockResolvedValue(picked),
    };
    h.selectFiles.mockResolvedValue({ files: [{ path: 'content://com.example/ep2.mp3' }] });
    h.parseAudiobookFile.mockImplementation(async (file: File, id: string) => ({
      id,
      name: file.name,
      duration: 60,
      chapters: [{ id: `${id}:0`, fileId: id, label: 'Episode 2', start: 0, end: 60 }],
    }));

    const { unmount } = render(
      <AudiobookPairingDialog bookKey='book-hash-view' bookDoc={bookDoc} onClose={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add Audio' }));
    await screen.findByText('Review Chapter Mapping');
    expect(events).toEqual([]);

    unmount();
    await waitFor(() => expect(events).toEqual(['close', 'discard']));
  });

  it('offers Add Audio only for a pairing kept on this device', () => {
    h.config.audiobook = {
      ...h.association,
      source: { kind: 'bookorbit', bookId: 1, tracks: [] },
    };

    render(<AudiobookPairingDialog bookKey='book-hash-view' bookDoc={bookDoc} onClose={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Edit Mapping' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add Audio' })).toBeNull();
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

  describe('adding audio', () => {
    const pairLocal = (name: string) => {
      h.config.audiobook = {
        version: 1,
        files: [{ id: 'audio-0', name, path: 'book-hash/audiobook/1-audio-0-a.mp3', duration: 60 }],
        chapters: [{ id: 'audio-0:0', fileId: 'audio-0', label: 'One', start: 0, end: 60 }],
        mappings: [{ ebookChapterId: 'chapter-1.xhtml', audioChapterId: 'audio-0:0' }],
        createdAt: 1,
      };
      h.appService = { isIOSApp: false, loadLibraryBooks: vi.fn().mockResolvedValue([]) };
      h.parseAudiobookFile.mockImplementation(async (file: File, id: string) => ({
        id,
        name: file.name,
        duration: 60,
        chapters: [{ id: `${id}:0`, fileId: id, label: 'Two', start: 0, end: 60 }],
      }));
    };

    it('stops a playing preview when Back discards the added files', async () => {
      pairLocal('ep1.mp3');
      h.selectFiles.mockResolvedValue({ files: [{ file: new File(['b'], 'ep2.mp3') }] });
      render(
        <AudiobookPairingDialog bookKey='book-hash-view' bookDoc={bookDoc} onClose={vi.fn()} />,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Add Audio' }));
      await screen.findByText('Review Chapter Mapping');

      fireEvent.click(screen.getByRole('button', { name: 'Back' }));

      expect(screen.getByText('Paired Audiobook')).toBeTruthy();
      expect(h.previewStop).toHaveBeenCalled();
    });

    it('compares a picked file by its own name, backslashes and all', async () => {
      pairLocal('Disc 1\\ep1.mp3');
      h.selectFiles.mockResolvedValue({ files: [{ file: new File(['a'], 'Disc 1\\ep1.mp3') }] });
      render(
        <AudiobookPairingDialog bookKey='book-hash-view' bookDoc={bookDoc} onClose={vi.fn()} />,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Add Audio' }));

      expect((await screen.findByRole('alert')).textContent).toBe(
        'These audio files are already in the audiobook.',
      );
      expect(h.parseAudiobookFile).not.toHaveBeenCalled();
    });
  });
});
