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
// closed, finish from the library. It waits for the library to load from disk:
// a failed load leaves the store empty, and every queued book would look removed.
export const useAudioDownloadResume = () => {
  const { appService } = useEnv();
  const libraryLoaded = useLibraryStore((s) => s.libraryLoaded);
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
