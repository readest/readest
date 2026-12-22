import { useEffect } from 'react';
import { useAuth } from '@/context/AuthContext';
import { useEnv } from '@/context/EnvContext';
import {
  isLibraryAudioAllowed,
  isLibraryAudioBook,
  loadLibraryAudio,
} from '@/services/tts/libraryAudio';
import { getTTSCacheConfig } from '@/services/tts/providers/bookCacheStore';
import { ttsDownloadManager } from '@/services/tts/ttsDownloadManager';
import { useLibraryStore } from '@/store/libraryStore';

// Audio chapters still queued when the app closed, or when their reader
// closed, finish from the library.
export const useAudioDownloadResume = (libraryLoaded: boolean) => {
  const { appService } = useEnv();
  const { user, token } = useAuth();
  const signedIn = !!user?.id;
  const allowed = isLibraryAudioAllowed(token) && getTTSCacheConfig().enabled;

  useEffect(() => {
    if (!appService || !libraryLoaded) return;
    if (!allowed) {
      ttsDownloadManager.resumeLibraryDownloads(null);
      return;
    }
    ttsDownloadManager.resumeLibraryDownloads((bookHash) => {
      const book = useLibraryStore.getState().library.find((b) => b.hash === bookHash);
      if (!book || book.deletedAt) void ttsDownloadManager.removeBook(bookHash);
      if (!book || !isLibraryAudioBook(book)) return null;
      return () => loadLibraryAudio(appService, book, signedIn);
    });
  }, [appService, libraryLoaded, allowed, signedIn]);
};
