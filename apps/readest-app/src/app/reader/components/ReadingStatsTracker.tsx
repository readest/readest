'use client';

import { useEffect, useRef, useState } from 'react';
import { getBookProgress, useBookProgress } from '@/store/readerProgressStore';
import { useReaderStore } from '@/store/readerStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { useEnv } from '@/context/EnvContext';
import { useAuth } from '@/context/AuthContext';
import { StatisticsDb } from '@/services/statistics/statisticsDb';
import { TrackerCore, type FlushedEvent } from '@/services/statistics/trackerCore';
import { guessSpeedLanguage, ReadingSpeedTracker } from '@/services/statistics/readingSpeed';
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

const RSVP_STATS_HEARTBEAT_MS = 30_000;
// Renew the page event before TrackerCore's maxEventSeconds cap can discard
// RSVP time, the same renewal the TTS recorder uses.
const RSVP_RENEW_AFTER_SEC = 60;
// One auto-advance step shows at most a chunk of words; a larger jump is a
// seek the manual-nav flag missed, not reading.
const RSVP_MAX_WORDS_PER_STEP = 5;

interface RsvpAdvance {
  currentIndex: number;
  totalWords: number;
  hasCJK: boolean;
  manualNav: boolean;
}

interface RsvpStatsSegment {
  startTimeMs: number;
  words: number;
  lastIndex: number;
  lastTotal: number;
  hasCJK: boolean;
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
  const rsvpPlayingRef = useRef(false);
  const rsvpActiveRef = useRef(false);
  const rsvpHeartbeatRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const rsvpDwellStartedAtRef = useRef(0);
  const rsvpSegmentRef = useRef<RsvpStatsSegment | null>(null);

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
  };

  const flushRsvpSegment = (nowMs: number) => {
    const segment = rsvpSegmentRef.current;
    rsvpSegmentRef.current = null;
    if (!segment || segment.words <= 0) return;
    const durationMs = nowMs - segment.startTimeMs;
    if (durationMs < DEFAULT_STATS_TRACKING_CONFIG.minEventSeconds * 1000) return;
    const unit = segment.hasCJK ? 'characters' : 'words';
    speedRef.current.push({
      unit,
      count: segment.words,
      startTimeMs: segment.startTimeMs,
      durationMs,
      lang: guessSpeedLanguage(unit, bookLanguage),
    });
  };

  const stopRsvpHeartbeat = () => {
    if (rsvpHeartbeatRef.current) clearInterval(rsvpHeartbeatRef.current);
    rsvpHeartbeatRef.current = null;
  };

  const rsvpTick = () => {
    if (!rsvpPlayingRef.current || ttsPlayingRef.current) return;
    const now = nowSec();
    if (now - rsvpDwellStartedAtRef.current < RSVP_RENEW_AFTER_SEC) return;
    // Renewal, as in TtsStatsRecorder: close the page event before the
    // maxEventSeconds cap discards RSVP time, then reopen the same page.
    // The segment sample rides the event being closed.
    const baseline = rsvpSegmentRef.current;
    flushRsvpSegment(Date.now());
    void persist(coreRef.current.onIdle(now));
    openPageAt(getBookProgress(bookKey)?.pageinfo);
    rsvpDwellStartedAtRef.current = now;
    if (baseline) {
      rsvpSegmentRef.current = { ...baseline, startTimeMs: Date.now(), words: 0 };
    }
  };

  const startRsvpSegment = (advance: RsvpAdvance) => {
    rsvpSegmentRef.current = {
      startTimeMs: Date.now(),
      words: 0,
      lastIndex: advance.currentIndex,
      lastTotal: advance.totalWords,
      hasCJK: advance.hasCJK,
    };
  };

  const countRsvpAdvance = (advance: RsvpAdvance) => {
    const segment = rsvpSegmentRef.current;
    if (!segment) return;
    segment.hasCJK = advance.hasCJK;
    if (advance.manualNav) {
      segment.lastIndex = advance.currentIndex;
      segment.lastTotal = advance.totalWords;
      return;
    }
    const delta =
      advance.currentIndex >= segment.lastIndex
        ? advance.currentIndex - segment.lastIndex
        : segment.lastTotal - segment.lastIndex + advance.currentIndex;
    segment.words += Math.min(Math.max(delta, 0), RSVP_MAX_WORDS_PER_STEP);
    segment.lastIndex = advance.currentIndex;
    segment.lastTotal = advance.totalWords;
  };

  // Page changes drive the tracker. Speed first: a page turn ends the sample
  // and saves the page, which carries it.
  useEffect(() => {
    if (ttsPlayingRef.current) return;
    // RSVP counts its own words; the range tracker would misread its
    // section turns. Page dwell still follows pageinfo.
    if (!rsvpPlayingRef.current) trackSpeed(progress);
    else rsvpDwellStartedAtRef.current = nowSec();
    openPageAt(progress?.pageinfo);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [progress?.pageinfo]);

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
        // TTS owns the clock from here; drop any RSVP segment mid-flight.
        rsvpPlayingRef.current = false;
        rsvpSegmentRef.current = null;
        stopRsvpHeartbeat();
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

  // Speed reading advances words inside a section without turning pages, so
  // pageinfo alone would bill at most one capped event and no speed sample.
  // RSVPControl reports its playback state; while it plays, this tracker
  // renews the page event on a heartbeat and counts the words shown. TTS
  // read-along drives RSVP externally, and TtsStatsRecorder owns that clock.
  useEffect(() => {
    const bookHash = getBookHashFromKey(bookKey);
    const onRsvpState = (event: Event) => {
      const detail = (event as CustomEvent).detail as
        | (Partial<RsvpAdvance> & { bookKey?: string; active?: boolean; playing?: boolean })
        | undefined;
      if (!detail?.bookKey || getBookHashFromKey(detail.bookKey) !== bookHash) return;
      if (ttsPlayingRef.current) return;
      const advance: RsvpAdvance = {
        currentIndex: detail.currentIndex ?? 0,
        totalWords: detail.totalWords ?? 0,
        hasCJK: !!detail.hasCJK,
        manualNav: !!detail.manualNav,
      };
      if (detail.active && detail.playing) {
        rsvpActiveRef.current = true;
        if (!rsvpPlayingRef.current) {
          rsvpPlayingRef.current = true;
          rsvpDwellStartedAtRef.current = nowSec();
          startRsvpSegment(advance);
          rsvpHeartbeatRef.current ??= setInterval(rsvpTick, RSVP_STATS_HEARTBEAT_MS);
        } else {
          countRsvpAdvance(advance);
        }
        return;
      }
      if (detail.active) {
        // Paused: the sample ends, but the page dwell runs on to the idle
        // timeout, as it does for a page left open mid-read.
        if (rsvpPlayingRef.current) {
          rsvpPlayingRef.current = false;
          stopRsvpHeartbeat();
          flushRsvpSegment(Date.now());
          armIdle();
        }
        return;
      }
      if (!rsvpActiveRef.current) return;
      rsvpActiveRef.current = false;
      rsvpPlayingRef.current = false;
      stopRsvpHeartbeat();
      flushRsvpSegment(Date.now());
      void persist(coreRef.current.onIdle(nowSec()));
      openPageAt(getBookProgress(bookKey)?.pageinfo);
    };
    eventDispatcher.on('rsvp-playback-state', onRsvpState);
    return () => eventDispatcher.off('rsvp-playback-state', onRsvpState);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey]);

  // Tab/window visibility.
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'hidden') {
        if (idleRef.current) clearTimeout(idleRef.current);
        speedTracker.reset();
        rsvpPlayingRef.current = false;
        stopRsvpHeartbeat();
        flushRsvpSegment(Date.now());
        void persist(coreRef.current.onHide(nowSec()));
      } else if (!ttsPlayingRef.current) {
        trackSpeed(getBookProgress(bookKey));
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookMd5]);

  // Book close (unmount).
  useEffect(() => {
    return () => {
      if (idleRef.current) clearTimeout(idleRef.current);
      if (pushTimerRef.current) clearTimeout(pushTimerRef.current);
      stopRsvpHeartbeat();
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
