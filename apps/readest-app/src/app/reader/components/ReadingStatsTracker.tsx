'use client';

import { useEffect, useRef, useState } from 'react';
import { getBookProgress, useBookProgress } from '@/store/readerProgressStore';
import { useReaderStore } from '@/store/readerStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { useEnv } from '@/context/EnvContext';
import { useAuth } from '@/context/AuthContext';
import { StatisticsDb } from '@/services/statistics/statisticsDb';
import { TrackerCore, type FlushedEvent } from '@/services/statistics/trackerCore';
import {
  countReadingUnits,
  guessSpeedLanguage,
  isReadingPace,
  ReadingSpeedTracker,
} from '@/services/statistics/readingSpeed';
import { pageFromFraction } from '@/services/statistics/ttsStatsRecorder';
import { getBookHashFromKey, ttsSessionManager } from '@/services/tts/TTSSessionManager';
import { DEFAULT_STATS_TRACKING_CONFIG, type ReadingSpeedSample } from '@/types/statistics';
import { SyncClient } from '@/libs/sync';
import { BookOrbitClient } from '@/services/bookorbit/BookOrbitClient';
import { pushStatsToBookOrbit } from '@/services/bookorbit/statsPush';
import { GrimmoryClient, grimmoryAccountKey } from '@/services/grimmory/GrimmoryClient';
import { GrimmorySyncStore } from '@/services/grimmory/GrimmorySyncStore';
import { pushStatsToGrimmory } from '@/services/grimmory/statsPush';
import { pushStats, pullStats } from '@/services/statistics/statsSync';
import { isSyncCategoryEnabled } from '@/services/sync/syncCategories';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';
import type { BookProgress } from '@/types/book';
import { getBookLangCode } from '@/utils/book';

const nowSec = () => Math.floor(Date.now() / 1000);

// Reopen an RSVP page event this old, so the words still coming in on one page
// never reach TrackerCore's maxEventSeconds cap (as TtsStatsRecorder does).
const RSVP_RENEW_AFTER_SEC = 60;

/** Where RSVP is in the book: the word shown, or no fraction once RSVP closes. */
export interface RsvpPositionDetail {
  bookKey: string;
  fraction?: number;
  word?: string;
  text?: string;
}

// Statistics are best-effort telemetry: a failed write or sync (e.g. the
// statistics DB torn down mid-flight on app teardown -> "database ... not
// loaded", Sentry READEST-6) must never surface as an unhandled rejection.
const runBestEffort = (work: Promise<unknown>): void => {
  void work.catch((err) => console.warn('[stats] background operation failed:', err));
};

export default function ReadingStatsTracker({ bookKey }: { bookKey: string }) {
  const { appService } = useEnv();
  // Progress lives in readerProgressStore, not readerStore.viewStates.
  const progress = useBookProgress(bookKey);
  // booksData is keyed by book id = bookKey.split('-')[0].
  const getBookData = useBookDataStore((s) => s.getBookData);
  const { user } = useAuth();
  const coreRef = useRef(new TrackerCore(DEFAULT_STATS_TRACKING_CONFIG));
  const [speedTracker] = useState(() => new ReadingSpeedTracker());
  // A page left for another window isn't timed (#9681). Focus moving between the
  // app and the page's iframe blurs a window too, and so does refocusing one on
  // Linux (#7085), so check shortly after whether the focus is really gone.
  const [onWindowBlur] = useState(() => () => {
    setTimeout(() => {
      if (!document.hasFocus()) speedTracker.reset();
    }, 100);
  });
  // Speed samples wait here for the next page event saved, which syncs them.
  const speedRef = useRef<ReadingSpeedSample[]>([]);
  const dbRef = useRef<StatisticsDb | null>(null);
  // Events flushed before the DB opens wait for it: on a first web visit its
  // WASM can take minutes to load.
  const dbOpenRef = useRef<Promise<StatisticsDb | null>>(Promise.resolve(null));
  const idleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // While this book is being read aloud, TtsStatsRecorder owns the clock and
  // this tracker stands down — otherwise TTS auto-follow's relocations would
  // bill the same wall-clock a second time. Seeded from the manager rather than
  // the event bus alone, so opening the reader from the mini player mid-session
  // doesn't miss the transition that already happened.
  const ttsPlayingRef = useRef(
    ttsSessionManager.getPlaybackState() === 'playing' &&
      ttsSessionManager.getActiveSession()?.bookHash === getBookHashFromKey(bookKey),
  );
  // RSVP speed reading shows the book a word at a time over a page that doesn't
  // turn, so while it is open the page read is the shown word's: RSVPControl
  // reports each one and the view's page changes are ignored.
  const rsvpOpenRef = useRef(false);
  // The RSVP page being read: when its event opened, and the words shown on it.
  const rsvpPageRef = useRef<{
    page: number;
    openedAt: number;
    startMs: number;
    lastMs: number;
    word: string;
    texts: string[];
  } | null>(null);

  const bookData = getBookData(bookKey);
  const book = bookData?.book;
  // Book.hash is the partialMD5 used as KOReader's md5.
  const bookMd5 = book?.hash;
  const title = book?.title ?? '';
  // Book.author is the single-string author field; upsertBook takes authors: string.
  const authors = book?.author ?? '';
  const bookLanguage = getBookLangCode(bookData?.bookDoc?.metadata?.language);

  const syncEnabled = () => !!user && isSyncCategoryEnabled('stats');

  // BookOrbit stats push needs no Readest account — only the integration.
  const bookOrbitStatsPush = (db: StatisticsDb): Promise<unknown> | undefined => {
    const { settings } = useSettingsStore.getState();
    const bookorbit = settings.bookorbit;
    if (
      !bookorbit.enabled ||
      !bookorbit.syncStats ||
      !bookorbit.serverUrl ||
      !bookorbit.username ||
      !bookorbit.userkey
    ) {
      return undefined;
    }
    return pushStatsToBookOrbit(db, new BookOrbitClient(bookorbit));
  };

  // Sessions go to Grimmory only for books matched there by the reader's pass.
  const grimmoryStatsPush = (db: StatisticsDb, closing: boolean) => {
    const { settings } = useSettingsStore.getState();
    const grimmory = settings.grimmory;
    if (
      !appService ||
      !grimmory.enabled ||
      !grimmory.syncStats ||
      !grimmory.serverUrl ||
      !grimmory.username ||
      !grimmory.password
    ) {
      return undefined;
    }
    return pushStatsToGrimmory({
      db,
      client: new GrimmoryClient(grimmory),
      store: new GrimmorySyncStore(appService),
      account: grimmoryAccountKey(grimmory),
      now: nowSec(),
      readingHash: closing ? undefined : bookMd5,
    });
  };

  const pushToAllTargets = (db: StatisticsDb, closing = false) => {
    if (syncEnabled()) runBestEffort(pushStats(db, new SyncClient()));
    const bookOrbitPush = bookOrbitStatsPush(db);
    if (bookOrbitPush) runBestEffort(bookOrbitPush);
    const grimmoryPush = grimmoryStatsPush(db, closing);
    if (grimmoryPush) runBestEffort(grimmoryPush);
  };

  const schedulePush = () => {
    if (pushTimerRef.current) clearTimeout(pushTimerRef.current);
    pushTimerRef.current = setTimeout(() => {
      const db = dbRef.current;
      if (db) pushToAllTargets(db);
    }, 10_000);
  };

  useEffect(() => {
    if (!appService) return;
    let cancelled = false;
    const opening = StatisticsDb.open(appService);
    dbOpenRef.current = opening.catch(() => null);
    runBestEffort(
      opening.then((db) => {
        if (cancelled) return;
        dbRef.current = db;
        if (syncEnabled()) runBestEffort(pullStats(db, new SyncClient()));
      }),
    );
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appService]);

  // Persist flushed events into the statistics DB.
  const persist = async (events: FlushedEvent[]): Promise<void> => {
    if (!bookMd5 || events.length === 0) return;
    const speed = speedRef.current.splice(0).map(({ lang = '', ...s }) => ({ ...s, lang }));
    const db = dbRef.current ?? (await dbOpenRef.current);
    if (!db) return;
    const last = events.length - 1;
    try {
      await db.recordEvents(
        { bookMd5, title, authors },
        speed.length ? events.map((e, i) => (i === last ? { ...e, speed } : e)) : events,
      );
      schedulePush();
    } catch (err) {
      // The statistics DB can be closed mid-write on app/tab teardown
      // ("database ... not loaded", Sentry READEST-6). Best-effort: log and
      // never reject, so the fire-and-forget dispatch sites stay safe.
      console.warn('[stats] failed to persist reading events:', err);
    }
  };

  const armIdle = () => {
    if (idleRef.current) clearTimeout(idleRef.current);
    // The speed tracker keeps timing: it judges a long page by its pace.
    idleRef.current = setTimeout(
      () => void persist(coreRef.current.onIdle(nowSec())),
      DEFAULT_STATS_TRACKING_CONFIG.idleTimeoutSeconds * 1000,
    );
  };

  const openPageAt = (info: { current?: number; total: number } | undefined) => {
    if (!info) return;
    void persist(coreRef.current.onPage((info.current ?? 0) + 1, info.total || 1, nowSec()));
    armIdle();
  };

  const trackSpeed = (position: BookProgress | null) => {
    if (!bookMd5 || document.visibilityState === 'hidden') return;
    const scrolled = !!useReaderStore.getState().getViewSettings(bookKey)?.scrolled;
    const sample = speedTracker.onPosition(position, Date.now(), scrolled, bookLanguage);
    if (sample) speedRef.current.push(sample);
    // With the focus in the page, leaving the app blurs only the page's window.
    const pageWindow = position?.range?.startContainer.ownerDocument?.defaultView;
    pageWindow?.addEventListener('blur', onWindowBlur);
  };

  // Page changes drive the tracker. Speed first: a page turn ends the sample
  // and saves the page, which carries it.
  useEffect(() => {
    if (ttsPlayingRef.current || rsvpOpenRef.current) return;
    trackSpeed(progress);
    openPageAt(progress?.pageinfo);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [progress?.pageinfo]);

  useEffect(() => {
    // An RSVP page read is a speed sample: the words shown on it, over the time
    // from its first word to the next page's, pauses included. On the page RSVP
    // closes on, it ends at the last word, so a pause before closing is left out.
    const finishRsvpPage = (closing = false) => {
      const rsvp = rsvpPageRef.current;
      rsvpPageRef.current = null;
      if (!rsvp) return;
      const { unit, count } = countReadingUnits(rsvp.texts.join(' '), bookLanguage);
      const sample = {
        unit,
        count,
        startTimeMs: rsvp.startMs,
        durationMs: (closing ? rsvp.lastMs : Date.now()) - rsvp.startMs,
      };
      if (!isReadingPace(sample)) return;
      speedRef.current.push({ ...sample, lang: guessSpeedLanguage(unit, bookLanguage) });
    };
    const onRsvpPosition = (event: Event) => {
      const detail = (event as CustomEvent).detail as RsvpPositionDetail;
      if (detail.bookKey !== bookKey) return;
      const { fraction, word = '', text = '' } = detail;
      const open = fraction !== undefined;
      if (open !== rsvpOpenRef.current) {
        rsvpOpenRef.current = open;
        speedTracker.reset();
        if (!open) {
          // Closed: back to the page on screen.
          finishRsvpPage(true);
          if (ttsPlayingRef.current) return;
          const position = getBookProgress(bookKey);
          openPageAt(position?.pageinfo);
          trackSpeed(position);
          return;
        }
      }
      const total = getBookProgress(bookKey)?.pageinfo?.total;
      if (!open || !total || ttsPlayingRef.current || document.visibilityState === 'hidden') {
        return;
      }
      const page = pageFromFraction(fraction, total);
      const now = nowSec();
      const rsvp = rsvpPageRef.current;
      if (rsvp?.page !== page) {
        finishRsvpPage();
        // The page's event starts at its first word, so the renewal below times
        // it, even when the page was already open before RSVP started on it.
        void persist(coreRef.current.onIdle(now));
        const startMs = Date.now();
        rsvpPageRef.current = {
          page,
          openedAt: now,
          startMs,
          lastMs: startMs,
          word,
          texts: [text],
        };
      } else {
        if (now - rsvp.openedAt >= RSVP_RENEW_AFTER_SEC) {
          void persist(coreRef.current.onIdle(now));
          rsvp.openedAt = now;
        }
        if (rsvp.word !== word) {
          rsvp.word = word;
          rsvp.lastMs = Date.now();
          rsvp.texts.push(text);
        }
      }
      // Opens the page, or keeps dwelling on it, and rearms the idle timeout:
      // a pause counts until it, as on a page that doesn't turn.
      openPageAt({ current: page - 1, total });
    };
    eventDispatcher.on('rsvp-position', onRsvpPosition);
    return () => eventDispatcher.off('rsvp-position', onRsvpPosition);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey, bookMd5]);

  // Hand the clock to TtsStatsRecorder while this book is read aloud, and take
  // it back afterwards. TTS turns pages to follow the narration, so without
  // this the same minutes would be recorded by both.
  useEffect(() => {
    const bookHash = getBookHashFromKey(bookKey);
    const onPlaybackState = (event: Event) => {
      const detail = (event as CustomEvent).detail as { bookKey?: string; state?: string };
      // Another book can be playing while this one is read manually.
      if (!detail?.bookKey || getBookHashFromKey(detail.bookKey) !== bookHash) return;
      const playing = detail.state === 'playing';
      if (playing === ttsPlayingRef.current) return;
      ttsPlayingRef.current = playing;
      if (playing) {
        if (idleRef.current) clearTimeout(idleRef.current);
        speedTracker.reset();
        rsvpPageRef.current = null;
        void persist(coreRef.current.onIdle(nowSec()));
      } else {
        const position = getBookProgress(bookKey);
        openPageAt(position?.pageinfo);
        trackSpeed(position);
      }
    };
    eventDispatcher.on('tts-playback-state', onPlaybackState);
    return () => eventDispatcher.off('tts-playback-state', onPlaybackState);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey]);

  // Tab/window visibility.
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'hidden') {
        if (idleRef.current) clearTimeout(idleRef.current);
        speedTracker.reset();
        rsvpPageRef.current = null;
        void persist(coreRef.current.onHide(nowSec()));
      } else if (!ttsPlayingRef.current && !rsvpOpenRef.current) {
        trackSpeed(getBookProgress(bookKey));
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookMd5]);

  useEffect(() => {
    window.addEventListener('blur', onWindowBlur);
    return () => window.removeEventListener('blur', onWindowBlur);
  }, [onWindowBlur]);

  // Book close (unmount).
  useEffect(() => {
    return () => {
      if (idleRef.current) clearTimeout(idleRef.current);
      if (pushTimerRef.current) clearTimeout(pushTimerRef.current);
      speedTracker.reset();
      runBestEffort(
        persist(coreRef.current.onClose(nowSec())).then(() => {
          if (dbRef.current) pushToAllTargets(dbRef.current, true);
          return undefined;
        }),
      );
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookMd5]);

  return null;
}
