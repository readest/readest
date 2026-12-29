import clsx from 'clsx';
import { type ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  MdAlarm,
  MdArrowBackIosNew,
  MdCheck,
  MdClose,
  MdKeyboardArrowLeft,
  MdKeyboardArrowRight,
  MdKeyboardDoubleArrowLeft,
  MdKeyboardDoubleArrowRight,
  MdMenuBook,
  MdOutlinePause,
  MdPlayArrow,
  MdOutlineFileDownload,
  MdChevronRight,
  MdSearch,
  MdSkipNext,
  MdSkipPrevious,
  MdTextDecrease,
  MdTextIncrease,
} from 'react-icons/md';
import { PiPencilSimpleLine } from 'react-icons/pi';
import { RiForward30Line, RiReplay15Line, RiVoiceAiFill } from 'react-icons/ri';
import { TbArrowBarToRight } from 'react-icons/tb';
import { BookCoverImage } from '@/components/BookCoverImage';
import { useAppRouter } from '@/hooks/useAppRouter';
import { TTSVoice, TTSVoicesGroup } from '@/services/tts';
import { assignVoices, withGenders } from '@/services/tts/assignVoices';
import type { Speech } from '@/services/tts/roleVoices';
import { pickSpeaker } from '@/services/tts/speakerStore';
import { MEDIA_OVERLAY_VOICE_ID } from '@/services/tts/mediaOverlay';
import type { TTSLoopState } from '@/services/tts/TTSController';
import { saveSysSettings, saveViewSettings } from '@/helpers/settings';
import { useEnv } from '@/context/EnvContext';
import { useAuth } from '@/context/AuthContext';
import { useReaderStore } from '@/store/readerStore';
import { useBookProgress } from '@/store/readerProgressStore';
import { useBookData } from '@/store/bookDataStore';
import { useSettingsStore } from '@/store/settingsStore';
import { TranslationFunc, useTranslation } from '@/hooks/useTranslation';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { useQuotaStats } from '@/hooks/useQuotaStats';
import { isTTSCacheAllowed } from '@/utils/access';
import { navigateToLogin, navigateToProfile } from '@/utils/nav';
import { eventDispatcher } from '@/utils/event';
import { formatPlaybackTime } from '@/utils/time';
import { useVoicePreview } from '@/hooks/useVoicePreview';
import { getBookProgress } from '@/store/readerProgressStore';
import { MULTILINGUAL_LANG, type TTSCharacter, type TTSRoles } from '@/services/tts/types';
import { getPagePreviewText, getSampleText } from '@/services/tts/voicePreviewText';
import Dialog from '@/components/Dialog';
import {
  BoxedList,
  NavigationRow,
  SettingLabel,
  SettingsInput,
  SettingsRow,
  SettingsSelect,
} from '@/components/settings/primitives';
import { Toggle } from '@/components/primitives/toggle';
import SubPageHeader from '@/components/settings/SubPageHeader';
import VoiceList, { getVoiceLanguageName } from '@/components/tts/VoiceList';
import { TTSUtils } from '@/services/tts/TTSUtils';
import { countBookMentions } from '@/services/xray/xrayService';
import { getBookLanguages } from '@/utils/book';
import { isSameLang, speechLangCode } from '@/utils/lang';
import { uniqueId } from '@/utils/misc';
import { PageInfo } from '@/types/book';
import { TTSPlaybackInfo } from './usePlaybackInfo';
import { useCountdownLabel } from './useCountdownLabel';
import TTSScrubber from './TTSScrubber';
import TTSLyricsView from './TTSLyricsView';
import BufferingRing from './BufferingRing';
import { TTSLyrics, useTTSLyrics } from './useTTSLyrics';
import { usePlayerResize } from './usePlayerResize';
import SpeedRuler, { formatRate } from './SpeedRuler';
import TTSChaptersView from './TTSChaptersView';
import { TTSRolesView, TTSRoleView } from './TTSRolesView';
import type { SpeakerSearch } from './useSpeakerSearch';
import { saveTTSRoles } from './saveTTSRoles';
import { findInXRay, useXRayCharacters } from './useXRayCharacters';
import { TTS_STOP_AT_CHAPTER_END } from '@/services/tts/TTSSessionManager';
import type { UseTTSDownloadsResult } from '@/app/reader/hooks/useTTSDownloads';

type SheetView = 'main' | 'speed' | 'voice' | 'timer' | 'chapters' | 'roles' | 'role';

// One section of the voice list: an engine, or one custom service / system
// engine within it (those share an engine id). Mirrors the Settings voice
// library so this picker narrows the very same groups that one does.
const sectionKey = (group: TTSVoicesGroup) => `${group.engine}/${group.id}`;

// Exported so the audiobook player route (src/app/player/components/PlayerView.tsx)
// can reuse the same sleep-timer preset list instead of duplicating it.
export const getTTSTimeoutOptions = (_: TranslationFunc) => {
  return [
    { label: _('No Timeout'), value: 0 },
    { label: _('End of Chapter'), value: TTS_STOP_AT_CHAPTER_END },
    { label: _('{{value}} minute', { value: 1 }), value: 60 },
    { label: _('{{value}} minutes', { value: 3 }), value: 180 },
    { label: _('{{value}} minutes', { value: 5 }), value: 300 },
    { label: _('{{value}} minutes', { value: 10 }), value: 600 },
    { label: _('{{value}} minutes', { value: 20 }), value: 1200 },
    { label: _('{{value}} minutes', { value: 30 }), value: 1800 },
    { label: _('{{value}} minutes', { value: 45 }), value: 2700 },
    { label: _('{{value}} hour', { value: 1 }), value: 3600 },
    { label: _('{{value}} hours', { value: 2 }), value: 7200 },
    { label: _('{{value}} hours', { value: 3 }), value: 10800 },
    { label: _('{{value}} hours', { value: 4 }), value: 14400 },
    { label: _('{{value}} hours', { value: 6 }), value: 21600 },
    { label: _('{{value}} hours', { value: 8 }), value: 28800 },
  ];
};

type TTSPlayerSheetProps = {
  bookKey: string;
  isOpen: boolean;
  ttsLang: string;
  isPlaying: boolean;
  hasTimeline: boolean;
  // Paired audiobook: the transport skips 30s forward / 15s back through the
  // recording and moves by audiobook chapter instead of by sentence and
  // paragraph.
  audioTransport: boolean;
  // A PDF: the large step moves by page.
  stepsByPage?: boolean;
  timeoutOption: number;
  timeoutTimestamp: number;
  chapterRemainingSec: number | null;
  onClose: () => void;
  onTogglePlay: () => void;
  onBackward: (byMark: boolean) => void;
  onForward: (byMark: boolean) => void;
  onHighlight?: () => void;
  loopState: TTSLoopState;
  onToggleLoop: () => void;
  onGetLyricLoopRange: () => { start: number; end: number } | null;
  onSetRate: (rate: number) => void;
  // The TTS clients finished initializing: until then there are no voices.
  clientsReady: boolean;
  // `readingEngine`: only the voices of the engine reading now.
  onGetVoices: (lang: string, readingEngine?: boolean) => Promise<TTSVoicesGroup[]>;
  // `resume`: start reading again with the voice (a preview stopped reading).
  onSetVoice: (voice: string, lang: string, resume?: boolean) => void;
  onGetVoiceId: () => string;
  // The voice the engine reads with, once it has resolved one.
  voiceId: string;
  onSelectTimeout: (bookKey: string, value: number) => void;
  onSeek: (seconds: number) => Promise<void>;
  onSeekRelative: (seconds: number) => Promise<void>;
  onSeekPreview: (seconds: number) => void;
  onGetPlaybackInfo: () => TTSPlaybackInfo | null;
  // Lyric view (#5755). Present only when the engine aligns audio to the text;
  // supportsLyrics false keeps the cover player.
  supportsLyrics: boolean;
  supportsNarrationTimeSkip: boolean;
  // Seconds the outer buttons skip in recorded narration, replacing the
  // paragraph steps; undefined keeps the paragraph steps.
  skipInterval?: number;
  // Playing, but nothing audible yet — the transport button wears a ring.
  buffering: boolean;
  onGetLyrics: () => Promise<TTSLyrics | null>;
  onGetActiveIndex: () => number;
  onGetLyricPage: (index: number) => Promise<PageInfo | null>;
  onPlayFromLyric: (index: number) => Promise<void>;
  downloads: UseTTSDownloadsResult;
  activeSectionIndex: number | null;
  speakerSearch?: SpeakerSearch;
  /** Changes when other devices' answers to who speaks came in. */
  speakersVersion?: number;
};

// Lyric line sizes (px) the A−/A+ buttons step through; 14 is the old text-sm.
const LYRIC_FONT_SIZES = [12, 14, 16, 18, 20, 24, 28, 32, 38];
const DEFAULT_LYRIC_FONT_SIZE = 14;
const LYRIC_FONT_SIZE_KEY = 'ttsLyricsFontSize';

// Full player sheet: cover, chapter, scrubber, transport, and one compact
// row of speed / voice / sleep-timer buttons that drill into in-sheet
// sub-views (dropdowns clip inside the dialog's scroll container).
const TTSPlayerSheet = ({
  bookKey,
  isOpen,
  ttsLang,
  isPlaying,
  hasTimeline,
  audioTransport,
  stepsByPage,
  timeoutOption,
  timeoutTimestamp,
  chapterRemainingSec,
  onClose,
  onTogglePlay,
  onBackward,
  onForward,
  onHighlight,
  loopState,
  onToggleLoop,
  onGetLyricLoopRange,
  onSetRate,
  clientsReady,
  onGetVoices,
  onSetVoice,
  onGetVoiceId,
  voiceId,
  onSelectTimeout,
  onSeek,
  onSeekRelative,
  onSeekPreview,
  onGetPlaybackInfo,
  supportsLyrics,
  supportsNarrationTimeSkip,
  skipInterval,
  buffering,
  onGetLyrics,
  onGetActiveIndex,
  onGetLyricPage,
  onPlayFromLyric,
  downloads,
  activeSectionIndex,
  speakerSearch,
  speakersVersion,
}: TTSPlayerSheetProps) => {
  const _ = useTranslation();
  const router = useAppRouter();
  const { envConfig, appService } = useEnv();
  const { user } = useAuth();
  const { getViewSettings, setViewSettings } = useReaderStore();
  const progress = useBookProgress(bookKey);
  const viewSettings = getViewSettings(bookKey);
  const hideTextAhead = viewSettings?.ttsHideTextAhead ?? false;

  // Offline audio (pre-downloading Read Aloud audio per chapter) is a premium
  // feature: any paid plan can use it; free / signed-out users see the row with
  // a Premium badge that routes to the upgrade page instead of the per-chapter
  // download controls. Mirrors the cloud-sync paywall in IntegrationsPanel.
  const { userProfilePlan, customizationPurchased } = useQuotaStats();
  const isDownloadPremium = isTTSCacheAllowed(userProfilePlan ?? 'free', customizationPurchased);
  // Only badge users who can't use it yet: signed out (known at once), or a
  // resolved plan without the feature. Suppress it while a signed-in user's
  // plan is still loading so it never flashes at an entitled user.
  const premiumBadge =
    !user || (userProfilePlan !== undefined && !isDownloadPremium) ? _('Premium') : undefined;

  const [view, setView] = useState<SheetView>('main');
  const [voiceGroups, setVoiceGroups] = useState<TTSVoicesGroup[]>([]);
  // They are only those of the engine reading now, which a character can have.
  const [hasRoleVoices, setHasRoleVoices] = useState(false);
  // The voice view's engine ('' for all of them) and filter text.
  const [voiceSection, setVoiceSection] = useState('');
  // Another language of a bilingual book, whose default voice is being chosen
  // ('' for the language being read).
  const [voiceLanguage, setVoiceLanguage] = useState('');
  const [voiceQuery, setVoiceQuery] = useState('');
  // The character being edited, or whose voice is being chosen; '' in the list
  // of them, null outside it.
  const [roleId, setRoleId] = useState<string | null>(null);
  const addedRoleId = useRef<string>(undefined);
  const [rate, setRate] = useState(viewSettings?.ttsRate ?? 1.0);
  const [selectedVoice, setSelectedVoice] = useState('');
  // Previews read the page being read aloud, else a sample in the voice's
  // language; one stops reading first, and picking a voice then resumes it.
  const voicePreview = useVoicePreview((voice) => {
    // The page is in the language being read.
    const pageText = voiceLanguage
      ? null
      : getPagePreviewText(getBookProgress(bookKey)?.range, ttsLang);
    if (pageText) return { text: pageText, lang: ttsLang };
    const lang = voice.lang === MULTILINGUAL_LANG ? voiceLanguage || ttsLang : voice.lang;
    return { text: getSampleText(lang), lang };
  });
  const timerLabel = useCountdownLabel(timeoutTimestamp);
  const iconSize18 = useResponsiveSize(18);
  const iconSize24 = useResponsiveSize(24);
  const iconSize28 = useResponsiveSize(28);
  const iconSize32 = useResponsiveSize(32);

  const book = useBookData(bookKey)?.book;
  const voiceLanguages = useMemo(() => {
    const languages = getBookLanguages(book).filter((lang) => !isSameLang(lang, ttsLang));
    return languages.length ? [ttsLang, ...languages] : [];
  }, [book, ttsLang]);
  const sectionLabel = useMemo(() => {
    if (activeSectionIndex === null || activeSectionIndex < 0) {
      return progress?.sectionLabel;
    }

    const chapter = downloads.chapters.find(
      ({ startSection, endSection }) =>
        Number.isInteger(startSection) &&
        Number.isInteger(endSection) &&
        startSection >= 0 &&
        endSection > startSection &&
        activeSectionIndex >= startSection &&
        activeSectionIndex < endSection,
    );
    const chapterLabel = chapter?.label.trim();
    return chapterLabel || _('Section {{index}}', { index: activeSectionIndex + 1 });
  }, [_, activeSectionIndex, downloads.chapters, progress?.sectionLabel]);
  const isEink = viewSettings?.isEink ?? false;
  const pauseAfterSentence = viewSettings?.ttsPauseAfterSentence ?? false;
  const resize = usePlayerResize();
  // Storage is best-effort (it throws when the browser blocks it): the size
  // still works for this session, it just isn't remembered.
  const [lyricFontSize, setLyricFontSize] = useState(() => {
    try {
      const stored = Number(localStorage.getItem(LYRIC_FONT_SIZE_KEY));
      return LYRIC_FONT_SIZES.includes(stored) ? stored : DEFAULT_LYRIC_FONT_SIZE;
    } catch {
      return DEFAULT_LYRIC_FONT_SIZE;
    }
  });
  const stepLyricFontSize = (step: 1 | -1) => {
    const next = LYRIC_FONT_SIZES[LYRIC_FONT_SIZES.indexOf(lyricFontSize) + step];
    if (next === undefined) return;
    setLyricFontSize(next);
    try {
      localStorage.setItem(LYRIC_FONT_SIZE_KEY, String(next));
    } catch {}
  };

  const [speakerPicks, setSpeakerPicks] = useState(0);
  const lyrics = useTTSLyrics({
    bookKey,
    enabled: supportsLyrics && isOpen,
    // The characters, the reader's picks and what searches have found by now.
    speakersKey: JSON.stringify([
      viewSettings?.ttsRoles,
      speakerPicks,
      speakersVersion,
      speakerSearch?.chapter.status,
      speakerSearch?.book.status,
    ]),
    onGetLyrics,
    onGetActiveIndex,
  });
  const { sectionIndex: lyricSection } = lyrics;
  const handlePickSpeaker = useCallback(
    async ({ paragraph, quotes }: Speech, id: string) => {
      try {
        const bookHash = bookKey.split('-')[0]!;
        await pickSpeaker(appService!, bookHash, lyricSection!, paragraph, quotes, id);
        setSpeakerPicks((picks) => picks + 1);
      } catch (err) {
        eventDispatcher.dispatch('toast', {
          type: 'error',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [appService, bookKey, lyricSection],
  );
  // Committed up front on capability alone so the sheet does not flip layouts a
  // frame after opening; `unavailable` only pulls it back for the sections that
  // genuinely have no sheet to show (empty, or too long to render).
  const showLyrics = supportsLyrics && !lyrics.unavailable;
  // Re-read when the loop changes or the sheet moves to another section.
  const loopRange = useMemo(
    () => (loopState === 'off' ? null : onGetLyricLoopRange()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [loopState, lyrics.lines],
  );

  // Books with recorded narration expose it as a voice; while it is playing
  // there is nothing to pre-download, since the audio ships with the book.
  const hasNarrationVoice = voiceGroups.some((group) =>
    group.voices.some((voice) => voice.id === MEDIA_OVERLAY_VOICE_ID),
  );
  const isNarrating = selectedVoice === MEDIA_OVERLAY_VOICE_ID;
  const canCustomizeNarrationSkip = supportsNarrationTimeSkip && hasTimeline && !audioTransport;

  const saveSkipInterval = (input: HTMLInputElement) => {
    const current = useSettingsStore.getState().settings.ttsNarrationSkipSeconds;
    const value = input.valueAsNumber;
    if (input.validity.badInput || (input.value && (!Number.isSafeInteger(value) || value < 1))) {
      input.value = current?.toString() ?? '';
      return;
    }
    const next = input.value ? value : undefined;
    if (next !== current) void saveSysSettings(envConfig, 'ttsNarrationSkipSeconds', next);
  };

  // Fresh open: land on the main view with current rate/voice.
  useEffect(() => {
    if (!isOpen) return;
    setView('main');
    setRate(getViewSettings(bookKey)?.ttsRate ?? 1.0);
    setSelectedVoice(onGetVoiceId());
    setVoiceLanguage('');
    setRoleId(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  // Opened before the engine resolved its voice (on the first utterance, after
  // the clients are ready): pick it up then, without leaving the view the user
  // is on. A voice already shown stays.
  useEffect(() => {
    if (isOpen && voiceId) setSelectedVoice((prev) => prev || voiceId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceId]);

  // Another language, and a character, is read by the engine reading now:
  // offer its voices only.
  const engineOnly = !!voiceLanguage || roleId !== null;
  useEffect(() => {
    if (!isOpen) return;
    // A request superseded by a newer one (the clients became ready, the
    // language changed) must not overwrite its result.
    let current = true;
    setHasRoleVoices(false);
    const fetchVoices = async () => {
      const groups = await onGetVoices(voiceLanguage || ttsLang, engineOnly);
      if (!current) return;
      setVoiceGroups(groups);
      setHasRoleVoices(engineOnly);
    };
    fetchVoices();
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    // The engine can change with the voice, a while after it was picked.
  }, [isOpen, ttsLang, voiceLanguage, clientsReady, engineOnly, engineOnly && voiceId]);

  // The engine picker narrows the list to one section; the text filter (and
  // VoiceList's gender tabs) narrow it further. Same model as the Settings
  // voice library, so the two pages behave identically.
  const offeredGroups = roleId && !hasRoleVoices ? [] : voiceGroups;
  const activeSection = offeredGroups.some((group) => sectionKey(group) === voiceSection)
    ? voiceSection
    : '';
  const shownGroups = activeSection
    ? offeredGroups.filter((group) => sectionKey(group) === activeSection)
    : offeredGroups;
  const sections = [
    { value: '', label: _('All') },
    ...offeredGroups.map((group) => ({
      value: sectionKey(group),
      label: group.literalName ? group.name : _(group.name),
    })),
  ];

  const handleLanguageChange = (event: ChangeEvent<HTMLSelectElement>) => {
    voicePreview.stop();
    // No voice of the language left behind can be picked for the new one.
    setVoiceGroups([]);
    setVoiceLanguage(event.target.value === ttsLang ? '' : event.target.value);
  };

  const handleSectionChange = (event: ChangeEvent<HTMLSelectElement>) => {
    voicePreview.stop();
    setVoiceSection(event.target.value);
  };

  const handleSelectRate = (value: number) => {
    setRate(value);
    // The pauses are derived from the rate and persisted by onSetRate's handler
    // — every entry point that changes the rate has to re-derive them, so only
    // one of them may own it (#5750).
    onSetRate(value);

    const vs = getViewSettings(bookKey)!;
    vs.ttsRate = value;
    setViewSettings(bookKey, vs);
    // Read the store fresh at call time: a `settings` captured at render goes
    // stale if anything else persisted settings since this sheet mounted.
    const { settings, setSettings, saveSettings } = useSettingsStore.getState();
    settings.globalViewSettings.ttsRate = value;
    setSettings(settings);
    saveSettings(envConfig, settings);
  };

  // A preview plays only while the voice list is up.
  const { stop: stopPreview, clearPausedReading } = voicePreview;
  useEffect(() => {
    if (!isOpen || view !== 'voice') stopPreview();
  }, [isOpen, view, stopPreview]);
  useEffect(() => {
    if (isPlaying) clearPausedReading();
  }, [isPlaying, clearPausedReading]);

  const roles: TTSRoles = viewSettings?.ttsRoles ?? { enabled: false, characters: [] };
  const roleLang = speechLangCode(voiceLanguage || ttsLang);
  const xray = useXRayCharacters(bookKey, view === 'roles', roles.characters);
  const [genderSearch, setGenderSearch] = useState<AbortController>();
  const savedRole = roles.characters.find(({ id }) => id === roleId);
  // A new character is saved once it has a name.
  const role = roleId ? (savedRole ?? { id: roleId, name: '', aliases: [], voices: {} }) : null;
  const saveRoles = (next: TTSRoles) => void saveTTSRoles(envConfig, bookKey, next);
  const saveRole = (character: TTSCharacter) => {
    // Removed on another device while it was open here.
    if (!savedRole && character.id !== addedRoleId.current) return;
    addedRoleId.current = undefined;
    saveRoles(
      savedRole
        ? { ...roles, characters: roles.characters.map((c) => (c === savedRole ? character : c)) }
        : {
            // The first one turns it on.
            enabled: roles.enabled || !roles.characters.length,
            characters: [...roles.characters, character],
          },
    );
  };
  const handleSelectRoleVoice = (voice?: string) => {
    if (!role) return;
    const { [roleLang]: _previous, ...voices } = role.voices;
    const { [roleLang]: _given, ...assigned } = role.assigned ?? {};
    saveRole({
      ...role,
      voices: voice ? { ...voices, [roleLang]: voice } : voices,
      ...(role.assigned && { assigned }),
    });
    voicePreview.stop();
    if (!isPlaying && voicePreview.pausedReading) onTogglePlay();
    setView('role');
  };

  const assigned =
    view === 'roles' && hasRoleVoices
      ? assignVoices(roles.characters, roleLang, voiceGroups, [
          selectedVoice,
          voiceId,
          TTSUtils.getDefaultVoice(roleLang)?.voiceId,
        ])
      : roles.characters;

  // Gives those `isMeant` a voice, once the voices are loaded.
  const giveVoices = async (
    genderOf: (character: TTSCharacter) => 'female' | 'male' | undefined,
    isMeant: (character: TTSCharacter) => boolean,
  ) => {
    const cast = getViewSettings(bookKey)?.ttsRoles?.characters ?? [];
    const [groups, mentions] = await Promise.all([
      onGetVoices(voiceLanguage || ttsLang, true),
      // Who speaks most is hardly ever someone else.
      countBookMentions(bookKey, cast).catch((err) => {
        console.warn('[TTS] could not count the mentions', err);
        return undefined;
      }),
    ]);
    // As it all is now: the reader can change it while this waits.
    const { ttsRoles: now, ttsVoice } = getViewSettings(bookKey) ?? {};
    if (!now) return;
    const genders = new Map(
      now.characters.flatMap((character) => {
        const gender = genderOf(character);
        return gender ? [[character.id, gender] as const] : [];
      }),
    );
    const characters = assignVoices(
      withGenders(now.characters, genders),
      roleLang,
      groups,
      // One just picked for reading takes a while to be the one it reads with.
      [ttsVoice, onGetVoiceId(), TTSUtils.getDefaultVoice(roleLang)?.voiceId],
      isMeant,
      mentions,
    );
    if (characters !== now.characters) saveRoles({ ...now, characters });
  };

  // Whose voice is as it was: choosing one, or Default, replaces `voices`.
  const untouchedOf =
    (characters: TTSCharacter[]) =>
    ({ voices }: TTSCharacter) =>
      characters.some((each) => each.voices === voices);

  // The same with the genders of `characters`, from the X-Ray or else its AI.
  const findGendersAndGive = async (
    characters: TTSCharacter[],
    isMeant: (character: TTSCharacter, skipped: boolean) => boolean,
  ) => {
    const controller = new AbortController();
    const { signal } = controller;
    setGenderSearch(controller);
    try {
      const { askGenders } = await import('@/services/xray/genders');
      const known = await xray.reading.current;
      const people = characters.flatMap((character) => findInXRay(known, character) ?? []);
      const found = await askGenders(
        people.filter(({ gender }) => !gender),
        signal,
      );
      await giveVoices(
        (character) => {
          const person = findInXRay(known, character);
          return person && (person.gender ?? found.get(person.name));
        },
        (character) => isMeant(character, signal.aborted),
      );
    } finally {
      setGenderSearch(undefined);
    }
  };

  const assign = () => {
    const isUntouched = untouchedOf(roles.characters);
    const { known } = xray;
    const unknown = roles.characters.filter(
      (character) =>
        !character.gender &&
        !character.voices[roleLang] &&
        // Until the X-Ray is read it can know anyone.
        (!known || findInXRay(known, character)),
    );
    if (unknown.length) void findGendersAndGive(unknown, isUntouched);
    else void giveVoices(() => undefined, isUntouched);
  };

  const addFromXRay = async () => {
    const added = xray.missing.map(({ name, aliases, gender }): TTSCharacter => {
      return { id: uniqueId(), name, aliases, voices: {}, ...(gender && { gender }) };
    });
    saveRoles({
      enabled: roles.enabled || !roles.characters.length,
      characters: [...roles.characters, ...added],
    });
    const isUntouched = untouchedOf(added);
    // Each a voice of their gender: one that may not suit them waits for Assign, or Skip.
    if (added.some(({ gender }) => !gender)) {
      await findGendersAndGive(
        added,
        (each, skipped) => (skipped || !!each.gender) && isUntouched(each),
      );
    } else await giveVoices(() => undefined, isUntouched);
  };

  const openVoices = () => {
    // Like the voice library, every visit starts on all engines, unfiltered.
    setVoiceSection('');
    setVoiceQuery('');
    setView('voice');
  };

  // The list is about the language being read.
  const openRoles = () => {
    setRoleId('');
    setVoiceLanguage('');
    setView('roles');
  };

  const handleBack = () => {
    if (view === 'role') {
      openRoles();
    } else if (view === 'roles') {
      setRoleId(null);
      setView('voice');
    } else {
      setView(role ? 'role' : 'main');
    }
  };

  const handleSelectVoice = (group: TTSVoicesGroup, voice: string, lang: string) => {
    // That language's default voice: the engine reading now speaks its coming
    // paragraphs with it, after any it has already prepared, and the sentence
    // being read keeps its voice.
    if (voiceLanguage) {
      TTSUtils.setDefaultVoice(group.engine ?? '', voiceLanguage, voice);
      voicePreview.stop();
      if (!isPlaying && voicePreview.pausedReading) onTogglePlay();
      setView('main');
      return;
    }
    onSetVoice(voice, lang, voicePreview.pausedReading);
    setSelectedVoice(voice);
    const vs = getViewSettings(bookKey)!;
    vs.ttsVoice = voice;
    // Remember per book whether the reader wants its own narrator or a
    // synthetic voice; ttsVoice alone can't say, since it inherits the global
    // default. Only written for books that offer narration at all.
    if (hasNarrationVoice) {
      vs.ttsUseNarration = voice === MEDIA_OVERLAY_VOICE_ID;
    }
    setViewSettings(bookKey, vs);
    setView('main');
  };

  const handleSelectTimeout = (value: number) => {
    onSelectTimeout(bookKey, value);
    setView('main');
  };

  // Entitled users drill into the per-chapter download view; everyone else is
  // routed to the upgrade page (or sign-in), the sheet closing first so the
  // navigation isn't hidden behind it.
  // Signed in, to the plans on the user page; signed out, to sign in first.
  const handleUpgrade = () => {
    onClose();
    if (user) navigateToProfile(router);
    else navigateToLogin(router);
  };

  const handleOpenDownloads = () => {
    if (isDownloadPremium) setView('chapters');
    else handleUpgrade();
  };

  const timeoutOptions = getTTSTimeoutOptions(_);
  // A name a user's own service gave is shown as is; built-in names are UI strings.
  const voiceName = (item: TTSVoice | TTSVoicesGroup) =>
    item.literalName ? item.name : _(item.name);
  const currentVoice = voiceGroups
    .flatMap((group) => group.voices)
    .find((voice) => voice.id === selectedVoice);
  // A voice of another engine isn't read with now.
  const roleVoiceName = (character: TTSCharacter) => {
    const voice = voiceGroups
      .flatMap((group) => group.voices)
      .find(({ id }) => id === character.voices[roleLang]);
    return voice ? voiceName(voice) : _('Default');
  };
  // Armed timer shows its live countdown on the button; the chapter-end mode
  // has no countdown so it just names itself; otherwise the button falls
  // back to naming the feature (the alarm icon already carries the
  // affordance).
  const timerCaption =
    timeoutOption === TTS_STOP_AT_CHAPTER_END
      ? _('End of Chapter')
      : timeoutOption > 0 && timerLabel
        ? timerLabel
        : _('Sleep Timer');

  // The main view carries no header label (the content speaks for itself and
  // vertical space is tight); sub-views keep the back button and their title.
  // Desktop hides the drag handle and has no swipe-to-dismiss, so the main
  // view floats the standard dialog close pill over its top-right corner.
  // Transport labels by step size: sentence and paragraph for speech, time
  // skip and audiobook chapter for a paired recording, page for a PDF.
  const prevLargeLabel = skipInterval
    ? _('Back {{count}} Seconds', { count: skipInterval })
    : audioTransport
      ? _('Previous Chapter')
      : stepsByPage
        ? _('Previous Page')
        : _('Previous Paragraph');
  const prevSmallLabel = audioTransport ? _('Back 15 Seconds') : _('Previous Sentence');
  const nextSmallLabel = audioTransport ? _('Forward 30 Seconds') : _('Next Sentence');
  const nextLargeLabel = skipInterval
    ? _('Forward {{count}} Seconds', { count: skipInterval })
    : audioTransport
      ? _('Next Chapter')
      : stepsByPage
        ? _('Next Page')
        : _('Next Paragraph');
  const loopLabel =
    loopState === 'off'
      ? _('Set Repeat Start (A)')
      : loopState === 'a'
        ? _('Set Repeat End (B)')
        : _('Clear A-B Repeat');
  const arrowButtonClass = '@max-[360px]:p-1.5 rounded-full p-2';
  const modeButtonClass = (active: boolean) =>
    clsx(
      'flex h-9 min-w-9 items-center justify-center rounded-full px-1.5',
      active ? 'bg-base-300 eink-bordered' : 'text-base-content/60',
    );

  const roleName = role?.name || _('Add Character');
  const viewTitle =
    view === 'speed'
      ? _('Speed')
      : view === 'voice'
        ? _('Select Voice')
        : view === 'roles'
          ? _('Multi-role Narration')
          : view === 'role'
            ? roleName
            : view === 'chapters'
              ? _('Offline Audio')
              : _('Set Timeout');
  // The screen handleBack goes to.
  const parentTitle =
    view === 'role'
      ? _('Multi-role Narration')
      : view === 'roles'
        ? _('Select Voice')
        : role
          ? roleName
          : _('Read Aloud');

  const header =
    view === 'main' ? (
      <button
        type='button'
        aria-label={_('Close')}
        onClick={onClose}
        className='bg-base-300/65 eink:bg-transparent btn btn-ghost btn-circle absolute end-3 top-1 z-10 hidden h-6 min-h-6 w-6 focus:outline-hidden sm:flex'
      >
        <svg xmlns='http://www.w3.org/2000/svg' width='1em' height='1em' viewBox='0 0 24 24'>
          <path
            fill='currentColor'
            d='M19 6.41L17.59 5L12 10.59L6.41 5L5 6.41L10.59 12L5 17.59L6.41 19L12 13.41L17.59 19L19 17.59L13.41 12z'
          />
        </svg>
      </button>
    ) : (
      <>
        {/* Like every sheet, only full height shows the back chevron (#8643);
            resting short, the parent's name goes back, as in Settings. */}
        <div className='w-full group-data-[full-height=true]/sheet:hidden sm:hidden'>
          <SubPageHeader
            parentLabel={parentTitle}
            currentLabel={viewTitle}
            cutCurrentLabel={view === 'role'}
            parentIsContent={view === 'voice' && !!role}
            onBack={handleBack}
          />
        </div>
        <div className='relative hidden h-11 w-full items-center px-1 group-data-[full-height=true]/sheet:flex sm:flex'>
          <button
            type='button'
            aria-label={_('Go Back')}
            onClick={handleBack}
            className='btn btn-ghost btn-circle z-10 flex h-8 min-h-8 w-8 hover:bg-transparent focus:outline-hidden'
          >
            <MdArrowBackIosNew size={iconSize24 * 0.8} className='rtl:-scale-x-100' />
          </button>
          <div className='pointer-events-none absolute inset-0 flex items-center justify-center'>
            <span dir='auto' className='line-clamp-1 text-center font-bold'>
              {/* Without its parent, a choice of voice says whose. */}
              {role ? roleName : viewTitle}
            </span>
          </div>
        </div>
      </>
    );

  return (
    <Dialog
      id='tts_player_sheet'
      isOpen={isOpen}
      // The voice filter field must stay reachable while the software
      // keyboard is up on short mobile viewports.
      aboveKeyboard
      // The lyric sheet needs room to read as one: at the cover player's 0.65
      // it collapses to two or three visible lines.
      snapHeight={showLyrics ? 0.8 : 0.65}
      title={_('Read Aloud')}
      header={header}
      // The voice list keeps one height, so folding a group never resizes the
      // sheet; the other views fit their content. A size dragged out with the
      // corner grip (usePlayerResize) overrides both, up to the whole window.
      boxClassName={clsx(
        'sm:max-h-[min(var(--tts-player-h,85%),100%)]! sm:w-[var(--tts-player-w,420px)]! sm:min-w-0! sm:max-w-full!',
        ['voice', 'roles', 'role'].includes(view)
          ? 'sm:h-[var(--tts-player-h,85%)]!'
          : 'sm:h-[var(--tts-player-h,auto)]!',
      )}
      contentClassName='px-4! sm:px-4! mt-[-4px]'
      onClose={onClose}
      // Back steps out of an inner view before it closes the sheet.
      onBack={view === 'main' ? undefined : handleBack}
    >
      {view === 'main' && (
        // sm:pt-4 keeps the cover clear of the box's rounded top edge on
        // desktop, where the mobile drag handle (and its clearance) is
        // hidden; on mobile the handle already provides the gap.
        <div
          className={clsx(
            'flex w-full flex-col items-center gap-4 pb-4 sm:pt-4',
            // The lyric sheet is the one element here that can take whatever
            // height is left, so it claims it — and the transport below stays
            // put instead of being pushed into a scroll.
            showLyrics && (resize.sized ? 'h-full' : 'h-full sm:h-auto'),
          )}
        >
          {/* With lyrics the artwork steps aside into a thumbnail row so the
              transcript gets the vertical space; without them the cover keeps
              the full-width billing it has always had. */}
          <div
            className={clsx(
              'flex w-full min-w-0',
              showLyrics ? 'flex-row items-center gap-3' : 'flex-col items-center gap-4',
            )}
          >
            <BookCoverImage
              book={book}
              className={clsx(
                'not-eink:shadow-lg eink-bordered w-auto shrink-0 rounded-xl object-cover',
                showLyrics ? 'h-12' : 'h-32',
              )}
            >
              {/* A book with no cover (an imported TXT) keeps the cover's place. */}
              <div
                className={clsx(
                  'eink-bordered bg-base-200 text-base-content/40 flex aspect-[2/3] shrink-0 items-center justify-center rounded-xl',
                  showLyrics ? 'h-12' : 'h-32',
                )}
              >
                <MdMenuBook size={showLyrics ? iconSize18 : iconSize32} />
              </div>
            </BookCoverImage>
            <div
              className={clsx(
                'flex min-w-0 flex-col gap-0.5',
                showLyrics ? 'flex-1 items-start text-start' : 'w-full items-center text-center',
              )}
            >
              <span className='line-clamp-1 w-full font-semibold'>{book?.title ?? ''}</span>
              {sectionLabel && (
                <span className='text-base-content/70 line-clamp-1 w-full text-sm'>
                  {sectionLabel}
                </span>
              )}
            </div>
            {showLyrics && (
              // sm:me-8 clears the desktop close button in the box's top-end corner.
              <div className='flex shrink-0 items-center self-end sm:me-8'>
                {(
                  [
                    [-1, _('Decrease font size'), MdTextDecrease],
                    [1, _('Increase font size'), MdTextIncrease],
                  ] as const
                ).map(([step, label, Icon]) => (
                  <button
                    key={step}
                    type='button'
                    aria-label={label}
                    title={label}
                    disabled={
                      LYRIC_FONT_SIZES[LYRIC_FONT_SIZES.indexOf(lyricFontSize) + step] === undefined
                    }
                    onClick={() => stepLyricFontSize(step)}
                    className='text-base-content/70 hover:text-base-content disabled:text-base-content/25 flex items-end px-1.5 pt-2 leading-none'
                  >
                    <Icon size={iconSize18} />
                  </button>
                ))}
              </div>
            )}
          </div>
          {showLyrics && (
            <TTSLyricsView
              fill={resize.sized}
              fontSize={lyricFontSize}
              lines={lyrics.lines}
              speakers={lyrics.speakers}
              characters={roles.characters}
              onPickSpeaker={handlePickSpeaker}
              activeIndex={lyrics.activeIndex}
              loopRange={loopRange}
              buffering={buffering}
              isEink={isEink}
              onGetLyricPage={onGetLyricPage}
              onPlayFrom={onPlayFromLyric}
            />
          )}
          {hasTimeline ? (
            <TTSScrubber
              bookKey={bookKey}
              isEink={isEink}
              onSeek={onSeek}
              onSeekPreview={onSeekPreview}
              onGetPlaybackInfo={onGetPlaybackInfo}
            />
          ) : (
            chapterRemainingSec !== null && (
              <span className='text-base-content/70 text-xs'>
                {_('{{time}} left in chapter', { time: formatPlaybackTime(chapterRemainingSec) })}
              </span>
            )
          )}
          {/* With its two mode buttons the row needs about 355 px at phone icon
              sizes. A 360 px phone, or the desktop card dragged to its minimum,
              leaves it 328 px, so below 360 px the transport closes up instead
              of overhanging. The audiobook transport has room as it is. */}
          <div
            data-testid='tts-transport-row'
            dir='ltr'
            className={clsx(
              'flex w-full items-center justify-between',
              !audioTransport && '@container',
            )}
          >
            {/* Sentence-by-sentence and A-B repeat step by sentence, which a
                paired audiobook does not have. */}
            {!audioTransport && (
              <button
                type='button'
                className={modeButtonClass(pauseAfterSentence)}
                title={_('Pause After Each Sentence')}
                aria-label={_('Pause After Each Sentence')}
                aria-pressed={pauseAfterSentence}
                onClick={() =>
                  saveViewSettings(
                    envConfig,
                    bookKey,
                    'ttsPauseAfterSentence',
                    !pauseAfterSentence,
                    false,
                    false,
                  )
                }
              >
                <TbArrowBarToRight size={iconSize18} />
              </button>
            )}
            <div className='@max-[360px]:gap-0.5 flex flex-1 items-center justify-center gap-1'>
              <button
                type='button'
                className={arrowButtonClass}
                title={prevLargeLabel}
                aria-label={prevLargeLabel}
                onClick={() =>
                  skipInterval ? void onSeekRelative(-skipInterval) : onBackward(false)
                }
                disabled={!clientsReady}
              >
                {audioTransport ? (
                  <MdSkipPrevious size={iconSize24} />
                ) : skipInterval ? (
                  <span className='block max-w-10 truncate font-semibold tabular-nums'>
                    −{skipInterval}
                  </span>
                ) : (
                  <MdKeyboardDoubleArrowLeft size={iconSize24} />
                )}
              </button>
              <button
                type='button'
                className={arrowButtonClass}
                title={prevSmallLabel}
                aria-label={prevSmallLabel}
                onClick={() => onBackward(true)}
                disabled={!clientsReady}
              >
                {audioTransport ? (
                  <RiReplay15Line size={iconSize24} />
                ) : (
                  <MdKeyboardArrowLeft size={iconSize28} />
                )}
              </button>
              <button
                type='button'
                className='btn btn-contrast btn-circle @max-[360px]:mx-1 relative mx-2 h-14 min-h-14 w-14'
                aria-label={isPlaying ? _('Pause') : _('Play')}
                aria-busy={buffering}
                onClick={onTogglePlay}
                disabled={!clientsReady}
              >
                {isPlaying ? (
                  <MdOutlinePause size={iconSize32} />
                ) : (
                  <MdPlayArrow size={iconSize32} />
                )}
                {/* Inside the button's edge, so it reads against the fill rather
                  than against whatever the sheet puts behind it. */}
                {buffering && <BufferingRing size={50} isEink={isEink} />}
              </button>
              <button
                type='button'
                className={arrowButtonClass}
                title={nextSmallLabel}
                aria-label={nextSmallLabel}
                onClick={() => onForward(true)}
                disabled={!clientsReady}
              >
                {audioTransport ? (
                  <RiForward30Line size={iconSize24} />
                ) : (
                  <MdKeyboardArrowRight size={iconSize28} />
                )}
              </button>
              <button
                type='button'
                className={arrowButtonClass}
                title={nextLargeLabel}
                aria-label={nextLargeLabel}
                onClick={() =>
                  skipInterval ? void onSeekRelative(skipInterval) : onForward(false)
                }
                disabled={!clientsReady}
              >
                {audioTransport ? (
                  <MdSkipNext size={iconSize24} />
                ) : skipInterval ? (
                  <span className='block max-w-10 truncate font-semibold tabular-nums'>
                    +{skipInterval}
                  </span>
                ) : (
                  <MdKeyboardDoubleArrowRight size={iconSize24} />
                )}
              </button>
            </div>
            {!audioTransport && (
              <button
                type='button'
                className={modeButtonClass(loopState !== 'off')}
                title={loopLabel}
                aria-label={loopLabel}
                onClick={onToggleLoop}
              >
                <span className='whitespace-nowrap text-sm font-semibold'>
                  A-<span className={clsx(loopState === 'a' && 'opacity-40')}>B</span>
                </span>
              </button>
            )}
          </div>
          <div className='flex w-full gap-2'>
            <button
              type='button'
              aria-label={_('Speed')}
              onClick={() => setView('speed')}
              className='not-eink:bg-base-200 eink-bordered flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl'
            >
              <span className='text-sm font-semibold tabular-nums'>{formatRate(rate)}</span>
              <span className='text-base-content/60 max-w-full truncate px-1 text-xs'>
                {_('Speed')}
              </span>
            </button>
            <button
              type='button'
              aria-label={_('Voice')}
              onClick={openVoices}
              className='not-eink:bg-base-200 eink-bordered flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl'
            >
              <RiVoiceAiFill size={iconSize18} />
              <span className='text-base-content/60 max-w-full truncate px-1 text-xs'>
                {currentVoice?.name ? voiceName(currentVoice) : _('Voice')}
              </span>
            </button>
            <button
              type='button'
              aria-label={_('Sleep Timer')}
              onClick={() => setView('timer')}
              className='not-eink:bg-base-200 eink-bordered flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl'
            >
              <MdAlarm size={iconSize18} />
              <span className='text-base-content/60 max-w-full truncate px-1 text-xs tabular-nums'>
                {timerCaption}
              </span>
            </button>
            {onHighlight && (
              <button
                type='button'
                aria-label={_('Highlight')}
                onClick={onHighlight}
                className='not-eink:bg-base-200 eink-bordered flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl'
              >
                <PiPencilSimpleLine size={iconSize18} />
                <span className='text-base-content/60 max-w-full truncate px-1 text-xs'>
                  {_('Highlight')}
                </span>
              </button>
            )}
          </div>
          {onHighlight && (
            <label className='not-eink:bg-base-200 eink-bordered flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl px-3 py-2.5'>
              <SettingLabel>{_('Hide Text Ahead of Highlight')}</SettingLabel>
              <Toggle
                className='shrink-0'
                checked={hideTextAhead}
                onChange={() =>
                  saveViewSettings(
                    envConfig,
                    bookKey,
                    'ttsHideTextAhead',
                    !hideTextAhead,
                    false,
                    false,
                  )
                }
              />
            </label>
          )}
          {!isNarrating && downloads.supported && downloads.chapters.length > 0 && (
            <button
              type='button'
              aria-label={_('Offline Audio')}
              onClick={handleOpenDownloads}
              className='not-eink:bg-base-200 eink-bordered flex w-full items-center gap-3 rounded-xl px-3 py-2.5'
            >
              <MdOutlineFileDownload size={iconSize24} className='shrink-0' />
              <div className='flex min-w-0 flex-1 flex-col items-start'>
                <span className='text-sm font-semibold'>{_('Offline Audio')}</span>
                <span className='text-base-content/60 line-clamp-1 text-start text-xs'>
                  {premiumBadge
                    ? _('Download chapters for offline playback')
                    : _('{{done}} of {{total}} downloaded', {
                        done: downloads.chapters.filter((c) => downloads.statusOf(c) === 'complete')
                          .length,
                        total: downloads.chapters.length,
                      })}
                </span>
              </div>
              {premiumBadge && (
                <span className='badge badge-sm badge-ghost shrink-0'>{premiumBadge}</span>
              )}
              <MdChevronRight size={iconSize24} className='shrink-0 rtl:-scale-x-100' />
            </button>
          )}
        </div>
      )}
      {view === 'chapters' && (
        <TTSChaptersView
          downloads={downloads}
          activeSectionIndex={activeSectionIndex}
          isEink={isEink}
        />
      )}
      {view === 'speed' && (
        <div className='flex w-full flex-col items-center gap-4 pb-4 pt-2'>
          <SpeedRuler rate={rate} onSelect={handleSelectRate} />
          {canCustomizeNarrationSkip && (
            // The hint goes under the card: a row description is clamped to
            // one line and cut it off on a phone.
            <BoxedList className='w-full' description={_('Leave blank to skip by paragraph.')}>
              <SettingsRow label={_('Skip Interval (Seconds)')}>
                <SettingsInput
                  type='number'
                  inputMode='numeric'
                  min={1}
                  step={1}
                  aria-label={_('Skip Interval (Seconds)')}
                  defaultValue={skipInterval ?? ''}
                  className='w-20'
                  onBlur={(event) => saveSkipInterval(event.currentTarget)}
                  // Capture phase: Dialog stops every keydown from bubbling
                  // past its box, so a bubbling Enter handler never runs.
                  onKeyDownCapture={(event) => {
                    if (event.key === 'Enter') event.currentTarget.blur();
                  }}
                />
              </SettingsRow>
            </BoxedList>
          )}
        </div>
      )}
      {view === 'voice' && (
        <div className='settings-content flex w-full flex-col gap-4 pb-4 pt-1'>
          {!role && !isNarrating && (
            <BoxedList>
              <NavigationRow
                title={_('Multi-role Narration')}
                status={
                  roles.enabled ? roles.characters.map(({ name }) => name).join(', ') : undefined
                }
                onClick={() => {
                  voicePreview.stop();
                  openRoles();
                }}
              />
            </BoxedList>
          )}
          <BoxedList>
            {role && (
              <button
                type='button'
                aria-pressed={!role.voices[roleLang]}
                onClick={() => handleSelectRoleVoice()}
                className='focus-visible:ring-base-content/15 flex min-h-14 w-full items-center justify-between gap-3 pe-4 text-start focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset'
              >
                <SettingLabel>{_('Default')}</SettingLabel>
                {!role.voices[roleLang] && <MdCheck className='h-5 w-5 shrink-0' />}
              </button>
            )}
            {voiceLanguages.length > 0 && (
              <SettingsRow label={_('Language')}>
                <SettingsSelect
                  value={voiceLanguage || ttsLang}
                  onChange={handleLanguageChange}
                  ariaLabel={_('Language')}
                  options={voiceLanguages.map((lang) => ({
                    value: lang,
                    label: getVoiceLanguageName(lang),
                  }))}
                />
              </SettingsRow>
            )}
            <SettingsRow label={_('Voice Engine')}>
              <SettingsSelect
                value={activeSection}
                onChange={handleSectionChange}
                ariaLabel={_('Voice Engine')}
                options={sections}
              />
            </SettingsRow>
          </BoxedList>
          <div className='eink-bordered bg-base-100 focus-within:ring-base-content/15 eink:focus-within:ring-base-content flex h-9 w-full items-center rounded-lg focus-within:ring-2'>
            <MdSearch className='text-base-content/50 ms-3 h-4 w-4 shrink-0' />
            <input
              type='text'
              value={voiceQuery}
              spellCheck={false}
              onChange={(event) => setVoiceQuery(event.target.value)}
              // Capture phase: the Dialog listens natively on the sheet
              // element itself, and its bubble handler runs before React's
              // root one — a bubble-phase stopPropagation here never fires
              // for the keys Dialog swallows (Esc dismisses the sheet).
              onKeyDownCapture={(event) => {
                event.stopPropagation();
                if (event.key === 'Escape') event.preventDefault();
              }}
              placeholder={_('Filter voices')}
              aria-label={_('Filter voices')}
              className='settings-content min-w-0 flex-1 bg-transparent px-2 focus:outline-hidden'
            />
            {voiceQuery && (
              <button
                type='button'
                onClick={() => setVoiceQuery('')}
                className='btn btn-ghost h-8 min-h-8 w-8 shrink-0 p-0'
                title={_('Clear')}
                aria-label={_('Clear')}
              >
                <MdClose className='text-base-content/60 h-4 w-4' />
              </button>
            )}
          </div>
          <VoiceList
            groups={shownGroups}
            query={voiceQuery}
            selected={
              role
                ? { voiceId: role.voices[roleLang] ?? '' }
                : voiceLanguage
                  ? (TTSUtils.getDefaultVoice(voiceLanguage) ?? { voiceId: '' })
                  : { voiceId: selectedVoice }
            }
            onSelect={(group, voice) =>
              role
                ? handleSelectRoleVoice(voice.id)
                : handleSelectVoice(group, voice.id, voice.lang)
            }
            onUpgrade={handleUpgrade}
            preview={voicePreview}
          />
        </div>
      )}
      {view === 'roles' && (
        <TTSRolesView
          roles={roles}
          voiceNameOf={roleVoiceName}
          onToggle={() => saveRoles({ ...roles, enabled: !roles.enabled })}
          onOpen={(id) => {
            setRoleId(id);
            setView('role');
          }}
          onAdd={() => {
            addedRoleId.current = uniqueId();
            setRoleId(addedRoleId.current);
            setView('role');
          }}
          onAddFromXRay={
            clientsReady && !genderSearch && xray.missing.length > 0 ? addFromXRay : undefined
          }
          onAssign={genderSearch || assigned !== roles.characters ? assign : undefined}
          onSkipGenders={genderSearch && (() => genderSearch.abort())}
          search={speakerSearch}
        />
      )}
      {view === 'role' && role && (
        <TTSRoleView
          key={role.id}
          character={role}
          voiceName={roleVoiceName(role)}
          onChange={saveRole}
          onPickVoice={openVoices}
          onDelete={
            savedRole &&
            (() => {
              saveRoles({
                ...roles,
                characters: roles.characters.filter((character) => character !== savedRole),
              });
              openRoles();
            })
          }
        />
      )}
      {view === 'timer' && (
        <div className='flex w-full flex-col pb-4'>
          {timeoutOptions.map((option) => (
            <button
              key={option.value}
              type='button'
              onClick={() => handleSelectTimeout(option.value)}
              className='flex w-full items-center gap-2 rounded-lg px-2 py-2 text-start'
            >
              <span className='flex h-6 w-6 items-center justify-center'>
                {timeoutOption === option.value && <MdCheck className='text-base-content' />}
              </span>
              <span className='text-base sm:text-sm'>{option.label}</span>
            </button>
          ))}
        </div>
      )}
      {/* Pointer-only affordance in the box's bottom-end corner (it is the
          containing block: the body wrapper is not positioned). */}
      <div
        {...resize.gripProps}
        data-tts-player-resize
        aria-hidden
        className='text-base-content/40 absolute bottom-1 end-1 z-20 hidden h-4 w-4 cursor-nwse-resize touch-none sm:block rtl:cursor-nesw-resize'
      >
        <svg viewBox='0 0 16 16' className='h-full w-full rtl:-scale-x-100'>
          <path
            d='M15 6 6 15M15 11l-4 4'
            stroke='currentColor'
            strokeWidth='1.5'
            strokeLinecap='round'
          />
        </svg>
      </div>
    </Dialog>
  );
};

export default TTSPlayerSheet;
