// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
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
  });

  renderHook(() => useAudioDownloadResume(true));
  const opener = resume.mock.lastCall![0]!;
  expect(opener('hamlet')).toBeTypeOf('function');
  expect(opener('cloud')).toBeNull();
  expect(remove).not.toHaveBeenCalled();
  expect(opener('removed')).toBeNull();
  expect(opener('gone')).toBeNull();
  expect(remove.mock.calls).toEqual([['removed'], ['gone']]);
});
