import { useCallback, useEffect, useRef } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useBookDataStore } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';
import { getBookProgress, useBookProgress } from '@/store/readerProgressStore';
import { findABSServerById } from '@/store/absServerStore';
import { useTranslation } from '@/hooks/useTranslation';
import { createAbsClient } from '@/services/audiobookshelf/createClient';
import {
  buildAbsEbookProgressPatch,
  findAbsEbookProgress,
  readLastSyncedAudioTime,
  readLastSyncedEbookLocation,
  resolveAbsAudioResume,
  resolveAbsEbookResume,
  writeLastSyncedAudioTime,
  writeLastSyncedEbookLocation,
} from '@/services/audiobookshelf/ebookProgress';
import {
  audiobookStarts,
  findPageClip,
  isClipOnPage,
  isOutsideNarration,
  loadOverlayTimeline,
  matchesAudiobook,
  overlayClipAt,
  type OverlayTimeline,
} from '@/services/audiobookshelf/overlayTimeline';
import {
  readLocalLastPlayedAt,
  writeLocalLastPlayedAt,
} from '@/services/audiobookshelf/progressSync';
import { SYNC_PROGRESS_INTERVAL_SEC } from '@/services/constants';
import { isAbsEbook, parseAbsFilePath } from '@/utils/audiobook';
import { isCfiInLocation } from '@/utils/cfi';
import { debounce } from '@/utils/debounce';
import { eventDispatcher } from '@/utils/event';
import { recordFlow } from '@/services/sync/dataFlow/log';
import type { FlowDirection } from '@/services/sync/dataFlow/types';
import type { BookProgress } from '@/types/book';
import type { FoliateView } from '@/types/view';

const describeError = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Two-way reading-progress sync for an ebook streamed from an Audiobookshelf
 * server (issue #6257). ABS keeps one progress record per library item, and
 * its ereader stores the reading position in that record's `ebookLocation` /
 * `ebookProgress` fields — so pushing there is what makes the position visible
 * in the ABS UI and on its other clients, and reading it back is what resumes
 * a book carried over from one of them.
 *
 * Audiobooks sync the same record through a listening session instead
 * (services/audiobookshelf/progressSync.ts); this hook is for the ebooks,
 * which never open one. The ebook of an item that also has an audiobook
 * shares that record's listening position when its Media Overlays are a
 * recording of the audiobook (#8484): reading moves it, and listening in
 * another app moves the reader.
 */
export const useABSProgressSync = (bookKey: string) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  // Per-field selectors: this hook's host (FoliateViewer) must not re-render on
  // every bookDataStore write. See store/readerProgressStore.ts.
  const getConfig = useBookDataStore((s) => s.getConfig);
  const getBookData = useBookDataStore((s) => s.getBookData);
  const getView = useReaderStore((s) => s.getView);
  const getViewSettings = useReaderStore((s) => s.getViewSettings);
  const progress = useBookProgress(bookKey);

  const pullStarted = useRef(false);
  const pullSettled = useRef(false);
  const overlayAudio =
    useRef<Promise<{ timeline: OverlayTimeline; duration: number } | null>>(null);
  const overlayMatched = useRef(false);

  const recordProgress = (direction: FlowDirection, count: number, error?: unknown) =>
    recordFlow({
      connector: 'audiobookshelf',
      direction,
      kind: 'progress',
      bookTitle: getBookData(bookKey)?.book?.title,
      count,
      error: error === undefined ? undefined : describeError(error),
    });

  /** The ABS client and item id for this book, or null when it isn't an ABS ebook. */
  const getTarget = useCallback(async () => {
    const book = getBookData(bookKey)?.book;
    if (!book || !isAbsEbook(book)) return null;
    const parsed = parseAbsFilePath(book.filePath);
    if (!parsed) return null;
    const server = findABSServerById(parsed.serverId);
    if (!server || server.deletedAt) return null;
    const appService = await envConfig.getAppService();
    return {
      client: createAbsClient(appService, server),
      itemId: parsed.itemId,
      companion: parsed.companion,
      hash: book.hash,
    };
  }, [bookKey, envConfig, getBookData]);

  type Target = NonNullable<Awaited<ReturnType<typeof getTarget>>>;

  /**
   * The Media Overlays timeline of an item's companion ebook, when it is a
   * recording of the item's audiobook: as long as it, within a few seconds, so
   * an EPUB aligned to another recording never moves the listening position.
   * Null otherwise. Read once per open.
   */
  const getOverlayAudio = useCallback(
    (target: Target) => {
      if (!target.companion) return Promise.resolve(null);
      overlayAudio.current ??= (async () => {
        const bookDoc = getBookData(bookKey)?.bookDoc;
        if (!bookDoc?.sections?.some((section) => section.mediaOverlay?.href)) return null;
        const item = await target.client.getItemExpanded(target.itemId);
        const timeline = await loadOverlayTimeline(bookDoc, audiobookStarts(item.media));
        const duration = item.media.duration;
        if (!timeline || !duration || !matchesAudiobook(timeline, duration)) return null;
        overlayMatched.current = true;
        return { timeline, duration };
      })().catch((error) => {
        console.warn('Failed to match the Media Overlays with the Audiobookshelf audiobook', error);
        // Asked again on the next push or pull: a lookup or a read that failed
        // isn't a mismatch.
        overlayAudio.current = null;
        return null;
      });
      return overlayAudio.current;
    },
    [bookKey, getBookData],
  );

  /**
   * The narrated element a push reports as the listening position: the one
   * Read Aloud is on when that is on this page, else the page's first. None on
   * a page without narration, or while the server's position is still on
   * this page, so that opening the book never rewinds a listener to the top
   * of the page they stopped on.
   */
  const clipToPush = (
    timeline: OverlayTimeline,
    position: BookProgress,
    view: FoliateView,
    hash: string,
  ) => {
    const page = { index: position.index, range: position.range };
    const ttsLocation = getViewSettings(bookKey)?.ttsLocation;
    const doc = position.range.startContainer.ownerDocument;
    if (ttsLocation && doc && isCfiInLocation(ttsLocation, position.location)) {
      const { index, anchor } = view.resolveCFI(ttsLocation);
      const spoken = index === position.index ? anchor(doc)?.startContainer : undefined;
      if (spoken) return findPageClip(timeline, page, spoken);
    }
    const synced = readLastSyncedAudioTime(hash);
    if (synced !== undefined && isClipOnPage(overlayClipAt(timeline, synced), page)) return;
    return findPageClip(timeline, page);
  };

  const pushProgress = useCallback(async () => {
    // The position in memory while previewing a deep-link target is the
    // annotation's, not what the user is reading — same guard as useProgressSync.
    if (useReaderStore.getState().getViewState(bookKey)?.previewMode) return;
    const position = getBookProgress(bookKey);
    const fraction = position?.fraction;
    if (typeof fraction !== 'number' || !Number.isFinite(fraction)) return;
    const target = await getTarget();
    if (!target) return;
    const audio = await getOverlayAudio(target);
    const view = getView(bookKey);
    const clip =
      audio && position?.range && view
        ? clipToPush(audio.timeline, position, view, target.hash)
        : undefined;
    // Stamp before the request, not after it: the position moved here
    // whether or not the server is reachable, and an unreachable server must
    // not let its older row win the next resume.
    writeLocalLastPlayedAt(target.hash, Date.now());
    try {
      await target.client.patchProgress(
        target.itemId,
        buildAbsEbookProgressPatch({
          location: position?.location,
          fraction,
          companion: target.companion,
          audio: clip && audio ? { currentTime: clip.start, duration: audio.duration } : undefined,
        }),
      );
      if (position?.location) writeLastSyncedEbookLocation(target.hash, position.location);
      // Only once the server has it: a failed push must be sent again.
      if (clip) writeLastSyncedAudioTime(target.hash, clip.start);
      recordProgress('push', 1);
    } catch (error) {
      // Best-effort: a server that is off, unreachable, or has since been
      // removed must not interrupt reading. The next page turn retries.
      console.warn('Failed to push reading progress to Audiobookshelf', error);
      recordProgress('push', 0, error);
    }
  }, [bookKey, getTarget, getOverlayAudio]);

  const pushProgressRef = useRef(pushProgress);
  pushProgressRef.current = pushProgress;

  // Created once: re-creating the debounced function would drop a pending push.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const handleAutoPush = useCallback(
    debounce(() => {
      void pushProgressRef.current();
    }, SYNC_PROGRESS_INTERVAL_SEC * 1000),
    [],
  );

  const pullProgress = useCallback(async () => {
    // Where the reader sat when the pull began, so the steps below can tell
    // whether the user read on while it was in flight. Taken before the first
    // await: resolving the server is one too, and a page turned during it must
    // not read back as "nothing moved".
    const locationAtPullStart = getBookProgress(bookKey)?.location;
    const target = await getTarget();
    if (!target) {
      pullSettled.current = true;
      return;
    }
    try {
      const [me, audio] = await Promise.all([target.client.getMe(), getOverlayAudio(target)]);
      const remote = findAbsEbookProgress(me?.mediaProgress, target.itemId);
      const lastSyncedLocation = readLastSyncedEbookLocation(target.hash);
      // Only a page this open can act on counts as read: not one behind a
      // deep-link preview, nor one that arrives after the book closed. The
      // next open must still be able to go there.
      const viewState = useReaderStore.getState().getViewState(bookKey);
      if (remote?.ebookLocation && viewState && !viewState.previewMode) {
        writeLastSyncedEbookLocation(target.hash, remote.ebookLocation);
      }
      const config = getConfig(bookKey);
      const position = getBookProgress(bookKey);
      // Reading that happened while the pull was open outranks whatever the
      // server says, even when the server row looks newer: the push that would
      // have stamped this device is still gated behind this very pull. Bail
      // out and let the release below schedule that position instead of
      // yanking the reader off the page they just turned to.
      if (position?.location !== locationAtPullStart) return;
      const localLastReadAt = readLocalLastPlayedAt(target.hash);
      const view = getView(bookKey);
      const audioAt = audio
        ? resolveAbsAudioResume({
            remote,
            localLastReadAt,
            lastSyncedAudioTime: readLastSyncedAudioTime(target.hash),
          })
        : null;
      if (audio && audioAt !== null && view && position?.range && !viewState?.previewMode) {
        // Taken in now, so the push that this move triggers, or a later open,
        // doesn't take it for a new one.
        writeLastSyncedAudioTime(target.hash, audioAt);
        // Only reading puts the row's page in a section with no narration, and
        // reading there leaves the listening position as it was: such a page,
        // new here, was read after it. The ebook rule below goes there.
        const readOnFromAudio =
          !!remote?.ebookLocation &&
          remote.ebookLocation !== lastSyncedLocation &&
          isOutsideNarration(audio.timeline, remote.ebookLocation);
        if (!readOnFromAudio) {
          const clip = overlayClipAt(audio.timeline, audioAt);
          const move = !isClipOnPage(clip, position);
          recordProgress('pull', move ? 1 : 0);
          if (move) {
            view.goTo(`${clip.textHref}#${clip.textId}`);
            eventDispatcher.dispatch('hint', { bookKey, message: _('Reading Progress Synced') });
          }
          // The listening position stands even when its sentence is already
          // on this page: the row's ebook position may be older, since
          // listening never moves it, and following it would push that older
          // time back.
          return;
        }
      }
      const resume = resolveAbsEbookResume({
        remote,
        localLocation: position?.location ?? config?.location,
        localFraction: position?.fraction,
        localLastReadAt,
        lastSyncedLocation,
      });
      recordProgress('pull', resume && view ? 1 : 0);
      if (!resume || !view) return;
      if (useReaderStore.getState().getViewState(bookKey)?.previewMode) return;
      if (resume.kind === 'location') {
        view.goTo(resume.location);
      } else {
        view.goToFraction(resume.fraction);
      }
      eventDispatcher.dispatch('hint', { bookKey, message: _('Reading Progress Synced') });
    } catch (error) {
      console.warn('Failed to pull reading progress from Audiobookshelf', error);
      recordProgress('pull', 0, error);
    } finally {
      // Releases the push gate below whatever the outcome, so an unreachable
      // server can't strand this device's own progress forever.
      pullSettled.current = true;
      // A page turned while the pull was open was refused by that gate, and a
      // ref flipping re-renders nothing, so the effect will not reconsider it.
      // Schedule it here or closing the book right now would lose the position.
      if (getBookProgress(bookKey)?.location !== locationAtPullStart) {
        handleAutoPush();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey, getConfig, getTarget, getOverlayAudio, getView, handleAutoPush]);

  // Pull: once, as soon as the view reports a position (i.e. the book is
  // rendered and can be moved).
  useEffect(() => {
    if (!progress || pullStarted.current) return;
    pullStarted.current = true;
    void pullProgress();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [progress]);

  // Push: on page turn, but never before the pull has settled — otherwise the
  // position this device opened with would overwrite a newer one from another
  // device before it has even been read (the #5625 failure mode).
  useEffect(() => {
    if (!progress?.location || !pullSettled.current) return;
    handleAutoPush();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [progress?.location]);

  // Read Aloud playing the recording moves the listening position sentence by
  // sentence, between page turns: push it too, so pausing here and resuming
  // in another Audiobookshelf client picks up at the same sentence.
  // The reader's 'tts-position' bus carries every move; the stored
  // ttsLocation is updated in place, which notifies no subscriber.
  useEffect(() => {
    const handlePosition = (event: CustomEvent) => {
      if (event.detail?.bookKey !== bookKey) return;
      if (!overlayMatched.current || !pullSettled.current) return;
      // A synthesized voice reports every word: restarting the wait on each
      // would hold every push back until playback pauses. The push that is
      // already waiting reads the position when it runs.
      if (!handleAutoPush.pending()) handleAutoPush();
    };
    eventDispatcher.on('tts-position', handlePosition);
    return () => {
      eventDispatcher.off('tts-position', handlePosition);
    };
  }, [bookKey, handleAutoPush]);

  // Flush the pending push when the book closes (ReaderContent dispatches
  // 'sync-book-progress' before teardown) or the user taps the manual Sync
  // row, so a quick close doesn't drop the last position read.
  useEffect(() => {
    const handleFlush = (event: CustomEvent) => {
      if (event.detail.bookKey !== bookKey) return;
      handleAutoPush.flush();
    };
    eventDispatcher.on('sync-book-progress', handleFlush);
    return () => {
      eventDispatcher.off('sync-book-progress', handleFlush);
    };
  }, [bookKey, handleAutoPush]);

  // Cancel a pending push on unmount so it can't fire after teardown.
  useEffect(() => {
    return () => handleAutoPush.cancel();
  }, [handleAutoPush]);
};
