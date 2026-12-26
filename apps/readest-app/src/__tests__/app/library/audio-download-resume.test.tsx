// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useAudioDownloadResume } from '@/app/library/hooks/useAudioDownloadResume';
import { ttsDownloadManager } from '@/services/tts/ttsDownloadManager';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book } from '@/types/book';

const { auth } = vi.hoisted(() => ({ auth: { user: null, token: null } }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: {} }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('@/services/tts/libraryAudio', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/tts/libraryAudio')>()),
  isLibraryAudioAllowed: () => true,
}));

afterEach(() => vi.restoreAllMocks());

test('the library finishes queued audio of books on this device and drops it for removed books', () => {
  const resume = vi
    .spyOn(ttsDownloadManager, 'resumeLibraryDownloads')
    .mockImplementation(() => {});
  const remove = vi.spyOn(ttsDownloadManager, 'removeBook').mockResolvedValue();
  useLibraryStore.setState({
    library: [
      { hash: 'hamlet', format: 'EPUB', downloadedAt: 1 },
      { hash: 'cloud', format: 'EPUB' },
      { hash: 'removed', format: 'EPUB', downloadedAt: 1, deletedAt: 2 },
    ] as Book[],
    libraryLoaded: true,
  });

  renderHook(() => useAudioDownloadResume());
  expect(resume).toHaveBeenCalled();
  const opener = resume.mock.lastCall![0]!;
  expect(opener('hamlet')).toBeTypeOf('function');
  expect(opener('cloud')).toBeNull();
  expect(remove).not.toHaveBeenCalled();
  expect(opener('removed')).toBeNull();
  expect(opener('gone')).toBeNull();
  expect(remove.mock.calls).toEqual([['removed'], ['gone']]);
});

test('queued audio waits for the library to load from disk, so a failed load drops none of it', () => {
  const resume = vi
    .spyOn(ttsDownloadManager, 'resumeLibraryDownloads')
    .mockImplementation(() => {});
  // A failed library load releases the page with an empty, unloaded store.
  useLibraryStore.setState({ library: [], libraryLoaded: false });

  renderHook(() => useAudioDownloadResume());
  expect(resume).not.toHaveBeenCalled();

  act(() =>
    useLibraryStore.setState({
      library: [{ hash: 'hamlet', format: 'EPUB', downloadedAt: 1 }] as Book[],
      libraryLoaded: true,
    }),
  );
  expect(resume).toHaveBeenCalled();
  expect(resume.mock.lastCall![0]!('hamlet')).toBeTypeOf('function');
});
