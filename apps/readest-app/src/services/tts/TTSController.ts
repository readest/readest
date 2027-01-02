import { FoliateView, ViewTTS } from '@/types/view';
import { AppService } from '@/types/system';
import type {
  PageInfo,
  PairedAudiobook,
  PairedAudiobookAbsSource,
  PairedAudiobookBookOrbitSource,
} from '@/types/book';
import { getDirection, SectionItem } from '@/libs/document';
import { convertFileSrc } from '@tauri-apps/api/core';
import { transformTTSSectionDocument } from './transformDoc';
import {
  filterSSMLWithLang,
  parseSSMLLang,
  parseSSMLMarks,
  truncateSSMLAfterMark,
  unescapeXMLText,
} from '@/utils/ssml';
import {
  applyRoleVoices,
  type Dialogue,
  readDialogue,
  type Speech,
  speechByMark,
} from './roleVoices';
import { type KnownSpeakers, loadSectionSpeakers } from './speakerStore';
import * as CFI from 'foliate-js/epubcfi.js';
import { startInNextText } from '@/utils/cfi';
import { Overlayer } from 'foliate-js/overlayer.js';
import { getRangeWritingMode, isVerticalWritingMode } from '@/app/reader/utils/annotatorUtil';
import { adjacentChunkAnchor } from 'foliate-js/section-chunks.js';
import { BREAK, isSpaceAtBreak } from 'foliate-js/line-breaks.js';
import {
  MULTILINGUAL_LANG,
  TTSGranularity,
  TTSHighlightGranularity,
  TTSHighlightOptions,
  TTSMark,
  TTSRoles,
  TTSVoice,
} from './types';
import { createTTSNodeFilter } from './nodeFilter';
import { segmentPassages } from './passages';
import { expandRangeOverRuby } from '@/utils/ruby';
import { applyAheadMask, clearAheadMask } from '@/utils/aheadMask';
import { getTextFromRange } from '@/utils/sel';
import { WebSpeechClient } from './WebSpeechClient';
import { NativeTTSClient } from './NativeTTSClient';
import { EdgeTTSClient } from './EdgeTTSClient';
import { BufferedTTSClient } from './BufferedTTSClient';
import { createBookTTSCacheStore } from './providers/bookCacheStore';
import { CachingProvider, type SectionMark } from './providers/cache';
import { ReadestVoiceProvider } from './providers/readest';
import { canHaveNeuTTS, createNeuTTSReadingProvider } from './providers/neutts';
import { OpenAICompatibleSpeechProvider } from './providers/openaiCompatible';
import type { CustomTTSService } from '@/types/customTTS';
import { getSignedInToken, isCustomTTSAllowed } from '@/utils/access';
import { SectionTimeline, TimelineSentence } from './SectionTimeline';
import { estimateSentenceSeconds, hydrateProvisionalDurations } from './ttsDuration';
import {
  DownloadableSentence,
  SectionEnumerator,
  SentencePart,
  TTSDownloader,
} from './TTSDownloader';
import { TTSUtils } from './TTSUtils';
import { TTSClient } from './TTSClient';
import { startAudioKeepAlive, stopAudioKeepAlive } from './WebAudioPlayer';
import { releaseUnblockAudio, unblockAudio } from './ttsMediaBridge';
import { getOSPlatform } from '@/utils/misc';
import { isValidLang, speechLangCode } from '@/utils/lang';
import { normalizeLyricText } from '@/utils/ttsLyrics';
import {
  computeWordOffsets,
  getTextSubRange,
  rangeTextExcludingInert,
  TTSWordOffset,
} from './wordHighlight';
import {
  audioType,
  findNarratedSection,
  hasEmbeddedNarration,
  loadMediaOverlaySection,
  MediaOverlayClient,
  MediaOverlaySection,
  MediaOverlayTTS,
  MEDIA_OVERLAY_VOICE_ID,
  type OverlayLocalTrack,
  type OverlayProblem,
  type OverlayRecording,
  paragraphRangeOf,
} from './mediaOverlay';
import {
  adjacentAudioChapter,
  findPairedAudiobookSection,
  loadPairedAudiobookSection,
  narratedAudioChapters,
  type NarratedAudioChapter,
} from './pairedAudiobook';
import { SKIP_BACKWARD_SEC, SKIP_FORWARD_SEC } from '@/services/playback/playbackSource';
import { pagePlacement, showsPagesAround, spanAlongScroll } from '@/app/reader/utils/followRange';
import { DEFAULT_PARAGRAPH_GAP_SEC } from './gap';
import {
  stripInlineReadingAnnotations,
  stripInlineReadingAnnotationsFromSSML,
} from './inlineAnnotations';

// App-wide monotonic sequence for 'tts-position' events. A fresh TTSController
// is constructed per `tts-speak`, so a per-instance counter would restart at 0
// and consumers (paragraph mode, RSVP) holding `lastSequenceSeen` from a prior
// session would drop the new session's early positions until they exceeded the
// old count. A module-level counter keeps the sequence strictly increasing
// across sessions.
let ttsPositionSequence = 0;

// Native TTS (Android System TTS / iOS) can report a terminal 'error' for an
// utterance it cannot synthesize offline — typically a specific unsupported
// character, hit characteristically on the first utterance after a chapter
// boundary even with a local/offline voice (online the engine often
// network-falls-back, which is why it only breaks offline). #speak only
// auto-advances on 'end', so without handling, a single such error dead-ends
// playback and wedges the controls in 'playing'. Re-speaking the same text
// would just fail again, so we skip the bad chunk and advance — bounding
// consecutive failures so a wholly-unusable engine still stops gracefully
// instead of silently racing to the end of the book. See #4613, #4408.
const TTS_NATIVE_SPEAK_MAX_CONSECUTIVE_ERRORS = 5;
// Windowed engines (TTSCapabilities.windowedPrefetch): preload upcoming
// paragraphs until about this much estimated audio, at most this many.
const PRELOAD_AHEAD_SEC = 180;
const PRELOAD_MAX_PARAGRAPHS = 40;
// Preload the next paragraphs this long after a paragraph starts at the latest.
const PRELOAD_NEXT_AFTER_MS = 500;
// A wait for first audio shorter than this is an engine's ordinary start (a
// system voice takes up to ~0.6 s for any utterance), not buffering (#8037).
const BUFFERING_SHOWN_AFTER_MS = 1000;
// How long a paused session keeps the audio keep-alive, as long as Media3
// keeps a paused player in the foreground.
const PAUSED_KEEP_ALIVE_MS = 10 * 60 * 1000;

// getSentences enumerates every segment; parseSSMLMarks drops the ones that
// carry no speech (punctuation- or symbol-only lines like "* * *", empty
// separators). A section manifest lists only the speakable ones, or a section
// with any such separator could never complete.
const isSpeakable = (text: string) => {
  const trimmed = text.trim();
  return trimmed.length > 0 && !/^[\p{P}\p{S}\s]+$/u.test(trimmed);
};

// A sentence's text as it is spoken where a <br> breaks it, with what `shown`
// makes of each Word Lens gloss in it.
const textWithGlosses = (range: Range, shown: (gloss: string) => string) => {
  const root = range.commonAncestorContainer;
  if (
    root.nodeType !== Node.ELEMENT_NODE ||
    !(root as Element).querySelector(`ruby.wl-gloss, ${BREAK}`)
  ) {
    return range.toString();
  }
  const fragment = range.cloneContents();
  for (const gloss of fragment.querySelectorAll('ruby.wl-gloss > rt')) {
    gloss.textContent = shown(gloss.textContent ?? '');
  }
  // A Unicode noncharacter, which no text can hold, stands for the breaks.
  for (const br of fragment.querySelectorAll(BREAK)) br.replaceWith('\uFDD1');
  return (fragment.textContent ?? '').replace(/\uFDD1+/g, (breaks, at: number, text: string) =>
    isSpaceAtBreak(text.slice(0, at), text.slice(at + breaks.length)) ? ' ' : '',
  );
};

// Without them: only the view holds glosses, and a download's copy of the
// section must give the same text.
const bookText = (range: Range) => textWithGlosses(range, () => '');

// Glosses in parentheses, which are no readings to skip: until those are out, a
// code point no text can hold (a Unicode noncharacter) stands for each.
const lyricText = (range: Range, skipReadings: boolean) => {
  const glosses: string[] = [];
  const text = textWithGlosses(range, (gloss) => {
    glosses.push(gloss);
    return '\uFDD0';
  });
  const read = skipReadings ? stripInlineReadingAnnotations(text) : text;
  return read.replaceAll('\uFDD0', () => ` (${glosses.shift()})`);
};

// A sentence in its section's cache manifest. Listening and a chapter
// download build it the same way, so they register the same manifest.
const manifestMark = (s: { blockIndex: number; markName: string; range: Range }): SectionMark => ({
  label: `${s.blockIndex}:${s.markName}`,
  text: bookText(s.range),
});

// The view and a download's copy of a section can differ in whitespace.
const normalizeSpace = (text: string) => text.replace(/\s+/g, ' ').trim();

const isSameRange = (a: Range, b: Range) =>
  a.startContainer.ownerDocument === b.startContainer.ownerDocument &&
  a.compareBoundaryPoints(Range.START_TO_START, b) === 0 &&
  a.compareBoundaryPoints(Range.END_TO_END, b) === 0;

// With these, a streamed audiobook can't be had from its server at all.
const SERVER_PROBLEMS: (OverlayProblem | null)[] = [
  'abs-removed',
  'abs-sign-in',
  'abs-unreachable',
  'bookorbit-sign-in',
  'bookorbit-unreachable',
  'not-loaded',
];

// An engine that does not answer in time (a server that never replies, a
// voice list that never loads) is unavailable for this session: one stuck
// engine must not hold up the others, the player sheet, or the next start.
const ENGINE_INIT_TIMEOUT_MS = 15_000;

const withinEngineTimeout = <T>(work: Promise<T>, fallback: T): Promise<T> =>
  new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ENGINE_INIT_TIMEOUT_MS);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });

type TTSState =
  | 'stopped'
  | 'playing'
  | 'paused'
  | 'stop-paused'
  | 'backward-paused'
  | 'forward-paused'
  | 'setrate-paused'
  | 'setvoice-paused';

// A sentence position for A-B repeat. A CFI rather than a Range: the section's
// document is replaced on re-attach and section changes.
type TTSLoopPoint = { sectionIndex: number; cfi: string };
// An A-B span as a stretch of one narration file, in seconds of that file.
export type NarrationLoopSpan = { audioHref: string; clipBegin: number; clipEnd: number };
export type TTSLoopState = 'off' | 'a' | 'ab';

const HIGHLIGHT_KEY = 'tts-highlight';
// Scrubber-drag preview overlay. A separate key from the playback highlight:
// while a drag previews a location, playback keeps repainting the spoken
// word/sentence under HIGHLIGHT_KEY, and sharing a key would erase the
// preview on every word boundary.
const SEEK_PREVIEW_KEY = 'tts-seek-preview';
// The A-B repeat span, tinted under the spoken highlight.
const LOOP_KEY = 'tts-loop';
const LOOP_TINT_OPACITY = '0.12';
// In word mode, the sounding sentence tinted under the spoken word.
const SENTENCE_KEY = 'tts-sentence';
const SENTENCE_TINT_OPACITY = '0.2';

// Hook-supplied callbacks rebound on view attach: the constructor-captured
// closures belong to whichever reader hook created the controller and die
// with it.
export interface TTSViewBindings {
  bookKey: string;
  preprocessCallback?: (ssml: string) => Promise<string>;
  onSectionChange?: (sectionIndex: number) => Promise<void>;
  getRoles?: () => TTSRoles | undefined;
}

export { DEFAULT_PARAGRAPH_GAP_SEC };

const drawTint = (opacity: string) => (rects: DOMRectList, options: Record<string, unknown>) => {
  const g = Overlayer.highlight(rects, options);
  g.style.opacity = opacity;
  return g;
};
const drawLoopTint = drawTint(LOOP_TINT_OPACITY);
const drawSentenceTint = drawTint(SENTENCE_TINT_OPACITY);

type SpokenPart = { offset: number; text: string; range: Range; wordsFrom: number };

export class TTSController extends EventTarget {
  // PlaybackSource tag: the media bridge and the session manager consume this
  // controller through that seam, and TTS-only consumers narrow back with
  // asTTSController(). See src/services/playback/playbackSource.ts.
  readonly kind = 'tts' as const;
  appService: AppService | null = null;
  view: FoliateView;
  // The owning reader's book key, bound (and re-bound) by attachView; the
  // per-book TTS cache derives its book hash from it.
  bookKey?: string;
  isAuthenticated: boolean = false;
  preprocessCallback?: (ssml: string) => Promise<string>;
  onSectionChange?: (sectionIndex: number) => Promise<void>;
  // The book's characters, asked for each paragraph so an edit applies to the
  // next one. #roles are the last it gave, for reading on without a view.
  getRoles?: () => TTSRoles | undefined;
  #roles?: TTSRoles;
  // When true, the speak loop pauses at the end of the current chapter/section
  // instead of auto-advancing into the next one - driven by TTSSessionManager's
  // "stop at end of chapter" sleep-timer mode. Gates only the loop's own
  // continuation (see forward()'s isAutoAdvance), never user navigation.
  #stopAtChapterEnd = false;
  get stopAtChapterEnd(): boolean {
    return this.#stopAtChapterEnd;
  }
  set stopAtChapterEnd(enabled: boolean) {
    this.#stopAtChapterEnd = enabled;
    // Offered again here: in a chapter's last paragraph no other preload comes.
    void (enabled ? this.#withdrawNarration() : this.#offerNarration());
  }
  // Word mode tints the sounding sentence under the spoken word. Off on e-ink:
  // a translucent fill is a gray smear there and repaints every sentence.
  sentenceTint: boolean = true;
  // Sentence-by-sentence mode (#5233): park on the next sentence after each
  // one instead of reading on. Like A-B repeat it steps by sentence mark, so a
  // paired audiobook (whose marks are chapters) ignores both.
  pauseAfterSentence: boolean = false;
  // Hide Text Ahead of Highlight: an opaque mask over the unread text.
  #hideTextAhead = false;
  #aheadMaskColor = '#ffffff';
  // The spoken sentence as drawn on the page, which word masks stay within.
  #aheadSentence: Range | null = null;
  #loopA: TTSLoopPoint | null = null;
  #loopB: TTSLoopPoint | null = null;
  // The A-B span as narration clips, for the section it was resolved in.
  #narrationLoop: {
    a: TTSLoopPoint;
    b: TTSLoopPoint;
    section: MediaOverlaySection;
    span: NarrationLoopSpan | null;
  } | null = null;
  #paragraphGapSec: number = DEFAULT_PARAGRAPH_GAP_SEC;
  #nossmlCnt: number = 0;
  #pageStep: number = 0;
  #loadingPage = false;
  #sectionLoad: Promise<boolean> | null = null;
  // Consecutive native-TTS utterances that ended in a terminal 'error' without
  // a successful 'end' in between. Reset on success; caps skip-on-error so a
  // wholly-unusable engine stops instead of racing to the book end. See #4613.
  #consecutiveSpeakErrors: number = 0;
  // Whether the latest sentence was skipped, and the sentence shown. Reading
  // stays shown there until a voice is heard again, so Play goes on from it.
  #skipping = false;
  #shownCfi: string | null = null;
  // The sentence heard last, or the one Play started at.
  #heardCfi: string | null = null;
  #currentSpeakAbortController: AbortController | null = null;
  #currentSpeakPromise: Promise<void> | null = null;

  #ttsSectionIndex: number = -1;
  // The section #tts reads. #ttsSectionIndex moves first, while the next
  // section opens.
  #ttsTextSectionIndex = -1;

  // Virtual section timeline for position/duration/seek (Edge client only).
  // Built lazily OFF the playback critical path: enumerating a 2000-sentence
  // chapter must never delay first audio.
  #sectionTimeline: SectionTimeline | null = null;
  #timelineSectionIndex: number = -1;
  // The section manifest ordinal of each timeline sentence, -1 for one that
  // is not listed, and the text listed at each ordinal. Set with
  // #sectionTimeline, or once the section is listed.
  #manifestOrdinals: number[] = [];
  #manifestTexts: string[] = [];
  #currentSentenceIndex: number = -1;
  #seekByQueue: Promise<void> = Promise.resolve();
  // Set while an utterance has been handed to the client but no audio has been
  // heard from it yet — synthesis, network, decode, or a recording still
  // loading. The first event the speak() iterator yields IS the first audible
  // chunk (see BufferedTTSClient/MediaOverlayClient), so it is the only signal
  // needed here. Surfaced as isBuffering() for the player's spinner. Holds
  // when the wait began, null when nothing is awaited.
  #awaitingAudioSince: number | null = null;
  // Opening paragraphs (raw SSML) of what is read after the current document
  // (the next chunk of a chunked section, else the next section), for preloads
  // across its end; built once per document read.
  #nextOpening: {
    after: Document | null;
    section: number;
    // Whose opening it is: this section's own, with a chunk of it still to come.
    next: number;
    ssmls: Promise<string[]>;
    // The next narrated section's recording, for the client to queue.
    narration: Promise<MediaOverlaySection | null>;
  } | null = null;
  // Signal for queued background preloads: a windowed provider keeps them
  // until it aborts, so a voice change or stop must withdraw them.
  #preloadAbort = new AbortController();
  #ttsDoc: Document | null = null;
  // Bumped whenever a different document is read, or the same one in other
  // marks: the lyric sheet's identity, since a section read in chunks changes
  // document but not section index.
  #ttsDocSheet = 0;
  #ttsGranularity: TTSGranularity = 'sentence';
  // Whether the marks are passages (see TTSCapabilities.paragraphMarks).
  #paragraphMarks = false;
  #skipInlineAnnotations = false;
  #skipEmbeddedTranslation = false;
  // The filter the current section's text instance was built with. The
  // timeline walks the same document and must split it the same way.
  #ttsNodeFilter = createTTSNodeFilter();

  // Word-level highlight state for the currently spoken chunk. Armed by a
  // successful dispatchSpeakMark, populated by prepareSpeakWords when a TTS
  // client has word-boundary metadata for the chunk.
  #speakWordsArmed = false;
  // Whether the current sentence was marked in word mode, so that its words
  // reveal it one by one.
  #markInWordMode = false;
  #speakWordBaseRange: Range | null = null;
  #speakWordOffsets: (TTSWordOffset | null)[] = [];
  // The part of a sentence being spoken, and where in the sentence's text its
  // words start.
  #speakPart?: SpokenPart;
  #speakWordRanges: (Range | null | undefined)[] = [];
  #suppressMarkHighlight = false;
  // The mark dispatchSpeakMark last set on the live TTS, so a look-ahead that
  // steps the TTS can put the sentence being read back (#6850).
  #lastSetMark: { name: string; range: Range } | null = null;
  // The text source whose current paragraph was handed to the voice, marked yet
  // or not. A source not read from yet has no paragraph to carry over.
  #enteredTts: ViewTTS | null = null;
  // True while the current chunk is highlighted word-by-word, with the most
  // recently highlighted word range. Lets re-highlights (e.g. on page relocate)
  // re-apply the word instead of redrawing the whole sentence over it.
  #wordHighlightActive = false;
  #lastSpeakWordRange: Range | null = null;
  // User-chosen highlight granularity. 'word' (default) highlights word-by-word
  // when the active client reports word boundaries (Edge); 'sentence' keeps the
  // highlight at the sentence level even then. Sentence highlighting is assumed
  // supported by every client, so 'word' falls back to it automatically.
  #highlightGranularity: TTSHighlightGranularity = 'word';
  // Whether the marked sentence's audio has words (see followsWords).
  #markHasWords = true;

  #state: TTSState = 'stopped';
  #terminated = false;
  #pausedKeepAliveTimer: ReturnType<typeof setTimeout> | undefined;
  // View attachment: false while the session runs headless (book closed).
  // The epoch invalidates in-flight attachView calls when a detach (or a
  // newer attach) supersedes them.
  #attached = true;
  #attachEpoch = 0;
  // Controller-owned foliate TTS text instance. view.close() nulls view.tts,
  // so the controller keeps its own handle (mirrored to view.tts while a view
  // is attached, for external consumers).
  #tts: FoliateView['tts'] = null;
  // Narration index for the current section, present only while playing the
  // book's own recording.
  #mediaOverlaySection: MediaOverlaySection | null = null;
  #useNarration = true;
  // Whether the book has a recording of its own to play, found by init().
  #embeddedNarration = false;
  // Finds a recording to stream for a book that came without its own audio.
  // Supplied by the reader, like setCustomTTSServices; asked by init().
  // `askServer`: the narrator is to read now, so check that it can.
  loadOverlayRecording:
    | ((askServer: boolean) => Promise<OverlayRecording | OverlayProblem | null>)
    | null = null;
  #overlayRecording: OverlayRecording | null = null;
  #overlayProblem: OverlayProblem | null = null;
  #pairedAudiobook: PairedAudiobook | null = null;

  ttsLang: string = '';
  ttsRate: number = 1.0;
  ttsClient: TTSClient;
  ttsWebClient: TTSClient;
  ttsEdgeClient: EdgeTTSClient;
  // Readest Voice (premium, Plus/Pro): never the default engine, only chosen
  // by picking one of its voices.
  ttsReadestClient: BufferedTTSClient;
  #readestProvider: ReadestVoiceProvider;
  // The user's own OpenAI-compatible services (premium, BYOK): like Readest
  // Voice, never the default engine, only chosen by picking one of its voices.
  ttsCustomClient: BufferedTTSClient;
  // Supplied by the reader (setCustomTTSServices) so the controller stays free
  // of store imports.
  #customTTSServices: () => CustomTTSService[] = () => [];
  // Voices that run on this device, once downloaded: likewise only
  // chosen by picking one of them.
  ttsNeuTTSClient: BufferedTTSClient | null = null;
  ttsNativeClient: TTSClient | null = null;
  ttsMediaOverlayClient: MediaOverlayClient;
  ttsWebVoices: TTSVoice[] = [];
  ttsEdgeVoices: TTSVoice[] = [];
  ttsReadestVoices: TTSVoice[] = [];
  ttsCustomVoices: TTSVoice[] = [];
  ttsNeuTTSVoices: TTSVoice[] = [];
  ttsNativeVoices: TTSVoice[] = [];
  ttsTargetLang: string = '';
  // The latest preview since suspend() stopped reading, by identity. Null once
  // the reader has played or paused it.
  suspension: object | null = null;
  // The clients whose init succeeded, in priority order.
  #availableClients: TTSClient[] = [];
  // Resolves once every engine has answered, or run out of time.
  #enginesReady: Promise<void> = Promise.resolve();
  // Whether init() went on with an on-device voice before that.
  #startedOnDevice = false;

  options: TTSHighlightOptions = { style: 'highlight', color: 'gray' };

  readonly #cacheStore: ReturnType<typeof createBookTTSCacheStore>;

  constructor(
    appService: AppService | null,
    view: FoliateView,
    isAuthenticated: boolean = false,
    preprocessCallback?: (ssml: string) => Promise<string>,
    onSectionChange?: (sectionIndex: number) => Promise<void>,
  ) {
    super();
    this.ttsWebClient = new WebSpeechClient(this);
    // One per-book cache store for every synthetic engine: they share the
    // book's cache.db (see createBookTTSCacheStore). The book key lands in
    // init(), after this constructor, hence the lazy resolver.
    const cacheStore = createBookTTSCacheStore(
      appService,
      () => this.bookKey?.split('-')[0] || null,
    );
    this.#cacheStore = cacheStore;
    this.ttsEdgeClient = new EdgeTTSClient(this, appService, cacheStore);
    this.#readestProvider = new ReadestVoiceProvider(this);
    this.ttsReadestClient = new BufferedTTSClient(
      cacheStore ? new CachingProvider(this.#readestProvider, cacheStore) : this.#readestProvider,
      this,
      appService,
    );
    const customProvider = new OpenAICompatibleSpeechProvider(
      () => this.#customTTSServices(),
      async () => isCustomTTSAllowed(getSignedInToken()),
    );
    this.ttsCustomClient = new BufferedTTSClient(
      cacheStore ? new CachingProvider(customProvider, cacheStore) : customProvider,
      this,
      appService,
    );
    if (canHaveNeuTTS(appService)) {
      this.ttsNeuTTSClient = new BufferedTTSClient(createNeuTTSReadingProvider(), this, appService);
    }
    // Android TextToSpeech, iOS AVSpeechSynthesizer, or Linux speech-dispatcher.
    if (appService?.isAndroidApp || appService?.isIOSApp || appService?.isLinuxApp) {
      this.ttsNativeClient = new NativeTTSClient(this);
    }
    this.ttsMediaOverlayClient = new MediaOverlayClient(this, appService);
    this.ttsClient = this.ttsWebClient;
    this.appService = appService;
    this.view = view;
    this.isAuthenticated = isAuthenticated;
    this.preprocessCallback = preprocessCallback;
    this.onSectionChange = onSectionChange;
  }

  get state(): TTSState {
    return this.#state;
  }

  // The state value is a TRANSIT signal ('stopped' occurs on every paragraph
  // advance and across chapter transitions) — listeners must never infer
  // session death from it; that is what 'tts-session-ended' is for. Dispatch
  // is deferred to a microtask so listeners never run re-entrantly inside
  // stop()/error().
  set state(value: TTSState) {
    if (this.#state === value) return;
    this.#state = value;
    queueMicrotask(() => {
      this.dispatchEvent(new CustomEvent('tts-state-change', { detail: { state: value } }));
    });
  }

  // True once the session reached a terminal condition (end of content or
  // unrecoverable error). Rate/voice/navigation restarts never set this.
  get terminated(): boolean {
    return this.#terminated;
  }

  // The live text instance: prefer the view's mirror (the public surface
  // external callers use) and fall back to the controller-owned handle once
  // view.close() nulls the mirror.
  #getTts(): FoliateView['tts'] {
    return this.view?.tts ?? this.#tts;
  }

  #terminate(reason: 'ended' | 'error', message?: string) {
    if (this.#terminated) return;
    this.#terminated = true;
    stopAudioKeepAlive();
    if (this.#skipping && this.#shownCfi) {
      // Skipping can have turned the page.
      const detail = { cfi: this.#shownCfi };
      this.dispatchEvent(new CustomEvent('tts-highlight-mark', { detail }));
    }
    queueMicrotask(() => {
      this.dispatchEvent(new CustomEvent('tts-session-ended', { detail: { reason, message } }));
    });
  }

  // In the browser on iOS, Web Speech is silent while the looping element from
  // unblockAudio() plays, so the element goes while a direct-speak engine (the
  // OS renders its audio; Web Speech there) reads and comes back for the other
  // engines, which need it to play with the mute switch on.
  // Synced when reading starts, not where the engine is chosen: setLang() can
  // still switch engines after init(), and a start stopped before it speaks
  // must not bring the element back.
  #syncSilentAudio() {
    if (this.#releasesSilentAudio()) {
      if (this.ttsClient.getCapabilities().mediaClock === false) releaseUnblockAudio();
      else unblockAudio();
    }
  }

  // For the tap that changes the voice, before it awaits anything: start()
  // runs after those awaits, where the browser may refuse to play an element
  // it creates. Only needed where #syncSilentAudio() releases the element.
  unblockSilentAudio() {
    if (this.#releasesSilentAudio()) unblockAudio();
  }

  // iPadOS Safari sends a desktop ("Macintosh") user agent; touch points give
  // it away.
  #releasesSilentAudio() {
    const os = getOSPlatform();
    const iOS = os === 'ios' || (os === 'macos' && navigator.maxTouchPoints > 1);
    return iOS && !this.appService?.isIOSApp;
  }

  // Keep the hidden WebView schedulable, in the two cases where it would
  // otherwise fall silent and get frozen by Chromium. Android-only (iOS drives
  // playout through its own native audio session).
  //
  //   - Playing a direct-speak engine (Android system TTS): its audio renders
  //     in the OS, not the WebView, and the sentence-to-sentence advance runs
  //     on JS timers here, so the loop stalls once the page is throttled. See
  //     #4408. Buffered engines earn the exemption for free while speaking.
  //
  //   - Paused, whatever the engine: no engine emits audio while paused, and
  //     the media-session play/pause/next handlers live in this page. Let it
  //     freeze and Play from a Bluetooth headset only flips the notification —
  //     the native foreground service answers, the reader never wakes to speak,
  //     and the in-app player drifts out of sync until the app is foregrounded.
  //     See #5561. Only for PAUSED_KEEP_ALIVE_MS, though: the tone keeps the
  //     audio output open, so a session left paused stopped the device from
  //     sleeping (#7546). Play from the app still resumes after that.
  //
  // The tone itself sounds only while the page is hidden and the media service
  // can't resume the native player on its own (startAudioKeepAlive, #8708).
  #syncAudioKeepAlive() {
    clearTimeout(this.#pausedKeepAliveTimer);
    const directSpeak = this.ttsClient.getCapabilities().mediaClock === false;
    const paused = this.state.includes('paused');
    if (!this.appService?.isAndroidApp || !(directSpeak || paused)) {
      stopAudioKeepAlive();
      return;
    }
    startAudioKeepAlive();
    if (paused) {
      this.#pausedKeepAliveTimer = setTimeout(() => {
        if (!this.state.includes('paused')) return;
        stopAudioKeepAlive();
      }, PAUSED_KEEP_ALIVE_MS);
    }
  }

  get isViewAttached(): boolean {
    return this.#attached;
  }

  // Enter headless mode. Audio, the abort signal, and the in-flight speak
  // generator are untouched: only layout-dependent work stops. The old view
  // object is retained as a pure book handle (view.close() destroys the
  // renderer but keeps view.book, and getCFI/resolveCFI are book+range math).
  detachView(): void {
    this.#attached = false;
    this.#attachEpoch++;
    // The unmounted hook's closures read wiped stores; running them headless
    // crashes the speak loop (e.g. proofread preprocessing on a cleared
    // viewSettings). Severed here, rebound by attachView.
    this.preprocessCallback = undefined;
    this.onSectionChange = undefined;
    this.#roles = this.getRoles?.() ?? this.#roles;
    this.getRoles = undefined;
  }

  // Adopt a freshly mounted view without touching in-flight audio. Async prep
  // builds a TTS text instance over the new view's document; the swap itself
  // is synchronous and re-seeds from the OLD instance's cursor at swap time —
  // forward() may have auto-advanced during prep, and a seed captured earlier
  // would replay the previous paragraph.
  async attachView(view: FoliateView, bindings: TTSViewBindings): Promise<void> {
    const epoch = ++this.#attachEpoch;
    const readingIndex = this.#ttsSectionIndex;
    const sectionIndex = Math.max(readingIndex, 0);

    // Prep (no controller state mutated): resolve the section document from
    // the new view, preferring its rendered primary content.
    const contents = view.renderer.getContents();
    const primary = contents.find((x) => x.index === view.renderer.primaryIndex) ?? contents[0];
    let doc = primary && (primary.index ?? 0) === sectionIndex ? primary.doc : undefined;
    if (!doc) {
      const section = view.book.sections?.[sectionIndex];
      doc = section?.createDocument
        ? await transformTTSSectionDocument(view.book, section.id, await section.createDocument())
        : undefined;
    }
    if (!doc) {
      console.warn('[TTS] attachView: no document for section', sectionIndex);
      return;
    }
    this.#setPDFTextLang(doc);
    // Narration segments by SMIL par, so a re-attach during background
    // narration has to rebuild the same kind of source or its marks would name
    // sentences the client cannot resolve to clips.
    let newTts: ViewTTS;
    let narration: MediaOverlaySection | null = null;
    if (this.narrationActive) {
      narration = await this.#loadNarrationSection(view, sectionIndex, doc);
    }
    if (narration) {
      newTts = new MediaOverlayTTS(doc, narration, this.#getHighlighter());
    } else {
      const { TTS } = await import('foliate-js/tts.js');
      const textWalker = await this.#loadTextWalker();
      newTts = new TTS(
        doc,
        textWalker,
        this.#ttsNodeFilter,
        this.#getHighlighter(),
        this.#ttsGranularity,
      );
    }

    // A detach (new view closed) or a newer attach superseded this one.
    if (epoch !== this.#attachEpoch) return;
    // Reading went on to another section during prep: attach to that one.
    if (this.#ttsSectionIndex !== readingIndex) return this.attachView(view, bindings);

    // Synchronous swap. While the section is still opening, the old text is
    // the last section's and has no place in this one.
    const oldTts = this.#ttsTextSectionIndex === sectionIndex ? this.#getTts() : null;
    this.view = view;
    this.bookKey = bindings.bookKey;
    this.preprocessCallback = bindings.preprocessCallback;
    this.onSectionChange = bindings.onSectionChange;
    this.getRoles = bindings.getRoles;
    this.#attached = true;
    const markedRange = oldTts?.getLastRange?.();
    // Read from the text itself: #lastSetMark can still be another section's, or
    // the voice's before this one, whose marks are named the same.
    const oldMarkName =
      markedRange && oldTts instanceof MediaOverlayTTS
        ? this.#parseMarks(oldTts.resume()!).marks[0]?.name
        : undefined;
    const lastRange =
      markedRange ??
      (oldTts && oldTts === this.#enteredTts ? this.#unmarkedTextStart(oldTts) : undefined);
    let seeded = false;
    if (lastRange) {
      try {
        // Re-derive the seed NOW: CFIs are valid from the old (content
        // identical) document, and from() needs a range anchored in the new
        // doc (compareBoundaryPoints throws cross-document).
        const cfi = view.getCFI(sectionIndex, lastRange);
        const anchored = view.resolveCFI(cfi).anchor(doc);
        const ssml = anchored ? newTts.from(startInNextText(anchored)) : undefined;
        // foliate's from() positions the iterator but forgets the sentence
        // being read: a paused reopen showed no highlight, lyric line or clock,
        // and the next reopen had no seed and restarted the chapter (#7882).
        // Put the sentence back; reapplyCurrentHighlight below draws it.
        // Narration's from() keeps its own mark.
        // Text the voice hasn't started on stays unmarked: its mark turns the page.
        const mark = ssml && markedRange && !narration ? parseSSMLMarks(ssml).marks[0] : undefined;
        if (mark) {
          this.#suppressMarkHighlight = true;
          const range = newTts.setMark(mark.name);
          this.#suppressMarkHighlight = false;
          if (range) this.#lastSetMark = { name: mark.name, range };
          // The sentence can go on in another voice.
          if (range && this.#speakPart) this.#speakPart.range = range;
        }
        if (ssml) {
          this.#enteredTts = newTts;
          seeded = true;
        }
      } catch (err) {
        console.warn('[TTS] attachView re-seed failed', err);
      }
    }
    if (!seeded && narration && oldMarkName) {
      this.#suppressMarkHighlight = true;
      const range = newTts.setMark(oldMarkName);
      this.#suppressMarkHighlight = false;
      if (range) {
        this.#lastSetMark = { name: oldMarkName, range };
        this.#enteredTts = newTts;
      }
    }
    this.#tts = newTts;
    this.view.tts = newTts;
    this.#ttsTextSectionIndex = sectionIndex;
    if (this.#ttsDoc !== doc) this.#ttsDocSheet++;
    this.#ttsDoc = doc;
    if (narration) {
      this.#mediaOverlaySection = narration;
      const pendingOffset = newTts.getLastRange()
        ? this.ttsMediaOverlayClient.getPendingChunkPosition()
        : null;
      this.#attachNarrationSource(view.book);
      if (pendingOffset !== null) this.ttsMediaOverlayClient.setNextChunkPosition(pendingOffset);
      this.ttsMediaOverlayClient.setSection(narration);
    }
    // The timeline maps the old document's ranges; rebuild lazily.
    this.#sectionTimeline = null;
    this.#timelineSectionIndex = -1;
    this.#currentSentenceIndex = -1;
    this.reapplyCurrentHighlight();
    this.redispatchPosition();
  }

  // Moving to a paragraph clears the last mark, and its first sentence is marked
  // only once the voice is handed over and the text prepared. The start of that
  // paragraph, for a view swapped in between (#9298). Only for a source being
  // replaced: this marks it.
  #unmarkedTextStart(tts: ViewTTS): Range | undefined {
    const name = tts.resume()?.match(/<mark\b[^>]*\bname="([^"]+)"/)?.[1];
    if (!name) return undefined;
    this.#suppressMarkHighlight = true;
    const range = tts.setMark(name);
    this.#suppressMarkHighlight = false;
    return range;
  }

  // `lang`: the book's language, as far as known before its text is.
  async init(lang = '') {
    const embeddedNarration = withinEngineTimeout(hasEmbeddedNarration(this.view?.book), false);
    const overlayFound = this.#findOverlayRecording(embeddedNarration, this.#useNarration);
    const neuttsReady = this.#initNeuTTS();
    this.#enginesReady = this.#initEngines(neuttsReady);
    await neuttsReady;
    this.#startedOnDevice = this.#readsOnDevice(lang);
    if (this.#startedOnDevice) {
      this.ttsClient = this.ttsNeuTTSClient!;
    } else {
      await this.#enginesReady;
      this.ttsClient = this.#rememberedClient();
    }

    // A book that ships its own narration should be read by its narrator, not
    // synthesized — that is the whole point of having the recording. The
    // per-book `ttsUseNarration` opt-out (set when the reader picks a synthetic
    // voice for this book) is what overrides it. Deliberately last, so it wins
    // over the globally remembered preferred client.
    this.#embeddedNarration = await embeddedNarration;
    await overlayFound;
    if (this.narrationAvailable) {
      this.#attachNarrationSource(this.view.book);
      if (this.useNarration && (await this.ttsMediaOverlayClient.init())) {
        this.ttsClient = this.ttsMediaOverlayClient;
      }
    }
  }

  async #initNeuTTS() {
    if (this.ttsNeuTTSClient && (await withinEngineTimeout(this.ttsNeuTTSClient.init(), false))) {
      this.ttsNeuTTSVoices = await this.ttsNeuTTSClient.getAllVoices();
    }
  }

  async #initEngines(neuttsReady: Promise<void>) {
    const availableClients: TTSClient[] = [];
    // Started together: each can take seconds (Edge synthesizes a probe
    // sentence, system TTS waits for its voices), and play waits on them all,
    // but for an on-device voice. Results are still taken in priority order.
    const readestReady = withinEngineTimeout(this.ttsReadestClient.init(), false);
    const customReady = withinEngineTimeout(this.ttsCustomClient.init(), false);
    const edgeReady = withinEngineTimeout(this.ttsEdgeClient.init(), false);
    const nativeReady = this.ttsNativeClient
      ? withinEngineTimeout(this.ttsNativeClient.init(), false)
      : undefined;
    const webReady = withinEngineTimeout(this.ttsWebClient.init(), false);
    if (await edgeReady) {
      availableClients.push(this.ttsEdgeClient);
    }
    if (this.ttsNativeClient && (await nativeReady)) {
      availableClients.push(this.ttsNativeClient);
      this.ttsNativeVoices = await withinEngineTimeout(this.ttsNativeClient.getAllVoices(), []);
    }
    if (await webReady) {
      availableClients.push(this.ttsWebClient);
    }
    // Last: Readest Voice is never the default, only a remembered choice.
    const readestOk = await readestReady;
    if (readestOk) {
      availableClients.push(this.ttsReadestClient);
    }
    const customOk = await customReady;
    if (customOk) {
      availableClients.push(this.ttsCustomClient);
    }
    await neuttsReady;
    if (this.ttsNeuTTSClient && this.ttsNeuTTSVoices.length > 0) {
      availableClients.push(this.ttsNeuTTSClient);
    }
    // An engine whose init failed or timed out has no voices to list.
    [this.ttsWebVoices, this.ttsEdgeVoices, this.ttsReadestVoices, this.ttsCustomVoices] =
      await Promise.all([
        withinEngineTimeout(this.ttsWebClient.getAllVoices(), []),
        withinEngineTimeout(this.ttsEdgeClient.getAllVoices(), []),
        readestOk ? withinEngineTimeout(this.ttsReadestClient.getAllVoices(), []) : [],
        customOk ? this.ttsCustomClient.getAllVoices() : [],
      ]);
    this.#availableClients = availableClients;
    // Reading may have begun without them.
    if (this.ttsLang) this.setPrimaryLang(this.ttsLang);
  }

  #rememberedClient(): TTSClient {
    const remembered = TTSUtils.getPreferredClient();
    return (
      this.#availableClients.find((client) => client.name === remembered) ||
      this.#availableClients[0] ||
      this.ttsWebClient
    );
  }

  // Whether an on-device voice is the one remembered for the language.
  #readsOnDevice(lang: string): boolean {
    return (
      !!this.ttsNeuTTSClient &&
      TTSUtils.getPreferredClient(lang) === this.ttsNeuTTSClient.name &&
      this.#speaks(this.ttsNeuTTSVoices, lang)
    );
  }

  #speaks(voices: TTSVoice[], lang: string): boolean {
    const code = speechLangCode(lang);
    return voices.some(
      (voice) =>
        !voice.disabled &&
        (voice.lang === MULTILINGUAL_LANG || (!!code && speechLangCode(voice.lang) === code)),
    );
  }

  async #findOverlayRecording(
    embeddedNarration: Promise<boolean>,
    askServer: boolean,
  ): Promise<void> {
    const found = await withinEngineTimeout<OverlayRecording | OverlayProblem | null>(
      embeddedNarration.then((embedded) =>
        embedded ? null : (this.loadOverlayRecording?.(askServer) ?? null),
      ),
      'not-loaded',
    );
    const failed = typeof found === 'string';
    this.#overlayRecording = failed ? null : found;
    this.#overlayProblem = failed ? found : null;
  }

  // Why the book's narration isn't what plays, or plays without highlights.
  // Null when nothing is wrong, or the reader chose another voice (#9711).
  get narrationProblem(): OverlayProblem | null {
    return this.#useNarration ? this.#overlayProblem : null;
  }

  // Looks for the recording again. The voice reading now goes on: once this is
  // true, setVoice() can switch to the narrator, or to the mapped chapters.
  async retryNarration(): Promise<boolean> {
    await this.#findOverlayRecording(Promise.resolve(false), true);
    if (!this.narrationAvailable) return false;
    this.#attachNarrationSource(this.view.book);
    return true;
  }

  get narrationAvailable(): boolean {
    return (
      this.#attached &&
      (this.#pairedAudiobookAvailable(this.view?.book) ||
        this.#embeddedNarration ||
        !!this.#overlayRecording)
    );
  }

  get narrationActive(): boolean {
    return this.ttsClient === this.ttsMediaOverlayClient;
  }

  get streamsBookOrbit(): boolean {
    const paired = this.#pairedAudiobookAvailable(this.view?.book) ? this.#pairedAudiobook : null;
    const { source } = this.#overlayRecording ?? paired ?? {};
    return this.narrationActive && source?.kind === 'bookorbit';
  }

  // Per-book opt-in, defaulting on: only an explicit synthetic-voice choice for
  // this book turns narration off.
  set useNarration(value: boolean) {
    this.#useNarration = value;
  }

  get useNarration(): boolean {
    return this.#useNarration;
  }

  set pairedAudiobook(value: PairedAudiobook | null | undefined) {
    this.#pairedAudiobook = value ?? null;
  }

  get pairedAudiobook(): PairedAudiobook | null {
    return this.#pairedAudiobook;
  }

  #pairedAudiobookAvailable(book: FoliateView['book'] | null | undefined): boolean {
    return !!(
      this.appService &&
      book &&
      this.#pairedAudiobook &&
      !(this.#pairedAudiobook.source && SERVER_PROBLEMS.includes(this.#overlayProblem)) &&
      findPairedAudiobookSection(book, this.#pairedAudiobook, 0, 1) >= 0
    );
  }

  #usesPairedAudiobook(book: FoliateView['book']): boolean {
    // An audio-stripped ebook's own timings for the paired audiobook win.
    return !this.#overlayRecording && this.#pairedAudiobookAvailable(book);
  }

  #attachNarrationSource(book: FoliateView['book']): void {
    if (this.#usesPairedAudiobook(book) && this.#pairedAudiobook && this.appService) {
      const narrator = this.#pairedAudiobook.narrator;
      const source = this.#pairedAudiobook.source;
      if (source?.kind === 'audiobookshelf') {
        this.ttsMediaOverlayClient.attachSource({
          ...(narrator ? { narrator } : {}),
          textHighlight: false,
          ...this.#absStream(source),
        });
        return;
      }
      if (source?.kind === 'bookorbit') {
        this.ttsMediaOverlayClient.attachSource({
          ...(narrator ? { narrator } : {}),
          textHighlight: false,
          ...this.#bookOrbitStream(source),
        });
        return;
      }
      this.ttsMediaOverlayClient.attachSource({
        ...(narrator ? { narrator } : {}),
        textHighlight: false,
        ...this.#localAudioSource(),
      });
      return;
    }
    if (this.#overlayRecording) {
      const { source, localTracks, narrator = book.media?.narrator } = this.#overlayRecording;
      if (source?.kind === 'audiobookshelf') {
        this.ttsMediaOverlayClient.attachSource({
          ...(narrator ? { narrator } : {}),
          ...this.#absStream(source),
        });
        return;
      }
      if (source?.kind === 'bookorbit') {
        this.ttsMediaOverlayClient.attachSource({
          ...(narrator ? { narrator } : {}),
          ...this.#bookOrbitStream(source),
        });
        return;
      }
      this.ttsMediaOverlayClient.attachSource({
        ...(narrator ? { narrator } : {}),
        ...this.#localAudioSource(localTracks),
      });
      return;
    }
    this.ttsMediaOverlayClient.attachBook(book);
  }

  // Streamed from the server: the tracks resolve to URLs carrying the live
  // token, and there is no blob to fall back to. Loaded on demand so the
  // server store (and its settings graph) stays out of this module's imports
  // for every other book.
  #absStream(source: PairedAudiobookAbsSource) {
    return {
      streaming: true,
      resolveTracks: async () => {
        const [{ absNarrationTracks }, { getMediaProxyBase }] = await Promise.all([
          import('@/services/audiobook/absPairing'),
          import('@/services/audiobook/mediaProxy'),
        ]);
        return absNarrationTracks(source, await getMediaProxyBase());
      },
      loadBlob: async () => {
        throw new Error('Audiobookshelf server not found');
      },
    };
  }

  // Streamed like ABS through the media proxy, or on iOS by the native
  // player. A media element cannot be handed BookOrbit's own URLs at all
  // (`Cross-Origin-Resource-Policy: same-origin`), so on the web `loadTrack`
  // fetches each track natively and the composite plays it from a blob.
  #bookOrbitStream(source: PairedAudiobookBookOrbitSource) {
    return {
      streaming: true,
      resolveTracks: async () =>
        (await import('@/services/bookorbit/narration')).bookOrbitNarrationTracks(source),
      loadTrack: async (path: string) =>
        (await import('@/services/bookorbit/narration')).loadBookOrbitTrack(path),
      loadBlob: async () => {
        throw new Error('BookOrbit server not found');
      },
    };
  }

  // A paired audiobook on the device. Several files paired with an
  // audio-stripped ebook play as one timeline: from their paths on mobile,
  // through the loopback proxy on desktop, from blobs on the web.
  #localAudioSource(localTracks?: OverlayLocalTrack[]) {
    const appService = this.appService!;
    if (localTracks?.length) {
      const isMobileTauri = appService.appPlatform === 'tauri' && appService.isMobileApp;
      return {
        resolveTracks: async () => {
          if (appService.appPlatform === 'tauri') {
            const resolvedPaths = await Promise.all(
              localTracks.map((track) => appService.resolveFilePath(track.path, 'Books')),
            );
            if (isMobileTauri) {
              return localTracks.map((track, i) => ({
                url: resolvedPaths[i]!,
                startOffset: track.startOffset,
                duration: track.duration,
              }));
            }
            const { getLocalMediaUrl } = await import('@/services/audiobook/mediaProxy');
            const proxyUrls = await Promise.all(
              localTracks.map((track, i) =>
                getLocalMediaUrl(resolvedPaths[i]!, audioType(track.path)),
              ),
            );
            // Use the loopback proxy only when every track resolves cleanly;
            // mixing http:// URLs with relative paths would break HtmlAudioClock.
            const allProxied = proxyUrls.every((url): url is string => !!url);
            return localTracks.map((track, i) => ({
              url: allProxied ? proxyUrls[i]! : track.path,
              startOffset: track.startOffset,
              duration: track.duration,
            }));
          }
          return localTracks.map((track) => ({
            url: track.path,
            startOffset: track.startOffset,
            duration: track.duration,
          }));
        },
        ...(isMobileTauri
          ? {}
          : {
              loadTrack: async (path: string) => {
                const blob = await appService.openFile(path, 'Books');
                return blob.type ? blob : new Blob([blob], { type: audioType(path) });
              },
            }),
        loadBlob: async () => {
          throw new Error('Local audiobook tracks unavailable');
        },
      };
    }
    const resolveUrl = async (href: string): Promise<string | null> => {
      if (appService.appPlatform !== 'tauri' || appService.isMobileApp) return null;
      const path = await appService.resolveFilePath(href, 'Books');
      const { getLocalMediaUrl } = await import('@/services/audiobook/mediaProxy');
      return (await getLocalMediaUrl(path, audioType(href))) ?? convertFileSrc(path);
    };
    const loadBlob = async (href: string) => await appService.openFile(href, 'Books');
    const resolvePath = async (href: string) => await appService.resolveFilePath(href, 'Books');
    return { loadBlob, resolveUrl, resolvePath };
  }

  #findNarratedSection(book: FoliateView['book'], from: number, direction: 1 | -1): number {
    if (this.#usesPairedAudiobook(book) && this.#pairedAudiobook) {
      return findPairedAudiobookSection(book, this.#pairedAudiobook, from, direction);
    }
    return findNarratedSection(book, from, direction);
  }

  #loadNarrationSection(
    view: FoliateView,
    sectionIndex: number,
    doc: Document,
  ): Promise<MediaOverlaySection | null> | MediaOverlaySection | null {
    const lang = this.ttsLang || view.language?.canonical || 'en';
    if (this.#usesPairedAudiobook(view.book) && this.#pairedAudiobook) {
      return loadPairedAudiobookSection(view.book, this.#pairedAudiobook, sectionIndex, doc, lang);
    }
    return loadMediaOverlaySection(
      view.book,
      sectionIndex,
      doc,
      lang,
      this.#createNodeFilter(),
      this.#overlayRecording,
    );
  }

  #getPrimaryContent() {
    if (!this.#attached) return undefined;
    const contents = this.view.renderer.getContents();
    const primaryIndex = this.view.renderer.primaryIndex;
    return (contents.find((x) => x.index === primaryIndex) ?? contents[0]) as
      | {
          doc: Document;
          index?: number;
          overlayer?: Overlayer;
        }
      | undefined;
  }

  // The rendered content the voice's highlights are drawn on: the primary one,
  // or the page being read while it is loaded, in a view that shows the pages
  // around the primary one.
  #getSpeakingContent() {
    if (this.#attached && showsPagesAround(this.view)) {
      const own = this.view.renderer.getContents().find((x) => x.index === this.#ttsSectionIndex);
      if (own) return own as { doc: Document; index?: number; overlayer?: Overlayer };
    }
    return this.#getPrimaryContent();
  }

  // The rendered document for a section from ANY live view (the multiview
  // paginator keeps preloaded adjacent sections alive), not just the primary.
  #getLiveSectionDoc(sectionIndex: number): Document | undefined {
    if (!this.#attached) return undefined;
    const contents = this.view.renderer.getContents() as { doc?: Document; index?: number }[];
    return contents.find((x) => x.index === sectionIndex && x.doc)?.doc;
  }

  // A fresh section document replayed through the display transform pipeline
  // (see transformTTSSectionDocument), with the lang fixup TTS voices need.
  async #createSectionDoc(section: SectionItem): Promise<Document> {
    const raw = await section.createDocument();
    const doc = await transformTTSSectionDocument(this.view.book, section.id, raw);
    const html = doc.querySelector('html');
    // As the view does when it renders a page (foliate view.js #onLoad): a page
    // with no lang attribute is read in the book's language, even when it has
    // an xml:lang. Preloads must name the language the live read will, or their
    // audio is cached under keys playback never looks up.
    if (html && !html.getAttribute('lang') && this.view.language?.canonical) {
      html.setAttribute('lang', this.view.language.canonical);
    }
    const lang = html?.getAttribute('lang') || html?.getAttribute('xml:lang') || '';
    if (html && !isValidLang(lang) && this.ttsLang) {
      html.setAttribute('lang', this.ttsLang);
      html.setAttribute('xml:lang', this.ttsLang);
    }
    this.#setPDFTextLang(doc);
    return doc;
  }

  // Foliate's text walker, which finds the marks of a text: its sentences, or
  // its passages for a voice that is read by those. A paragraph is marked each
  // time it is moved to, so another voice takes effect from then on.
  async #loadTextWalker(inPassages = () => this.#paragraphMarks) {
    const { textWalker } = await import('foliate-js/text-walker.js');
    const walk: typeof textWalker = (x, segment, filter) =>
      textWalker(x, inPassages() ? segmentPassages(segment) : segment, filter);
    return walk;
  }

  // Marks the paragraph about to be read the way its voice reads it. The voice
  // and its service can have changed since the paragraph was marked.
  async #markForVoice(ssml: string, signal: AbortSignal): Promise<string> {
    await this.ttsClient.settleCapabilities?.(this.#speechLang());
    const paragraphMarks = !!this.ttsClient.getCapabilities().paragraphMarks;
    if (signal.aborted || paragraphMarks === this.#paragraphMarks) return ssml;
    const tts = this.#getTts();
    const name = ssml.match(/<mark\b[^>]*\bname="([^"]+)"/)?.[1];
    this.#suppressMarkHighlight = true;
    const range = name && tts?.setMark(name);
    this.#suppressMarkHighlight = false;
    this.#paragraphMarks = paragraphMarks;
    this.#ttsDocSheet++;
    this.#sectionTimeline = null;
    this.#timelineSectionIndex = -1;
    this.#currentSentenceIndex = -1;
    return (range && tts?.from(range)) || ssml;
  }

  #speechLang(): string {
    return this.ttsTargetLang || this.ttsLang || 'en';
  }

  // pdf.js marks a page it draws as English, and its copy above has the book's
  // language: split both into sentences in the language they are read in.
  #setPDFTextLang(doc: Document) {
    const textLayer = doc.querySelector<HTMLElement>('.textLayer');
    if (textLayer && this.ttsLang) textLayer.lang = parseSSMLLang('', this.ttsLang);
  }

  #getHighlighter() {
    return (range: Range) => {
      if (this.ttsClient.getCapabilities().textHighlight === false) return;
      // Suppress the sentence highlight that foliate's setMark draws when the
      // active client highlights word-by-word. The flag is only set around the
      // synchronous setMark call, so word draws (dispatchSpeakWord) and paused
      // navigation still highlight normally.
      if (this.#suppressMarkHighlight) return;
      const content = this.#getSpeakingContent();
      if (!content) return;
      const { doc, index, overlayer } = content;
      if (!doc || index === undefined || index !== this.#ttsSectionIndex) {
        // The view is away from the spoken section: no highlight to draw, but
        // what it shows is still masked by where reading is.
        if (this.#hideTextAhead && this.#ttsSectionIndex >= 0) {
          this.#applyAheadMask(range, this.#ttsSectionIndex);
        }
        return;
      }
      try {
        const cfi = this.view.getCFI(index, expandRangeOverRuby(range));
        const visibleRange = this.view.resolveCFI(cfi).anchor(doc);
        // A stale range (re-applied after a relocate that changed the section
        // content) resolves to nothing in the current doc; overlayer.add would
        // then dereference a null range. Skip instead.
        if (!visibleRange) return;
        const { style, color } = this.options;
        if (this.#hideTextAhead) {
          this.#applyAheadMask(
            visibleRange,
            index,
            this.#wordHighlightActive ? this.#aheadSentence : null,
          );
        }
        overlayer?.remove(HIGHLIGHT_KEY);
        overlayer?.add(
          HIGHLIGHT_KEY,
          visibleRange,
          Overlayer[style],
          this.#getOverlayOptions(doc, visibleRange, color),
        );
      } catch (e) {
        console.error('Failed to highlight range', e);
      }
    };
  }

  #getOverlayOptions(doc: Document, range: Range, color: string) {
    const writingMode = getRangeWritingMode(doc, range);
    if (!isVerticalWritingMode(writingMode)) return { color };
    return { color, vertical: true, writingMode };
  }

  #applyAheadMask(anchor: Range, sectionIndex: number, sentenceRange: Range | null = null) {
    if (!this.supportsPassageHighlight) {
      if (this.#attached) clearAheadMask(this.view);
      return;
    }
    applyAheadMask(this.view, anchor, sectionIndex, this.#aheadMaskColor, { sentenceRange });
  }

  // Clear the TTS highlight from EVERY live view, not just the primary one.
  // Preloaded adjacent sections keep their documents (and overlays) alive, so
  // a section change or stop that only clears the primary leaves the last
  // spoken word highlighted in the neighboring view forever.
  #clearAllHighlights() {
    if (!this.#attached) return;
    const contents = this.view.renderer.getContents() as { overlayer?: Overlayer }[];
    for (const { overlayer } of contents) {
      overlayer?.remove(HIGHLIGHT_KEY);
      overlayer?.remove(SENTENCE_KEY);
      overlayer?.remove(SEEK_PREVIEW_KEY);
    }
  }

  updateHighlightOptions(options: TTSHighlightOptions) {
    this.options.style = options.style;
    this.options.color = options.color;
  }

  setHighlightGranularity(granularity: TTSHighlightGranularity) {
    this.#highlightGranularity = granularity;
  }

  // Whether the marked sentence is followed on word by word. A custom voice can
  // send no words: a sentence is taken to have them until its audio says.
  get followsWords(): boolean {
    return (
      this.ttsClient.getCapabilities().wordBoundaries &&
      this.#highlightGranularity === 'word' &&
      this.#markHasWords
    );
  }

  setHideTextAhead(enabled: boolean, { maskColor }: { maskColor?: string } = {}) {
    this.#hideTextAhead = enabled;
    if (maskColor) this.#aheadMaskColor = maskColor;
    if (!this.#attached) return;
    if (enabled && this.supportsPassageHighlight) this.reapplyCurrentHighlight();
    else clearAheadMask(this.view);
  }

  // The user's enabled custom TTS services, read live; set before init().
  setCustomTTSServices(getServices: () => CustomTTSService[]) {
    this.#customTTSServices = getServices;
  }

  setSkipInlineAnnotations(enabled: boolean) {
    if (this.#skipInlineAnnotations === enabled) return;
    this.#skipInlineAnnotations = enabled;
    this.#sectionTimeline = null;
    this.#timelineSectionIndex = -1;
  }

  // Hide Embedded Translation. It changes which sentences a section has, so a
  // section being read keeps its sentences: the change applies from the next
  // section on, and on the next start.
  setSkipEmbeddedTranslation(enabled: boolean) {
    this.#skipEmbeddedTranslation = enabled;
  }

  #createNodeFilter() {
    return createTTSNodeFilter({ skipEmbeddedTranslation: this.#skipEmbeddedTranslation });
  }

  // The reader's visible section can intentionally diverge from the section
  // queued by Read Aloud (for example while paused at a chapter boundary).
  // Expose the session cursor so player surfaces never have to infer it from
  // reader progress.
  getSectionIndex(): number | null {
    return this.#ttsSectionIndex >= 0 ? this.#ttsSectionIndex : null;
  }

  #setSectionIndex(sectionIndex: number) {
    if (this.#ttsSectionIndex === sectionIndex) return;
    this.#ttsSectionIndex = sectionIndex;
    this.dispatchEvent(
      new CustomEvent('tts-section-change', {
        detail: { sectionIndex },
      }),
    );
  }

  async initViewTTS(index?: number) {
    if (this.#ttsSectionIndex === -1) {
      const fromSectionIndex = (index || this.#getPrimaryContent()?.index) ?? 0;
      await this.#initTTSForSection(fromSectionIndex);
    }
  }

  // Position the text iterator and, for a chapter-only audiobook mapping,
  // carry the current page's proportional offset into the first audio chunk.
  // `sectionIndex` is the section the range was taken in, for one no longer on
  // screen: narration can have opened another, where the range means nothing.
  startFromRange(range: Range, sectionIndex = this.#ttsSectionIndex): string | undefined {
    const tts = this.#getTts();
    if (!tts) return undefined;
    let targetRange = range;
    const rangeDoc = range.startContainer.ownerDocument;
    const contents = this.#attached
      ? (this.view.renderer.getContents() as { doc?: Document; index?: number }[])
      : [];
    const rangeSection = contents.find(({ doc }) => doc === rangeDoc)?.index ?? sectionIndex;
    if (rangeDoc !== tts.doc && rangeSection === this.#ttsSectionIndex) {
      // Taken in another copy of the section's document.
      try {
        const cfi = this.view.getCFI(rangeSection, range);
        const anchored = this.view.resolveCFI(cfi).anchor(tts.doc);
        if (anchored) targetRange = startInNextText(anchored);
      } catch {}
    }
    const ssml = tts.from(targetRange);
    if (this.ttsClient.getCapabilities().textHighlight === false && 'takeStartPosition' in tts) {
      const position = tts.takeStartPosition();
      if (position !== null) this.ttsClient.setNextChunkPosition?.(position);
    }
    return ssml;
  }

  async #initTTSForSection(sectionIndex: number): Promise<boolean> {
    const sections = this.view.book.sections;
    if (!sections || sectionIndex < 0 || sectionIndex >= sections.length) {
      return false;
    }

    // Captured before #ttsSectionIndex is reassigned below, so the narration
    // retry at the end of this method still knows which way playback is going.
    const direction: 1 | -1 = sectionIndex < this.#ttsSectionIndex ? -1 : 1;

    // Narration exists only where the publisher recorded it; front matter,
    // indexes and notes are routinely left out. Step over those sections in
    // whichever direction playback is moving instead of stalling on silence.
    if (this.narrationActive) {
      const narrated = this.#findNarratedSection(this.view.book, sectionIndex, direction);
      if (narrated === -1) return false;
      sectionIndex = narrated;
    }

    const section = sections[sectionIndex];
    if (!section?.createDocument) {
      return false;
    }

    // Entering a section: drop any highlight left behind in the views that
    // are still rendering the outgoing section, whose last words can still sound.
    this.#clearAllHighlights();
    this.#resetSpeakWords();
    // What comes before this section is no longer ahead; the rest stays hidden.
    if (this.#attached) {
      clearAheadMask(this.view, this.supportsPassageHighlight ? sectionIndex : undefined);
    }

    this.#setSectionIndex(sectionIndex);

    const currentSection = this.#getPrimaryContent();
    if (currentSection?.index !== sectionIndex) {
      await this.onSectionChange?.(sectionIndex);
    }

    // Prefer a live rendered document for the section, re-queried AFTER the
    // navigation above (auto-advance lands here with the pre-navigation
    // primary captured, so checking only `currentSection` always missed it):
    // it carries the display transforms and highlights anchor into it by
    // identity. Otherwise replay a fresh document through the same transform
    // pipeline so speech and highlight offsets match the displayed text.
    // A PDF page the view has not drawn yet, or only in part (pdf.js adds its
    // text a few lines at a time), would pass for a page with less to read:
    // read its own copy until foliate marks the end of the text layer.
    const live = this.#getLiveSectionDoc(sectionIndex);
    const undrawn =
      this.view.book?.rendition?.layout === 'pre-paginated' &&
      live?.querySelector('.textLayer') &&
      !live.querySelector('.textLayer .endOfContent');
    const doc = (undrawn ? undefined : live) ?? (await this.#createSectionDoc(section));
    this.#setPDFTextLang(doc);
    // A newer load has moved on: keep its text.
    if (this.#ttsSectionIndex !== sectionIndex) return true;

    // The section changed (or is initializing): any previous timeline maps a
    // dead document.
    this.#sectionTimeline = null;
    this.#timelineSectionIndex = -1;
    this.#currentSentenceIndex = -1;
    if (this.#ttsDoc !== doc) this.#ttsDocSheet++;
    this.#ttsDoc = doc;

    const existing = this.#getTts();
    if (existing && existing.doc === doc) {
      this.#tts = existing;
      this.view.tts = existing;
      this.#ttsTextSectionIndex = sectionIndex;
      return true;
    }

    if (this.narrationActive) {
      const narration = await this.#loadNarrationSection(this.view, sectionIndex, doc);
      if (narration) {
        this.#mediaOverlaySection = narration;
        this.ttsMediaOverlayClient.setSection(narration);
        this.#ttsGranularity = 'sentence';
        this.#tts = new MediaOverlayTTS(doc, narration, this.#getHighlighter());
        this.view.tts = this.#tts;
        this.#ttsTextSectionIndex = sectionIndex;
        console.log(`[TTS] Initialized narration for section ${sectionIndex}`);
        return true;
      }
      // The section advertised an overlay whose SMIL yielded nothing usable
      // (malformed, or every par pointing at absent ids). Treat it as
      // unnarrated and keep looking; the scan above moves monotonically toward
      // the spine edge, so this terminates.
      console.warn(`[TTS] no usable narration in section ${sectionIndex}`);
      return await this.#initTTSForSection(sectionIndex + direction);
    }

    this.#mediaOverlaySection = null;
    const { TTS } = await import('foliate-js/tts.js');
    const textWalker = await this.#loadTextWalker();
    let granularity: TTSGranularity = this.view.language.isCJK ? 'sentence' : 'word';
    const supportedGranularities = this.ttsClient.getGranularities();
    if (!supportedGranularities.includes(granularity)) {
      granularity = supportedGranularities[0]!;
    }
    this.#ttsGranularity = granularity;

    this.#ttsNodeFilter = this.#createNodeFilter();
    this.#tts = new TTS(doc, textWalker, this.#ttsNodeFilter, this.#getHighlighter(), granularity);
    this.view.tts = this.#tts;
    this.#ttsTextSectionIndex = sectionIndex;
    console.log(`[TTS] Initialized TTS for section ${sectionIndex}`);

    return true;
  }

  // Rebuild the current section's mark source after switching between the
  // book's narration and synthesized speech — the two segment the section
  // differently, so the instance itself has to be replaced. The reading
  // position is carried across when the range still anchors in the new source's
  // document.
  async #rebuildTextSource(): Promise<void> {
    const sectionIndex = this.#ttsSectionIndex;
    if (sectionIndex < 0) return;
    const lastRange = this.#getTts()?.getLastRange();
    this.#tts = null;
    if (this.#attached) this.view.tts = null;
    this.#ttsSectionIndex = -1;
    this.#sectionTimeline = null;
    this.#timelineSectionIndex = -1;
    this.#currentSentenceIndex = -1;
    if (!(await this.#initTTSForSection(sectionIndex))) return;
    if (!lastRange) return;
    try {
      this.startFromRange(lastRange, sectionIndex);
    } catch (err) {
      console.warn('[TTS] could not carry position across the voice change', err);
    }
  }

  // Build (or return) the virtual timeline for the current section. Edge-only:
  // it is the only client with measurable audio durations and a chunk clock.
  // Callers invoke this off the playback path (panel poll, media session).
  async ensureTimeline(): Promise<SectionTimeline | null> {
    if (!this.ttsClient.getCapabilities().mediaClock) return null;
    if (this.#sectionTimeline && this.#timelineSectionIndex === this.#ttsSectionIndex) {
      return this.#sectionTimeline;
    }
    const doc = this.#ttsDoc;
    // Pin the section this build is FOR. The enumeration below awaits, and a
    // chapter can turn inside that await; committing then would file sentences
    // read out of the old document under the new section's index, which every
    // `#timelineSectionIndex === #ttsSectionIndex` guard would wave through.
    const sectionIndex = this.#ttsSectionIndex;
    if (!doc || sectionIndex < 0) return null;
    const sentences: TimelineSentence[] = [];
    if (this.narrationActive) {
      // The recording's own clip boundaries — exact durations, so the scrubber
      // needs no estimation tier at all.
      if (!this.#mediaOverlaySection) return null;
      sentences.push(...this.#mediaOverlaySection.timelineSentences());
    } else {
      const { getSentences } = await import('foliate-js/tts.js');
      const textWalker = await this.#loadTextWalker();
      for (const entry of getSentences(
        doc,
        textWalker,
        this.#ttsNodeFilter,
        this.#ttsGranularity,
      )) {
        const text = textWithGlosses(entry.range, (gloss) => gloss);
        sentences.push({
          ...entry,
          text: this.#skipInlineAnnotations ? stripInlineReadingAnnotations(text) : text,
          lyric: lyricText(entry.range, this.#skipInlineAnnotations),
        });
      }
    }
    // The section moved on while this was being enumerated: these sentences
    // belong to a document nobody is reading any more. Drop them; the next
    // caller rebuilds against the section now loaded.
    if (this.#ttsSectionIndex !== sectionIndex || this.#ttsDoc !== doc) return null;
    const timeline = new SectionTimeline(
      sentences,
      this.ttsLang || 'en',
      this.ttsClient.getVoiceId(),
    );
    timeline.setRate(this.ttsRate);
    this.#sectionTimeline = timeline;
    this.#timelineSectionIndex = sectionIndex;
    this.#manifestOrdinals = [];
    this.#manifestTexts = [];
    void this.#registerManifest(this.ttsClient, doc, timeline, sentences, sectionIndex);
    return timeline;
  }

  // Tell the cache which sentences make up this section (ordinal-keyed); once
  // every ordinal has a recorded synthesis key, the section can be compacted
  // into one pack file. Exactly the sentences a chapter download lists: a
  // different list would replace the download's, and the downloaded chapter
  // would read as partial. A download reads a fresh copy of the section, so
  // when the page holds Translation's text, or Read Aloud text leaves some of
  // the book out, list the section the way a download does. Otherwise the
  // page's speakable sentences are that list, and much cheaper to read.
  async #registerManifest(
    client: TTSClient,
    doc: Document,
    timeline: SectionTimeline,
    sentences: TimelineSentence[],
    sectionIndex: number,
  ): Promise<void> {
    if (!client.registerSectionManifest) return;
    const marks =
      this.ttsTargetLang || doc.querySelector('.translation-target')
        ? (await this.#listSection(sectionIndex, client))?.map(({ mark }) => mark)
        : sentences.filter((s) => isSpeakable(s.range.toString())).map(manifestMark);
    if (!marks || this.#sectionTimeline !== timeline) return;
    const ordinalOf = new Map(marks.map(({ label }, ordinal) => [label, ordinal]));
    this.#manifestTexts = marks.map(({ text }) => normalizeSpace(text));
    const spoken: TimelineSentence[] = [];
    this.#manifestOrdinals = sentences.map((s) => {
      const ordinal = ordinalOf.get(`${s.blockIndex}:${s.markName}`) ?? -1;
      if (ordinal >= 0 && this.#isListedText(ordinal, s.range)) spoken[ordinal] = s;
      return ordinal;
    });
    const registered = client.registerSectionManifest(sectionIndex, marks);
    // Pull cached per-sentence durations (downloaded or previously played
    // audio) into the duration store, so a fully cached chapter reports a
    // fully measured timeline — without this the buffered bar showed an
    // "unbuffered" tail on downloaded chapters until every sentence had been
    // replayed. Read once the manifest is registered: until then a changed one
    // still gives the old sentences' durations.
    await this.#hydrateTimelineDurations(timeline, spoken, sectionIndex, registered);
  }

  // Whether a sentence of the page reads as the one listed at this ordinal. A
  // sentence that runs on into Translation's text doesn't, and neither does
  // one translated after the section was listed.
  #isListedText(ordinal: number, range: Range): boolean {
    return this.#manifestTexts[ordinal] === normalizeSpace(bookText(range));
  }

  async #hydrateTimelineDurations(
    timeline: SectionTimeline,
    sentences: TimelineSentence[],
    sectionIndex: number,
    registered: void | Promise<void>,
  ): Promise<void> {
    try {
      await registered;
      const roles = this.getRoles?.() ?? this.#roles;
      const roleVoices = roles?.enabled
        ? roles.characters.flatMap(({ voices }) => Object.values(voices))
        : [];
      const durations = await this.ttsClient.getSectionDurations?.(sectionIndex, roleVoices);
      if (!durations?.size) return;
      // A section change or voice switch rebuilt the timeline meanwhile.
      if (this.#sectionTimeline !== timeline) return;
      const applied = hydrateProvisionalDurations(
        this.ttsClient.getVoiceId(),
        sentences,
        durations,
      );
      if (applied > 0) timeline.refresh();
    } catch {
      // Cache is best-effort; the timeline keeps its estimates.
    }
  }

  // Build a downloader for headless pre-synthesis, or null when the Edge
  // client has no cache to download into. The enumerator replays the exact
  // live pipeline (per-block SSML -> preprocess -> parseSSMLMarks) on a FRESH
  // document + TTS instance per section, so it never disturbs live playback,
  // and labels sentences identically to ensureTimeline so packs written here
  // and by playback share one manifest.
  // Downloads synthesize with the engine the reader listens with: Readest
  // Voice or a custom service when one is active, Edge otherwise.
  #downloadClient(): BufferedTTSClient {
    if (this.ttsClient === this.ttsReadestClient) return this.ttsReadestClient;
    if (this.ttsClient === this.ttsCustomClient) return this.ttsCustomClient;
    return this.ttsEdgeClient;
  }

  // Library downloads need only the remembered synthetic voice, never a
  // playback session, media overlay, or the system speech engine.
  async initDownloads(lang: string) {
    const preferred = TTSUtils.getPreferredClient(lang);
    const storage = this.#cacheStore?.canStoreDownloads();
    this.ttsLang = lang;
    for (const client of [this.ttsReadestClient, this.ttsCustomClient, this.ttsEdgeClient]) {
      if (client !== this.ttsEdgeClient && client.name !== preferred) continue;
      const [available, initialized] = await Promise.all([
        storage,
        withinEngineTimeout(client.init(), false),
      ]);
      if (!available) break;
      if (!initialized) continue;
      client.setPrimaryLang(lang);
      const voice = await client.selectDownloadVoice(this.ttsTargetLang || lang);
      if (!voice) continue;
      this.ttsClient = client;
      return { provider: client.providerLabel, voice };
    }
    throw new Error('Audio downloads unavailable');
  }

  // A quick dismissal can race the initial status read. A closed OPFS
  // handle cannot serve the remaining queries in that read.
  #downloadQueries = new Set<Promise<unknown>>();

  async #trackQuery<T>(query: Promise<T>) {
    this.#downloadQueries.add(query);
    try {
      return await query;
    } finally {
      this.#downloadQueries.delete(query);
    }
  }

  async closeDownloads() {
    await Promise.allSettled(this.#downloadQueries);
    await this.#downloadClient().closeProvider();
  }

  canDownload(): boolean {
    return this.#downloadClient().canDownload();
  }

  // The sentences of a section a chapter download synthesizes, read from a
  // fresh copy of the section, so never the text Translation adds to the page.
  // Listening registers them too when its page differs from the book.
  async #listSection(
    sectionIndex: number,
    client: TTSClient,
  ): Promise<DownloadableSentence[] | null> {
    const section = this.view.book.sections?.[sectionIndex];
    if (!section?.createDocument) return null;
    try {
      // Same transformed document as live playback, or the synthesized
      // text (and its cache keys) would diverge from what gets spoken.
      const doc = await this.#createSectionDoc(section);
      const { TTS, getSentences } = await import('foliate-js/tts.js');
      await client.settleCapabilities?.(this.#speechLang());
      const inPassages = !!client.getCapabilities().paragraphMarks;
      const textWalker = await this.#loadTextWalker(() => inPassages);
      const nodeFilter = this.#createNodeFilter();
      let granularity: TTSGranularity = this.view.language.isCJK ? 'sentence' : 'word';
      const supported = client.getGranularities();
      if (!supported.includes(granularity)) granularity = supported[0]!;

      const speakable: SectionMark[] = [];
      for (const entry of getSentences(doc, textWalker, nodeFilter, granularity)) {
        if (isSpeakable(entry.range.toString())) speakable.push(manifestMark(entry));
      }
      // Per-sentence language + preprocessed text: identical to what
      // playback synthesizes, so the computed cache keys match. A no-op
      // highlighter: this throwaway instance only generates SSML and must
      // never draw on the live view.
      const tts = new TTS(doc, textWalker, nodeFilter, () => {}, granularity);
      // Marks by the label of their sentence, as playback locates them. A
      // sentence can have several (an <em> it starts in, or a span in
      // another language, splits it) or none (Read Aloud text left it out).
      const parts = new Map<string, SentencePart[]>();
      let raw = tts.start();
      for (let blockIndex = 0; raw; blockIndex++) {
        const ssml = await this.#preprocessSSML(raw, true, sectionIndex);
        const marks = ssml ? parseSSMLMarks(ssml, this.ttsLang || 'en').marks : [];
        for (const mark of (await client.joinMarks?.(marks)) ?? marks) {
          const label = `${blockIndex}:${mark.name}`;
          const { language: lang, text, voice, passage } = mark;
          const part = { lang, text, voice, passage };
          parts.set(label, [...(parts.get(label) ?? []), part]);
        }
        raw = tts.next();
      }
      // The sentences with something to say, with contiguous ordinals so
      // the manifest is exactly what gets recorded.
      const out: DownloadableSentence[] = [];
      for (const sentence of speakable) {
        const sentenceParts = parts.get(sentence.label);
        if (sentenceParts) out.push({ ordinal: out.length, mark: sentence, parts: sentenceParts });
      }
      return out;
    } catch (err) {
      console.warn('TTS enumeration failed for section', sectionIndex, err);
      return null;
    }
  }

  // The paragraphs of a section as they are read, for finding who says what no
  // name next to it tells.
  async listDialogue(sectionIndex: number): Promise<Dialogue[]> {
    const section = this.view.book.sections?.[sectionIndex];
    if (!section?.createDocument) return [];
    const doc = await this.#createSectionDoc(section);
    const { TTS } = await import('foliate-js/tts.js');
    const { textWalker } = await import('foliate-js/text-walker.js');
    const tts = new TTS(doc, textWalker, this.#createNodeFilter(), () => {}, 'sentence');
    const characters = this.getRoles?.()?.characters ?? [];
    const paragraphs: Dialogue[] = [];
    for (let ssml = tts.start(); ssml; ssml = tts.next()) {
      paragraphs.push(readDialogue(this.#readAloudText(ssml), characters));
    }
    return paragraphs;
  }

  getTTSDownloader(): TTSDownloader | null {
    const client = this.#downloadClient();
    if (!client.canDownload()) return null;
    const enumerator: SectionEnumerator = {
      enumerateSection: (sectionIndex: number) => this.#listSection(sectionIndex, client),
    };
    return new TTSDownloader(enumerator, client);
  }

  // Per-section download status keyed by section index, for the podcast UI.
  async getSectionCacheStatuses() {
    return this.#trackQuery(this.#downloadClient().getSectionCacheStatuses());
  }

  async getCacheBytes() {
    return this.#trackQuery(this.#downloadClient().getCacheBytes());
  }

  async beginDownloadSections(sections: number[]) {
    await this.#downloadClient().beginDownloadSections(sections);
  }

  async completeDownloadSections(sections: number[]) {
    await this.#downloadClient().completeDownloadSections(sections);
  }

  async cancelDownloadSections(sections: number[]) {
    await this.#downloadClient().cancelDownloadSections(sections);
  }

  async clearDownloads() {
    await this.#trackQuery(this.#downloadClient().clearDownloads());
  }

  // Whether the active client can ever produce a timeline — it needs a real
  // audio clock. The scrubber renders a reserved disabled slot while true and
  // info is still null, and hides entirely while false.
  supportsPlaybackInfo(): boolean {
    return this.ttsClient.getCapabilities().mediaClock;
  }

  #parseMarks(ssml: string) {
    return this.narrationActive
      ? parseSSMLMarks(ssml, undefined, { keepPunctuationMarks: true })
      : parseSSMLMarks(ssml);
  }

  // A recording with chapter-level text timing only (a paired audiobook) has
  // no sentences or paragraphs to step by: its marks ARE chapters, so the
  // sentence step used to skip a whole chapter. The transport moves by audio
  // instead — the small step is the audiobook player's time skip
  // (SKIP_FORWARD_SEC / SKIP_BACKWARD_SEC of recording), the large step walks
  // the reachable audiobook chapters, those a mapped chapter's clip covers
  // (#5863).
  usesAudioTransport(): boolean {
    const capabilities = this.ttsClient.getCapabilities();
    return capabilities.mediaClock && capabilities.textHighlight === false;
  }

  // PDF text has no paragraphs: Read Aloud reads a PDF page's text layer one
  // sentence at a time, so a paragraph step would repeat the sentence step.
  // The large step moves by page (a PDF page is a section) instead.
  stepsByPage(): boolean {
    return !!this.#ttsDoc?.querySelector('.textLayer');
  }

  supportsNarrationTimeSkip(): boolean {
    const { continuousTimeline, mediaClock, textHighlight } = this.ttsClient.getCapabilities();
    return continuousTimeline === true && mediaClock && textHighlight !== false;
  }

  // Whether the active engine aligns audio to the text closely enough to drive
  // the lyric view: a media clock to seek with AND real per-sentence timing.
  // A chapter-only audiobook pairing has the clock but no sentence alignment,
  // so it keeps the plain cover player, as do the direct-speak engines (#5755).
  supportsLyrics(): boolean {
    const capabilities = this.ttsClient.getCapabilities();
    return capabilities.mediaClock && capabilities.textHighlight !== false;
  }

  // The recording being read. Its timeline holds clips, which can be single
  // words, so the lyric view maps its lines (sentences) to and from them.
  get #narratedSection(): MediaOverlaySection | null {
    return this.narrationActive ? this.#mediaOverlaySection : null;
  }

  #lyricOfTimelineIndex(index: number): number {
    return this.#narratedSection?.sentenceIndexOf(index) ?? index;
  }

  #timelineIndexOfLyric(index: number): number {
    const narration = this.#narratedSection;
    return narration ? (narration.sentences[index]?.firstPar ?? -1) : index;
  }

  // The sentences of the section now playing, as display lines. Section-scoped
  // exactly like the scrubber: one chapter is one lyric sheet.
  // With Multi-role Narration, `speakers` has whom to name above each: none
  // where nobody speaks, or they go on from the line before.
  async getLyrics(): Promise<{
    sectionIndex: number;
    sheet: number;
    lines: string[];
    speakers?: Speech[][];
  } | null> {
    if (!this.supportsLyrics()) return null;
    const timeline = await this.ensureTimeline();
    if (!timeline || timeline.length === 0) return null;
    const narration = this.#narratedSection;
    const lines: string[] = [];
    for (let i = 0; i < (narration?.sentences.length ?? timeline.length); i++) {
      const sentence = narration ? narration.sentences[i] : timeline.sentenceAt(i);
      const lyric = narration ? undefined : timeline.sentenceAt(i)?.lyric;
      lines.push(normalizeLyricText(lyric ?? sentence?.text ?? ''));
    }
    const sectionIndex = this.#ttsSectionIndex;
    const sheet = this.#ttsDocSheet;
    const speech = await this.#listSpeech();
    let last: Speech[] = [];
    const speakers =
      speech &&
      lines.map((_, i) => {
        const { blockIndex, markName } = timeline.sentenceAt(i)!;
        const said = [...(speech.get(`${blockIndex}:${markName}`) ?? [])];
        const goesOn = said.length === last.length && said.every((each, at) => each === last[at]);
        last = said;
        return goesOn ? [] : said;
      });
    return { sectionIndex, sheet, lines, speakers };
  }

  // What is said in the sentences of the page, by their labels, as they are read.
  async #listSpeech(): Promise<Map<string, Set<Speech>> | undefined> {
    const roles = this.getRoles?.() ?? this.#roles;
    const doc = this.#ttsDoc;
    if (!doc || this.narrationActive || !roles?.enabled) return;
    const known = await this.#loadSpeakers(this.#ttsSectionIndex);
    const { TTS } = await import('foliate-js/tts.js');
    const textWalker = await this.#loadTextWalker();
    const tts = new TTS(doc, textWalker, this.#ttsNodeFilter, () => {}, this.#ttsGranularity);
    const speech = new Map<string, Set<Speech>>();
    let ssml = tts.start();
    for (let blockIndex = 0; ssml; blockIndex++) {
      const byMark = speechByMark(this.#readAloudText(ssml), roles.characters, known);
      for (const [mark, said] of byMark) speech.set(`${blockIndex}:${mark}`, said);
      ssml = tts.next();
    }
    return speech;
  }

  // What the reader and the AI say of a section's speakers.
  async #loadSpeakers(sectionIndex: number): Promise<KnownSpeakers> {
    if (!this.appService || !this.bookKey) return {};
    return loadSectionSpeakers(this.appService, this.bookKey.split('-')[0]!, sectionIndex);
  }

  // Ordinal of the sentence now sounding, or -1 while nothing is located —
  // same resolution order as getPlaybackInfo (live index, else the last range).
  getCurrentLyricIndex(): number {
    const timeline = this.#sectionTimeline;
    if (!timeline || this.#timelineSectionIndex !== this.#ttsSectionIndex) return -1;
    let index = this.#currentSentenceIndex;
    if (index < 0) {
      const range = this.#getTts()?.getLastRange();
      index = range ? timeline.indexOfRange(range) : -1;
    }
    return this.#lyricOfTimelineIndex(index);
  }

  // Playing, but nothing audible for a while: synthesis, network, decode, or
  // a recording still loading. Drives the spinner in the lyric play button.
  isBuffering(): boolean {
    return (
      this.#awaitingAudioSince !== null &&
      this.state === 'playing' &&
      Date.now() - this.#awaitingAudioSince >= BUFFERING_SHOWN_AFTER_MS
    );
  }

  // Start speaking at a lyric line. Unlike the scrubber's seek this always
  // plays — its only caller is the play button on the line under the reader's
  // finger, and that button means "read from here".
  async seekToLyric(line: number): Promise<void> {
    this.clearSeekPreview();
    await this.initViewTTS();
    const timeline = await this.ensureTimeline();
    const index = this.#timelineIndexOfLyric(line);
    const sentence = timeline?.sentenceAt(index);
    if (!sentence) return;
    // Same handover rule as seekToTime: a live session hands over to the
    // utterance started below, a parked one is really stopped first.
    await this.stop(this.state === 'playing');
    await this.#resumeAt({ index, withinMediaSec: 0 }, sentence.range, true);
  }

  // Where a lyric line sits in the book, for the page readout on the seek row.
  // Resolved through the same CFI -> location machinery the footer uses, so the
  // number the reader sees while dragging matches the one they left behind.
  async getLyricPage(line: number): Promise<PageInfo | null> {
    const timeline = this.#sectionTimeline;
    if (!timeline || this.#timelineSectionIndex !== this.#ttsSectionIndex) return null;
    const sentence = timeline.sentenceAt(this.#timelineIndexOfLyric(line));
    if (!sentence) return null;
    try {
      const cfi = this.view.getCFI(this.#ttsSectionIndex, sentence.range);
      const progress = await this.view.getCFIProgress(cfi);
      if (!progress) return null;
      // Fixed-layout books count pages by section, matching FooterBar.
      return this.view.book?.rendition?.layout === 'pre-paginated'
        ? progress.section
        : progress.location;
    } catch {
      return null;
    }
  }

  // Whether the active client supports the inter-sentence gap control.
  supportsGapControl(): boolean {
    return this.ttsClient.getCapabilities().gapControl;
  }

  // Passthrough to the Edge client's inter-sentence gap. ttsEdgeClient is
  // always a constructed instance, whether or not it's the currently active
  // client (same as supportsPlaybackInfo/supportsGapControl's comparison).
  setSentenceGap(sec: number): void {
    this.ttsEdgeClient.setSentenceGap(sec);
    this.ttsReadestClient.setSentenceGap(sec);
    this.ttsCustomClient.setSentenceGap(sec);
    this.ttsNeuTTSClient?.setSentenceGap(sec);
  }

  // Paragraph-to-paragraph gap of every synthesized voice, in wall-clock
  // seconds at the current rate. See DEFAULT_PARAGRAPH_GAP_SEC and
  // #delayParagraphGap for where it's applied.
  setParagraphGap(sec: number): void {
    this.#paragraphGapSec = sec;
    // The buffered client needs it too: it schedules this pause as silence on
    // its own audio clock rather than letting #delayParagraphGap sleep for it.
    this.ttsEdgeClient.setParagraphGap(sec);
    this.ttsReadestClient.setParagraphGap(sec);
    this.ttsCustomClient.setParagraphGap(sec);
    this.ttsNeuTTSClient?.setParagraphGap(sec);
  }

  // Abortable delay inserted before auto-advancing to the next paragraph.
  // Already scaled for the rate before it gets here (see scaleGapForRate), so
  // this waits it out as given. Races against `signal` so a stop()/pause()
  // during the gap resolves immediately instead of leaving a stray forward()
  // to fire afterward.
  //
  // Skipped entirely for a continuous timeline (recorded narration): the audio
  // for the next paragraph is the same recording playing on, so padding it adds
  // silence the narrator did not leave and pushes the highlight behind the voice.
  async #delayParagraphGap(signal: AbortSignal): Promise<void> {
    const capabilities = this.ttsClient.getCapabilities();
    if (capabilities.continuousTimeline) return;
    // A system voice (the OS renders the audio) takes its own ~0.2-0.6 s to
    // start every utterance, which already reads as a pause. Sleeping the gap
    // on top made paragraph starts pause about twice as long as with any other
    // engine (#8037).
    if (!capabilities.gapControl) return;
    // Already scheduled as silence on the client's own audio clock, with the
    // next paragraph's synthesis and decode running inside it. Sleeping here
    // too would play the pause twice and put that latency back on top (#5750).
    if (capabilities.scheduledGaps) return;
    const ms = this.#paragraphGapSec * 1000;
    if (ms <= 0 || signal.aborted) return;
    await new Promise<void>((resolve) => {
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  // The clock's offset into the current sentence. Naming the sentence lets a
  // stopped recording say where it is parked.
  #currentChunkPosition(index = this.#currentSentenceIndex): number | null {
    const markName =
      index >= 0 ? this.#mediaOverlaySection?.pars[index]?.markName : this.#lastSetMark?.name;
    return this.ttsClient.getChunkPosition?.(markName) ?? null;
  }

  // Position/duration of the current section playback at the current rate.
  // Null while no timeline exists (non-Edge client, timeline not yet built,
  // or nothing located yet) — the UI reserves a disabled slot for that state.
  // `exact`: the durations are the recording's own, not estimates.
  getPlaybackInfo(): {
    position: number;
    duration: number;
    measuredFraction: number;
    exact?: boolean;
  } | null {
    if (!this.ttsClient.getCapabilities().mediaClock) return null;
    const timeline = this.#sectionTimeline;
    if (!timeline || this.#timelineSectionIndex !== this.#ttsSectionIndex) return null;
    // A client whose voices load asynchronously resolves its voice only when
    // the first sentence plays, after the timeline was built: measured
    // durations are keyed by that voice. A no-op once they match.
    timeline.setVoice(this.ttsClient.getVoiceId());
    const duration = timeline.getDuration();
    if (!Number.isFinite(duration) || duration <= 0) return null;
    let index = this.#currentSentenceIndex;
    if (index < 0) {
      const range = this.#getTts()?.getLastRange();
      index = range ? timeline.indexOfRange(range) : -1;
    }
    if (index < 0) return null;
    const within = this.#currentChunkPosition(index) ?? 0;
    return {
      position: timeline.positionAt(index, within),
      duration,
      // The buffer bar: how far synthesized audio reaches past this sentence.
      measuredFraction: timeline.getBufferedFraction(index),
      ...(this.narrationActive ? { exact: true } : {}),
    };
  }

  // Live preview of the sentence under a scrubber drag, without touching
  // playback or session state: navigate the view along the same follow path
  // as playback highlights (preview-flagged so it doesn't stamp ttsLocation)
  // and draw a preview overlay at the target sentence. Synchronous on
  // purpose — the scrubber only renders once playback info (and thus the
  // timeline) exists, and a drag fires this at a 100ms cadence.
  previewSeekTime(seconds: number): void {
    if (!this.#attached) return;
    const timeline = this.#sectionTimeline;
    if (!timeline || this.#timelineSectionIndex !== this.#ttsSectionIndex) return;
    const target = timeline.sentenceAtTime(seconds);
    if (!target) return;
    const range = this.#rangeAtSeekTarget(target.sentence, target.withinMediaSec);
    try {
      const cfi = this.view.getCFI(this.#ttsSectionIndex, range);
      this.dispatchEvent(new CustomEvent('tts-highlight-mark', { detail: { cfi, preview: true } }));
    } catch {}
    this.#drawSeekPreview(range);
  }

  #drawSeekPreview(range: Range) {
    if (this.ttsClient.getCapabilities().textHighlight === false) return;
    const content = this.#getSpeakingContent();
    if (!content) return;
    const { doc, index, overlayer } = content;
    if (!doc || index === undefined || index !== this.#ttsSectionIndex) return;
    try {
      const cfi = this.view.getCFI(index, expandRangeOverRuby(range));
      const visibleRange = this.view.resolveCFI(cfi).anchor(doc);
      if (!visibleRange) return;
      const { style, color } = this.options;
      overlayer?.remove(SEEK_PREVIEW_KEY);
      overlayer?.add(
        SEEK_PREVIEW_KEY,
        visibleRange,
        Overlayer[style],
        this.#getOverlayOptions(doc, visibleRange, color),
      );
    } catch {}
  }

  clearSeekPreview() {
    if (!this.#attached) return;
    const contents = this.view.renderer.getContents() as { overlayer?: Overlayer }[];
    for (const { overlayer } of contents) {
      overlayer?.remove(SEEK_PREVIEW_KEY);
    }
  }

  // A paired audiobook has only chapter-level timing. Convert the scrubber's
  // exact audio offset into the same proportional one-character text location
  // used by live playback, while precisely timed narration stays par-snapped.
  #rangeAtSeekTarget(sentence: TimelineSentence, withinMediaSec: number): Range {
    if (this.ttsClient.getCapabilities().textHighlight !== false) return sentence.range;
    const duration = sentence.duration;
    const length = rangeTextExcludingInert(sentence.range).length;
    if (!duration || !Number.isFinite(duration) || length <= 1) return sentence.range;
    const fraction = Math.min(Math.max(withinMediaSec / duration, 0), 1);
    const offset = Math.min(Math.floor(fraction * length), length - 1);
    return getTextSubRange(sentence.range, offset, offset + 1) ?? sentence.range;
  }

  #dispatchSeekLocation(range: Range) {
    try {
      const cfi = this.view.getCFI(this.#ttsSectionIndex, range);
      this.dispatchEvent(new CustomEvent('tts-highlight-mark', { detail: { cfi } }));
      this.#dispatchPosition(cfi, 'sentence');
    } catch {}
  }

  // Seek through the same navigation machinery as prev/next so highlighting
  // and page-follow stay on the target sentence. A continuous recording can
  // also start exactly at the requested offset inside that sentence.
  async seekToTime(seconds: number): Promise<void> {
    this.clearSeekPreview();
    await this.initViewTTS();
    const timeline = await this.ensureTimeline();
    if (!timeline) return;
    const target = timeline.sentenceAtTime(seconds);
    if (!target) return;
    const range = this.#rangeAtSeekTarget(target.sentence, target.withinMediaSec);
    if (
      target.index === this.#currentSentenceIndex &&
      this.ttsClient.getCapabilities().continuousTimeline &&
      (await this.ttsClient.seekToChunkPosition?.(target.withinMediaSec))
    ) {
      this.#dispatchSeekLocation(range);
      return;
    }
    const isPlaying = this.state === 'playing';
    // While playing, this is a handover to the utterance about to be spoken
    // below; only a stopped session should actually be silenced here.
    await this.stop(isPlaying);
    if (!isPlaying) this.state = 'forward-paused';
    await this.#resumeAt(target, range, isPlaying);
  }

  // Continue (or park a paused session) at a timeline target once the current
  // utterance has been stopped.
  async #resumeAt(
    target: { index: number; withinMediaSec: number },
    range: Range,
    isPlaying: boolean,
  ): Promise<void> {
    this.#currentSentenceIndex = target.index;
    const ssml = this.#getTts()?.from(range);
    const { continuousTimeline, textHighlight } = this.ttsClient.getCapabilities();
    if (continuousTimeline || textHighlight === false) {
      this.ttsClient.setNextChunkPosition?.(target.withinMediaSec);
    }
    await this.#handleNavigationWithSSML(ssml, isPlaying);
    if (!isPlaying) this.reapplyCurrentHighlight();
  }

  // Move through the recording by a span of recording seconds. The timeline
  // counts seconds at the playback rate, so the span is scaled back first.
  // Skips run one after another: a tap before the previous seek has landed
  // starts from where that seek went, not from the old position.
  seekBy(seconds: number): Promise<void> {
    const run = this.#seekByQueue.then(() => this.#seekBy(seconds));
    this.#seekByQueue = run.catch(() => undefined);
    return run;
  }

  async #seekBy(seconds: number): Promise<void> {
    await this.initViewTTS();
    await this.ensureTimeline();
    const info = this.getPlaybackInfo();
    if (!info) return;
    let target = info.position + seconds / this.ttsRate;
    const reachesBack =
      target < 0 &&
      (!!this.#adjacentChunkAnchor(-1) ||
        this.#findNarratedSection(this.view.book, this.#ttsSectionIndex - 1, -1) >= 0);
    if (!reachesBack) {
      await this.seekToTime(target);
      return;
    }

    const isPlaying = this.state === 'playing';
    await this.stop(isPlaying);
    // Pause, Play and Stop can all come while a section loads: keep the state
    // they act on, and read it again once the section is there.
    this.state = isPlaying ? 'playing' : 'backward-paused';
    let opened = this.#ttsSectionIndex;
    while (target < 0 && (await this.#initTTSForPrevSection())) {
      const duration = (await this.ensureTimeline())?.getDuration() ?? 0;
      if (duration > 0) opened = this.#ttsSectionIndex;
      target += duration;
    }
    if ((this.state as TTSState) === 'stopped') return;
    // Don't stay in one with nothing to read: a cover, or unusable narration.
    if (this.#ttsSectionIndex !== opened) await this.#initTTSForSection(opened);
    const located = (await this.ensureTimeline())?.sentenceAtTime(target);
    if (!located) return;
    const playing = (this.state as TTSState) === 'playing';
    // Not 'paused', which Play would resume: there is no utterance to resume.
    if (!playing) this.state = 'backward-paused';
    const range = this.#rangeAtSeekTarget(located.sentence, located.withinMediaSec);
    await this.#resumeAt(located, range, playing);
  }

  // The recording position now sounding: the clip of the current mark plus
  // the clock's offset into it.
  #narrationPosition(): { audioHref: string; seconds: number } | null {
    const timeline = this.#sectionTimeline;
    const section = this.#mediaOverlaySection;
    if (!timeline || !section || this.#timelineSectionIndex !== this.#ttsSectionIndex) return null;
    let index = this.#currentSentenceIndex;
    if (index < 0) {
      const range = this.#getTts()?.getLastRange();
      index = range ? timeline.indexOfRange(range) : -1;
    }
    const par = section.pars[index];
    if (!par) return null;
    return {
      audioHref: par.audioHref,
      seconds: par.clipBegin + (this.#currentChunkPosition(index) ?? 0),
    };
  }

  // Timeline seconds of a recording position inside the current section, or
  // null when no clip of the section plays it.
  #sectionTimeAt(audioHref: string, seconds: number): number | null {
    const timeline = this.#sectionTimeline;
    const section = this.#mediaOverlaySection;
    if (!timeline || !section) return null;
    const index = section.pars.findIndex(
      (par) => par.audioHref === audioHref && par.clipBegin <= seconds && seconds < par.clipEnd,
    );
    return index < 0 ? null : timeline.positionAt(index, seconds - section.pars[index]!.clipBegin);
  }

  // Skip to the adjacent reachable audiobook chapter (narratedAudioChapters:
  // the ones a mapped chapter's clip covers, often finer than the EPUB's TOC;
  // audio before the first mapped chapter is not among them). A chapter inside
  // the section already playing is a plain seek; one narrated by another
  // section navigates there first — the page turns only when the recording
  // moves to a different mapped chapter.
  async #stepAudioChapter(direction: 1 | -1): Promise<void> {
    await this.initViewTTS();
    await this.ensureTimeline();
    const association = this.#pairedAudiobook;
    const current = this.#narrationPosition();
    if (!association || !current) return;
    const chapters = narratedAudioChapters(this.view.book, association);
    const target = adjacentAudioChapter(chapters, current.audioHref, current.seconds, direction);
    if (!target) {
      if (direction < 0 && chapters[0] && current.audioHref === chapters[0].audioHref) {
        const seconds = this.#sectionTimeAt(chapters[0].audioHref, chapters[0].chapter.start);
        if (seconds !== null) await this.seekToTime(seconds);
      }
      return;
    }
    if (target.sectionIndex === this.#ttsSectionIndex) {
      const seconds = this.#sectionTimeAt(target.audioHref, target.chapter.start);
      if (seconds !== null) await this.seekToTime(seconds);
      return;
    }
    const isPlaying = this.state === 'playing';
    await this.stop(isPlaying);
    if (!isPlaying) this.state = direction > 0 ? 'forward-paused' : 'backward-paused';
    if (!(await this.#initTTSForSection(target.sectionIndex))) return;
    await this.#startSectionAt(target, isPlaying);
  }

  async #startSectionAt(target: NarratedAudioChapter, isPlaying: boolean): Promise<void> {
    const timeline = await this.ensureTimeline();
    const seconds = this.#sectionTimeAt(target.audioHref, target.chapter.start);
    const located = seconds === null ? null : timeline?.sentenceAtTime(seconds);
    if (!located) {
      await this.#handleNavigationWithSSML(this.#getTts()?.start(), isPlaying);
      return;
    }
    const range = this.#rangeAtSeekTarget(located.sentence, located.withinMediaSec);
    await this.#resumeAt(located, range, isPlaying);
  }

  // A section too big to lay out whole is rendered in chunks (foliate-js
  // section-chunks.js), and the document read aloud is the rendered chunk,
  // which ends where the next chunk begins.
  #adjacentChunkAnchor(direction: 1 | -1): ((doc: Document) => Range) | null {
    return this.#ttsDoc ? adjacentChunkAnchor(this.#ttsDoc, direction) : null;
  }

  // Read on into the neighboring chunk of the section. The view goes there
  // even when the user has paged away: a chunk's text exists only once it is
  // rendered.
  async #initTTSForAdjacentChunk(direction: 1 | -1): Promise<boolean> {
    const anchor = this.#adjacentChunkAnchor(direction);
    if (!anchor) return false;
    const index = this.#ttsSectionIndex;
    await this.view.renderer.goTo({ index, anchor });
    return await this.#initTTSForSection(index);
  }

  // One section at a time, in the order asked for: a load finishing after a
  // newer one would put its text back in place of the newer one's. One that is
  // stuck (the view draws nothing while hidden) holds up the next for 3 s.
  #loadInTurn(load: () => Promise<boolean>): Promise<boolean> {
    const previous = this.#sectionLoad;
    // No section: the session was closed while this load waited.
    const next = () => (this.#ttsSectionIndex === -1 ? Promise.resolve(false) : load());
    const turn = previous
      ? Promise.race([previous, new Promise((resolve) => setTimeout(resolve, 3000))]).then(
          next,
          next,
        )
      : load();
    this.#sectionLoad = turn;
    const done = () => {
      if (this.#sectionLoad === turn) this.#sectionLoad = null;
    };
    turn.then(done, done);
    return turn;
  }

  #initTTSForNextSection(): Promise<boolean> {
    return this.#loadInTurn(() => this.#loadNextSection());
  }

  #initTTSForPrevSection(): Promise<boolean> {
    return this.#loadInTurn(() => this.#loadPrevSection());
  }

  async #loadNextSection(): Promise<boolean> {
    if (await this.#initTTSForAdjacentChunk(1)) return true;
    const nextIndex = this.#ttsSectionIndex + 1;
    const sections = this.view.book.sections;

    if (!sections || nextIndex >= sections.length) {
      return false;
    }

    if (!(await this.#initTTSForSection(nextIndex))) return false;
    // Until its first sentence is marked, all of the new section is unread.
    // Narration may have stepped past nextIndex to a narrated section.
    const index = this.#ttsSectionIndex;
    const doc = this.#hideTextAhead ? this.#getLiveSectionDoc(index) : undefined;
    const root = doc?.body ?? doc?.documentElement;
    if (doc && root) {
      const start = doc.createRange();
      start.setStart(root, 0);
      this.#applyAheadMask(start, index);
    }
    return true;
  }

  async #loadPrevSection(): Promise<boolean> {
    if (await this.#initTTSForAdjacentChunk(-1)) return true;
    const prevIndex = this.#ttsSectionIndex - 1;

    if (prevIndex < 0) {
      return false;
    }

    return await this.#initTTSForSection(prevIndex);
  }

  async #handleNavigationWithSSML(
    ssml: string | undefined,
    isPlaying: boolean,
    isAutoAdvance = false,
  ) {
    if (isPlaying) {
      this.#speak(ssml, false, isAutoAdvance);
    } else {
      if (ssml) {
        const { marks } = this.#parseMarks(ssml);
        if (marks.length > 0) {
          this.dispatchSpeakMark(marks[0]);
        }
      }
    }
  }

  // "Stop at end of chapter" mode: advance into the next section but leave it
  // unspoken. Unlike the duration timer (which means "I'm done" and tears the
  // player down), this mode is for chapter-by-chapter listening, so the panel
  // stays put and Play continues into the chapter now queued up.
  //
  // Two deliberate omissions:
  //   - No tts.start(). #initTTSForNextSection() built a fresh TTS instance
  //     with nothing current yet; priming its first mark here would be
  //     re-read by the tts.resume() that the public start() issues on Play,
  //     leaving the controls "playing" with no audio. Untouched, resume()'s
  //     own nothing-current -> next() fallback bootstraps the first paragraph.
  //   - No pause(). Nothing is speaking at this instant (the previous chunk
  //     finished), so its ttsClient.pause()/stop() fallback is dead weight.
  //     'forward-paused' rather than plain 'paused' because handleTogglePlay
  //     routes exact 'paused' to the lightweight ttsClient.resume() — a no-op
  //     when nothing was ever spoken — and everything else to start().
  //
  // Falls back to a full stop only at end of book, where there is nothing
  // left to pause on.
  async #stopAtChapterBoundary() {
    if (await this.#initTTSForNextSection()) {
      this.state = 'forward-paused';
      this.#syncAudioKeepAlive();
    } else {
      this.#terminate('ended');
      await this.stop();
    }
  }

  // Stepping back into a section starts at its end: its last paragraph, or by
  // mark its last sentence, rather than its opening (#7065). A closing block
  // with nothing to speak (a "***" divider) is passed over, or playback would
  // move straight on to the section it came from. Paused, the landing spot is
  // shown the way a step back within a section shows it.
  #fromEnd(byMark: boolean, paused: boolean): string | undefined {
    const tts = this.#getTts();
    let last: string | undefined;
    for (let ssml = tts?.next(); ssml; ssml = tts?.next()) last = ssml;
    while (last && !this.#parseMarks(last).marks.length) last = tts?.prev();
    const mark = byMark && last ? this.#parseMarks(last).marks.at(-1) : undefined;
    const ssml = mark && tts?.setMark(mark.name) ? tts.resume() : last;
    if (paused && ssml) this.dispatchSpeakMark(this.#parseMarks(ssml).marks[0]);
    return ssml;
  }

  async #handleNavigationWithoutSSML(
    initSection: () => Promise<boolean>,
    isPlaying: boolean,
    read = () => this.#getTts()?.start(),
    isAutoAdvance = false,
  ) {
    if (await initSection()) {
      // Play reads what the reader went to, not what was skipped before it.
      if (!isAutoAdvance) this.#skipping = false;
      const ssml = read();
      if (isPlaying) this.#speak(ssml, false, isAutoAdvance);
    } else {
      // No adjacent section in this direction: the session has run out of
      // content (end of book on forward, start of book on backward).
      this.#terminate('ended');
      await this.stop();
    }
  }

  async preloadSSML(ssml: string | undefined, signal: AbortSignal) {
    if (!ssml) return;
    const iter = await this.ttsClient.speak(ssml, signal, true);
    for await (const _ of iter);
  }

  async preloadNextSSML(count: number = 4) {
    const tts = this.#getTts();
    if (!tts) return;
    // A windowed engine takes preloads as hints it batches on a GPU worker that
    // is slower than an online voice: keep about three minutes of upcoming
    // paragraphs requested, however short they are, so the buffer never drains.
    const capabilities = this.ttsClient.getCapabilities();
    const byDuration = !!capabilities.windowedPrefetch;
    const maxCount = byDuration ? PRELOAD_MAX_PARAGRAPHS : count;
    const voiceId = this.ttsClient.getVoiceId();
    let seconds = 0;

    // Gather all next SSMLs and rewind synchronously to avoid a race condition:
    // tts.next() replaces TTS.#ranges (used by setMark() during playback).
    // If async gaps exist between next()/prev() calls, a concurrent #speak()
    // can dispatch marks against the wrong #ranges, causing incorrect highlights
    // and accidental page turns.
    const estimate = (ssml: string) =>
      estimateSentenceSeconds(ssml.replace(/<[^>]*>/g, ' '), this.ttsLang || 'en', voiceId);
    const section = this.#ttsSectionIndex;
    const rawSsmls: { ssml: string; section: number }[] = [];
    let sectionEnded = false;
    const reading = tts.getLastRange();
    for (let i = 0; i < maxCount; i++) {
      const ssml = tts.next();
      if (!ssml) {
        sectionEnded = true;
        break;
      }
      rawSsmls.push({ ssml, section });
      if (!byDuration) continue;
      seconds += estimate(ssml);
      if (seconds >= PRELOAD_AHEAD_SEC) break;
    }
    for (let i = 0; i < rawSsmls.length; i++) {
      tts.prev();
    }
    // next() and prev() forget the sentence being read, even when there is no
    // next block. Put it back, or "next sentence" starts from no sentence and
    // skips the rest of the block: in a chapter that is one block, the chapter.
    const last = this.#lastSetMark;
    if (reading && last && isSameRange(last.range, reading)) {
      this.#suppressMarkHighlight = true;
      tts.setMark(last.name);
      this.#suppressMarkHighlight = false;
    }

    // The document read ends inside the budget: carry on into what follows, so
    // moving on finds its opening already synthesized. In a chunked section
    // that is the next chunk, long before the chapter ends.
    const budgetLeft = () =>
      rawSsmls.length < maxCount && (!byDuration || seconds < PRELOAD_AHEAD_SEC);
    if ((byDuration || capabilities.preloadsAudio) && sectionEnded && budgetLeft()) {
      if (!this.#nextOpening || this.#nextOpening.after !== this.#ttsDoc) {
        const chunkAnchor = this.#adjacentChunkAnchor(1);
        const next = chunkAnchor ? section : section + 1;
        this.#nextOpening = {
          after: this.#ttsDoc,
          section: this.#ttsSectionIndex,
          next,
          ssmls: this.#sectionOpening(next, chunkAnchor ?? undefined),
          narration: chunkAnchor ? Promise.resolve(null) : this.#nextNarration(),
        };
      }
      // Offered again on every preload: the client takes it only once this
      // section's last audio file is playing (#7193).
      const opening = this.#nextOpening;
      await this.#offerNarration();
      for (const ssml of await opening.ssmls) {
        if (!budgetLeft()) break;
        rawSsmls.push({ ssml, section: opening.next });
        seconds += estimate(ssml);
      }
    }

    const ssmls: string[] = [];
    for (const raw of rawSsmls) {
      const ssml = await this.#preprocessSSML(raw.ssml, false, raw.section);
      if (!ssml) break;
      ssmls.push(ssml);
    }
    // In reading order, one after another: a windowed provider queues preloads
    // as they arrive, so the paragraph read next must reach it first.
    const { signal } = this.#preloadAbort;
    for (const ssml of ssmls) {
      await this.preloadSSML(ssml, signal);
    }
  }

  // Up to about PRELOAD_AHEAD_SEC of a section's opening paragraphs as raw
  // SSML, from a throwaway TTS over a fresh document (never the live one), the
  // same way the live session will produce them so preloads match playback.
  // `from` starts at a chunk instead: chunk documents keep the full section's
  // element indices, so its anchor resolves in the fresh document too.
  async #sectionOpening(sectionIndex: number, from?: (doc: Document) => Range): Promise<string[]> {
    const section = this.view.book.sections?.[sectionIndex];
    if (!section?.createDocument) return [];
    try {
      const doc = await this.#createSectionDoc(section);
      const { TTS } = await import('foliate-js/tts.js');
      const textWalker = await this.#loadTextWalker();
      const tts = new TTS(
        doc,
        textWalker,
        this.#createNodeFilter(),
        () => {},
        this.#ttsGranularity,
      );
      const voiceId = this.ttsClient.getVoiceId();
      const ssmls: string[] = [];
      let seconds = 0;
      const first = from ? tts.from(from(doc)) : tts.start();
      for (let raw = first; raw && ssmls.length < PRELOAD_MAX_PARAGRAPHS; raw = tts.next()) {
        ssmls.push(raw);
        const text = raw.replace(/<[^>]*>/g, ' ');
        seconds += estimateSentenceSeconds(text, this.ttsLang || 'en', voiceId);
        if (seconds >= PRELOAD_AHEAD_SEC) break;
      }
      return ssmls;
    } catch (err) {
      console.warn('TTS preload of an upcoming opening failed', sectionIndex, err);
      return [];
    }
  }

  // The recording playback moves on to: the next narrated section, stepping
  // over unnarrated ones the way the section change does.
  async #nextNarration(): Promise<MediaOverlaySection | null> {
    if (!this.narrationActive) return null;
    const book = this.view.book;
    const index = this.#findNarratedSection(book, this.#ttsSectionIndex + 1, 1);
    const section = index >= 0 ? book.sections?.[index] : null;
    if (!section?.createDocument) return null;
    try {
      const doc = await this.#createSectionDoc(section);
      return await this.#loadNarrationSection(this.view, index, doc);
    } catch (err) {
      console.warn('[TTS] loading the next narrated section failed', index, err);
      return null;
    }
  }

  // Hand the next section's recording to the narration client ahead of time,
  // so a native player can play on into it while JS is suspended (#7193).
  async #offerNarration(): Promise<void> {
    const opening = this.#nextOpening;
    const narration = await opening?.narration;
    if (!narration || this.stopAtChapterEnd) return;
    // Only from this section, with no chunk of it still to come. Its document
    // can be a new one: the reader may have been reopened on it.
    if (opening?.section !== this.#ttsSectionIndex || this.#adjacentChunkAnchor(1)) return;
    try {
      await this.ttsMediaOverlayClient.preloadSection(narration);
    } catch (err) {
      console.warn('[TTS] queueing the next narrated section failed', err);
    }
    // Asked to stop at the end of this one while the file was on its way.
    if (this.stopAtChapterEnd) await this.#withdrawNarration();
  }

  // Asleep under the screen lock, JS could not stop the player from reading on.
  async #withdrawNarration(): Promise<void> {
    try {
      await this.ttsMediaOverlayClient.withdrawSection();
    } catch (err) {
      console.warn('[TTS] taking back the next narrated section failed', err);
    }
  }

  // What its paragraph says ahead of SSML that starts partway through it (Play
  // after a pause, or one sentence at a time). Whose line it is can depend on
  // that. foliate gives a whole paragraph only on moving to it, so step off
  // this one and back, and return to the sentence being read.
  #textBefore(ssml: string): string {
    const rest = ssml.slice(ssml.indexOf('<mark'));
    const name = /^<mark name="([^"]+)"/.exec(rest)?.[1];
    const tts = this.#getTts();
    if (!name || name === '0' || !tts) return '';
    const reading = tts.getLastRange();
    const paragraph = tts.next() ? tts.prev() : tts.prev() ? tts.next() : tts.start();
    if (reading) {
      this.#suppressMarkHighlight = true;
      tts.setMark(name);
      this.#suppressMarkHighlight = false;
    }
    // The text between the tags, never rendered.
    const textOf = (part: string) =>
      unescapeXMLText(
        this.#readAloudText(part)
          .split(/<[^>]*>/)
          .join(''),
      );
    const all = textOf(paragraph ?? '');
    const ahead = textOf(ssml);
    return all.endsWith(ahead) ? all.slice(0, all.length - ahead.length) : '';
  }

  // The text of an SSML that is read, as the book has it.
  #readAloudText(ssml: string) {
    const text = ssml.replace(/<emphasis[^>]*>([^<]+)<\/emphasis>/g, '$1');
    return this.ttsTargetLang ? filterSSMLWithLang(text, this.ttsTargetLang) : text;
  }

  // `sectionIndex` is given for a paragraph that isn't the one being read.
  async #preprocessSSML(ssml?: string, forSynthesis = false, sectionIndex?: number) {
    if (!ssml) return;
    if (!forSynthesis && this.narrationActive) return ssml;
    if (this.getRoles) this.#roles = this.getRoles();
    const characters = this.#roles?.enabled ? this.#roles.characters : undefined;
    // Speakers come from the text that is read, and before the dashes some
    // languages set dialogue with are replaced.
    if (characters) {
      const before = sectionIndex === undefined ? this.#textBefore(ssml) : '';
      const known = await this.#loadSpeakers(sectionIndex ?? this.#ttsSectionIndex);
      ssml = this.#readAloudText(ssml);
      const lang = this.ttsTargetLang || parseSSMLLang(ssml, this.ttsLang);
      ssml = applyRoleVoices(ssml, characters, speechLangCode(lang), before, known);
    }

    ssml = ssml
      .replace(/<emphasis[^>]*>([^<]+)<\/emphasis>/g, '$1')
      .replace(/[–—]/g, ',')
      .replace('<break/>', ' ')
      .replace(/\.{3,}/g, '   ')
      .replace(/……/g, '  ')
      .replace(/\*/g, ' ')
      .replace(/·/g, ' ');

    if (this.ttsTargetLang && !characters) {
      ssml = filterSSMLWithLang(ssml, this.ttsTargetLang);
    }

    if (this.preprocessCallback) {
      ssml = await this.preprocessCallback(ssml);
    }

    if (this.#skipInlineAnnotations) {
      ssml = stripInlineReadingAnnotationsFromSSML(ssml);
    }

    return ssml;
  }

  async #waitForPlayback(signal: AbortSignal): Promise<boolean> {
    // Keep the utterance pending so Resume can keep both audio and highlights
    // going. Stop or another navigation cancels the pending utterance.
    while (!signal.aborted && this.state === 'paused') {
      await new Promise<void>((resolve) => {
        const finish = () => {
          this.removeEventListener('tts-state-change', onStateChange);
          signal.removeEventListener('abort', finish);
          resolve();
        };
        const onStateChange = () => {
          if (this.state !== 'paused') finish();
        };
        this.addEventListener('tts-state-change', onStateChange);
        signal.addEventListener('abort', finish, { once: true });
      });
    }
    return !signal.aborted && this.state === 'playing';
  }

  async #speak(
    ssml: string | undefined | Promise<string | undefined>,
    oneTime = false,
    isAutoAdvance = false,
    startsPaused?: () => boolean,
  ) {
    if (ssml && !oneTime) this.#enteredTts = this.#getTts();
    // A handover, not a stop: this clears the previous utterance so the next one
    // can start. Recorded narration stays rolling through it, because the next
    // utterance is the same recording playing on.
    await this.stop(true);
    this.#terminated = false;
    if (!isAutoAdvance) {
      this.#skipping = false;
      this.#heardCfi = null;
    }
    const abortController = new AbortController();
    this.#currentSpeakAbortController = abortController;
    const { signal } = abortController;

    this.#currentSpeakPromise = new Promise(async (resolve, reject) => {
      try {
        console.log('[TTS] speak');
        this.state = startsPaused?.() ? 'paused' : 'playing';
        this.#awaitingAudioSince = Date.now();
        this.#syncAudioKeepAlive();

        signal.addEventListener('abort', () => {
          resolve();
        });

        ssml = await ssml;
        if (ssml && !oneTime) ssml = await this.#markForVoice(ssml, signal);
        ssml = await this.#preprocessSSML(ssml);
        if (signal.aborted) return;
        if (
          ssml &&
          isAutoAdvance &&
          this.ttsClient.getPlaybackCatchUp &&
          !this.#stepsBySentence() &&
          !this.#loopB
        ) {
          const catchUp = await this.ttsClient.getPlaybackCatchUp(ssml, signal);
          if (signal.aborted) return;
          if (catchUp && catchUp !== 'past-section') {
            ssml = (await this.#preprocessSSML(this.#getTts()?.from(catchUp))) ?? ssml;
          }
          if (!(await this.#waitForPlayback(signal))) return;
          if (catchUp === 'past-section') {
            resolve();
            if (this.stopAtChapterEnd && !this.#adjacentChunkAnchor(1)) {
              await this.#stopAtChapterBoundary();
            } else {
              await this.#handleNavigationWithoutSSML(
                () => this.#initTTSForNextSection(),
                true,
                undefined,
                true,
              );
            }
            return;
          }
        }
        if (!ssml) {
          this.#nossmlCnt++;
          // FIXME: in case we are at the end of the book, need a better way to handle this
          if (this.#nossmlCnt < 10 && this.state === 'playing' && !oneTime) {
            resolve();
            if (this.stopAtChapterEnd && !this.#adjacentChunkAnchor(1)) {
              // This branch means the section has nothing (more) to say, so
              // the advance below would cross a chapter boundary on its own -
              // exactly what the mode exists to stop. Reached when Play is
              // pressed on an already-exhausted section (tts.resume() dry),
              // since a natural advance is gated earlier, in forward().
              await this.#stopAtChapterBoundary();
              return;
            }
            if (await this.#initTTSForNextSection()) {
              await this.forward(false, true);
            } else {
              // End of book: nothing left to speak.
              this.#terminate('ended');
              await this.stop();
            }
          }
          console.log('[TTS] no SSML, skipping for', this.#nossmlCnt);
          return;
        } else {
          this.#nossmlCnt = 0;
        }

        const { plainText, marks } = this.#parseMarks(ssml);
        // A step mode speaks one sentence per utterance, so the engine stops
        // exactly where the sentence does.
        const stepped = !oneTime && this.#stepsBySentence();
        if (!oneTime) {
          if (!plainText || marks.length === 0) {
            resolve();
            return await this.forward(false, true);
          } else {
            const start = () => this.dispatchSpeakMark(marks[0], true);
            const unheardMs = isAutoAdvance ? this.ttsClient.getUnheardMs?.() : 0;
            if (unheardMs || this.#skipping) {
              // The speakers still play the previous utterance, or it was skipped:
              // only the place in the text moves on. The audio can mark its start
              // before the timer.
              this.#suppressMarkHighlight = true;
              const range = this.#getTts()?.setMark(marks[0]!.name);
              this.#suppressMarkHighlight = false;
              if (range) this.#lastSetMark = { name: marks[0]!.name, range };
              const last = this.#lastSetMark;
              setTimeout(() => {
                if (!signal.aborted && this.#lastSetMark === last && !this.#skipping) start();
              }, unheardMs);
            } else {
              start();
            }
          }
          await this.preloadSSML(ssml, signal);
          // Which can have shown that its voice has to be sent sentences.
          const marked = await this.#markForVoice(ssml, signal);
          if (marked !== ssml) ssml = (await this.#preprocessSSML(marked)) ?? ssml;
        }
        if (signal.aborted) return;
        // Paused while the utterance loaded: the engine had nothing to pause
        // yet, so it would start over the paused controls.
        if (!(await this.#waitForPlayback(signal))) return;
        // Only the native client surfaces an offline engine failure as a
        // terminal 'error' code (Edge/Web throw, which the catch below handles).
        const canSkipOnError = this.ttsClient === this.ttsNativeClient;
        const iter = await this.ttsClient.speak(
          stepped ? truncateSSMLAfterMark(ssml, marks[0]!.name) : ssml,
          signal,
        );
        let lastCode;
        let lastMessage: string | undefined;
        // A step mode switched on mid-paragraph still has to stop where the
        // sentence now sounding ends: on its 'end' (engines that speak mark by
        // mark), or else at the next sentence's boundary.
        let sentenceMark: string | undefined;
        let sentenceRange: Range | undefined;
        let stepAfter: { range?: Range; advance: boolean; endedPaused?: boolean } | null = null;
        // Sentences are fetched ahead of the voice, so one can be skipped before
        // those in front of it are heard.
        const orderOf = (name?: string) => marks.findIndex((m) => m.name === name);
        let skippedAt = -1;
        let preloadedNext = false;
        const preloadNext = () => {
          if (preloadedNext || oneTime || signal.aborted) return;
          preloadedNext = true;
          void this.preloadNextSSML();
        };
        // Or once this paragraph is slow to become audible (uncached audio
        // waits on the network; the next paragraphs should not).
        const preloadTimer = setTimeout(preloadNext, PRELOAD_NEXT_AFTER_MS);
        signal.addEventListener('abort', () => clearTimeout(preloadTimer), { once: true });
        for await (const { code, mark, message, skipped } of iter) {
          // Anything the iterator yields means the client is done waiting:
          // 'boundary' is the first audible chunk, 'end'/'error' resolve the
          // wait the other way.
          this.#awaitingAudioSince = null;
          if (signal.aborted) {
            resolve();
            return;
          }
          lastCode = code;
          lastMessage = message;
          if (code === 'boundary') this.#heardCfi = this.#shownCfi;
          // Sentences the service refused were shown as they were passed over.
          if (code === 'error' && skipped) this.#shownCfi = this.#heardCfi;
          if (skipped) {
            this.#skipping = true;
            skippedAt = orderOf(mark);
          } else if (code === 'boundary' && orderOf(mark) > skippedAt) {
            this.#skipping = false;
          }
          // A system voice plays out a sentence paused near its end.
          const endedPaused = code === 'end' && (this.state as TTSState) === 'paused';
          if (oneTime || (this.state !== 'playing' && !endedPaused)) continue;
          // Once this paragraph is audible: stepping through the next ones is
          // synchronous DOM work that would otherwise sit in the pause before it.
          clearTimeout(preloadTimer);
          preloadNext();
          if (code === 'end') {
            const range = this.#getTts()?.getLastRange();
            if (this.#stopsAfter(range)) {
              stepAfter = { range, advance: true, endedPaused };
              break;
            }
          } else if (code === 'boundary' && mark !== sentenceMark) {
            if (sentenceMark !== undefined && this.#stopsAfter(sentenceRange)) {
              stepAfter = { range: sentenceRange, advance: false };
              break;
            }
            sentenceMark = mark;
            sentenceRange = this.#getTts()?.getLastRange();
          }
        }

        // The next utterance after one that ended while paused waits for Play, and
        // so does the stop after an error.
        const waits = lastCode === 'end' || (lastCode === 'error' && !canSkipOnError);
        if (waits && !oneTime && !(await this.#waitForPlayback(signal))) return;
        if (stepAfter) {
          this.#consecutiveSpeakErrors = 0;
          resolve();
          const { range, advance, endedPaused } = stepAfter;
          await this.#afterSentence(range, advance, signal, endedPaused);
        } else if (lastCode === 'end' && this.state === 'playing' && !oneTime) {
          this.#consecutiveSpeakErrors = 0;
          resolve();
          await this.#delayParagraphGap(signal);
          if (signal.aborted) return;
          await this.forward(stepped, true);
        } else if (
          lastCode === 'error' &&
          canSkipOnError &&
          !signal.aborted &&
          this.state === 'playing' &&
          !oneTime
        ) {
          // The native engine reported it can't speak this chunk. Offline this
          // is almost always a specific unsynthesizable utterance (e.g. an
          // unsupported character) that would fail every time, not a transient
          // glitch — so retrying the same text is futile. Skip it and advance
          // exactly as a normal 'end' would, so one bad chunk (often the first
          // utterance across a chapter boundary) can't strand playback with the
          // controls wedged in 'playing'. Bound consecutive failures so a
          // wholly-unusable engine stops gracefully instead of silently racing
          // to the end of the book. See #4613, #4408.
          this.#consecutiveSpeakErrors++;
          resolve();
          if (this.#consecutiveSpeakErrors <= TTS_NATIVE_SPEAK_MAX_CONSECUTIVE_ERRORS) {
            await this.forward(false, true);
          } else {
            this.#consecutiveSpeakErrors = 0;
            this.#terminate('error');
            await this.stop();
          }
        } else if (
          lastCode === 'error' &&
          !canSkipOnError &&
          !signal.aborted &&
          this.state === 'playing' &&
          !oneTime
        ) {
          // A buffered client (Edge/Web) reported a synthesis error that
          // survived its retries: offline with this sentence uncached, or a
          // persistent service failure, with no online fallback available.
          // Stop cleanly rather than skip to the end of the book or leave the
          // controls wedged in 'playing'.
          resolve();
          this.#terminate('error', lastMessage);
          await this.stop();
        }
        resolve();
      } catch (e) {
        if (signal.aborted) {
          resolve();
        } else {
          reject(e);
        }
      } finally {
        // A skipped uncached preload can finish after its replacement starts.
        // Its cleanup belongs to this utterance, never the current one.
        abortController.abort();
        if (this.#currentSpeakAbortController === abortController) {
          this.#currentSpeakAbortController = null;
        }
      }
    });

    await this.#currentSpeakPromise.catch((e) => this.error(e));
  }

  #stepsBySentence(): boolean {
    return (this.pauseAfterSentence || this.#loopB !== null) && !this.usesAudioTransport();
  }

  // Whether playback stops at the end of the sentence now sounding.
  stopsAfterSentence(): boolean {
    return this.#stopsAfter(this.#getTts()?.getLastRange());
  }

  // Whether playback must not simply read on past this sentence.
  #stopsAfter(range: Range | undefined): boolean {
    if (this.usesAudioTransport()) return false;
    return this.pauseAfterSentence || (!!range && this.#isLoopEnd(range));
  }

  // What follows a sentence once a step mode is on: back to A after B,
  // otherwise the next sentence, parked on in sentence-by-sentence mode.
  // `advance` is false when the cursor is already on the next sentence (a mode
  // switched on mid-paragraph is caught at that sentence's boundary). A sentence
  // that ended while paused has had its pause.
  async #afterSentence(
    range: Range | undefined,
    advance: boolean,
    signal: AbortSignal,
    endedPaused = false,
  ) {
    const pause = this.pauseAfterSentence && !endedPaused;
    if (pause) {
      const unheardMs = this.ttsClient.getUnheardMs?.();
      if (unheardMs) await new Promise((resolve) => setTimeout(resolve, unheardMs));
      if (signal.aborted) return;
      await this.stop();
      this.state = 'forward-paused';
      this.#syncAudioKeepAlive();
    } else {
      await this.#delayParagraphGap(signal);
      if (signal.aborted) return;
    }
    if (range && this.#isLoopEnd(range)) {
      await this.#goToLoopStart(!pause);
    } else if (advance) {
      await this.forward(true, true);
    } else {
      this.reapplyCurrentHighlight();
    }
  }

  get loopState(): TTSLoopState {
    return this.#loopB ? 'ab' : this.#loopA ? 'a' : 'off';
  }

  // A-B repeat: the first call marks the sentence being read as A, the second
  // marks B and loops A..B from then on, the third clears the loop. Marking B
  // before A swaps the two; marking the same sentence twice repeats it.
  toggleLoopPoint(): TTSLoopState {
    if (this.#loopB) {
      this.#loopA = this.#loopB = null;
      this.drawLoopRange();
      void this.ttsMediaOverlayClient.refreshLoop();
      return 'off';
    }
    const range = this.#getTts()?.getLastRange();
    const cfi = range && this.#cfiOf(range);
    if (!cfi) return this.loopState;
    const point = { sectionIndex: this.#ttsSectionIndex, cfi };
    if (!this.#loopA) {
      this.#loopA = point;
    } else if (CFI.compare(cfi, this.#loopA.cfi) < 0) {
      this.#loopB = this.#loopA;
      this.#loopA = point;
    } else {
      this.#loopB = point;
    }
    this.drawLoopRange();
    void this.ttsMediaOverlayClient.refreshLoop();
    return this.loopState;
  }

  // The A-B span as one stretch of a narration recording: from the start of
  // A's clip to the end of B's, when both are clips of the same file in the
  // section now narrated. The native Android player repeats such a span by
  // itself, so it keeps repeating while the WebView is throttled.
  getNarrationLoop(): NarrationLoopSpan | null {
    const a = this.#loopA;
    const b = this.#loopB;
    const section = this.#mediaOverlaySection;
    if (!a || !b || !section) return null;
    if (a.sectionIndex !== this.#ttsSectionIndex || b.sectionIndex !== this.#ttsSectionIndex) {
      return null;
    }
    const cached = this.#narrationLoop;
    if (cached && cached.a === a && cached.b === b && cached.section === section) {
      return cached.span;
    }
    const pars = section.pars;
    let from = -1;
    let to = -1;
    for (let i = 0; i < pars.length && (from < 0 || to < 0); i++) {
      const cfi = this.#cfiOf(pars[i]!.range);
      if (from < 0 && cfi === a.cfi) from = i;
      if (to < 0 && cfi === b.cfi) to = i;
    }
    const first = pars[from];
    const last = pars[to];
    let span: NarrationLoopSpan | null = null;
    // One stretch of one file: every clip from A to B in that file, so a
    // clip of another file in between is never skipped.
    if (
      first &&
      last &&
      from <= to &&
      first.clipBegin < last.clipEnd &&
      pars.slice(from, to + 1).every((par) => par.audioHref === first.audioHref)
    ) {
      span = { audioHref: first.audioHref, clipBegin: first.clipBegin, clipEnd: last.clipEnd };
    }
    this.#narrationLoop = { a, b, section, span };
    return span;
  }

  // Tint the A-B span (just A while B is unset) in every live view, so the
  // repeated passage stays visible between the sentences being spoken. Views
  // are re-rendered on navigation, so the reader redraws it on relocate.
  drawLoopRange() {
    if (!this.#attached) return;
    const start = this.#loopA;
    const end = this.#loopB ?? start;
    const contents = this.view.renderer.getContents() as {
      doc?: Document;
      index?: number;
      overlayer?: Overlayer;
    }[];
    for (const { doc, index, overlayer } of contents) {
      overlayer?.remove(LOOP_KEY);
      if (!start || !end || !doc || index === undefined) continue;
      if (index < start.sectionIndex || index > end.sectionIndex) continue;
      try {
        const range = doc.createRange();
        range.selectNodeContents(doc.body);
        const a = index === start.sectionIndex && this.view.resolveCFI(start.cfi).anchor(doc);
        if (a) range.setStart(a.startContainer, a.startOffset);
        const b = index === end.sectionIndex && this.view.resolveCFI(end.cfi).anchor(doc);
        if (b) range.setEnd(b.endContainer, b.endOffset);
        const expandedRange = expandRangeOverRuby(range);
        const { color } = this.options;
        // In a section the loop continues into, the span starts at <body>, and
        // some books set the writing mode on its first child instead.
        const options = a
          ? this.#getOverlayOptions(doc, expandedRange, color)
          : { color, vertical: getDirection(doc).vertical };
        overlayer?.add(LOOP_KEY, expandedRange, drawLoopTint, options);
      } catch {}
    }
  }

  // Lines of the current lyric sheet inside the A-B span, or null when the
  // span does not reach this section. A span from or to another section
  // covers this one up to its edge.
  getLyricLoopRange(): { start: number; end: number } | null {
    const timeline = this.#sectionTimeline;
    const section = this.#ttsSectionIndex;
    const start = this.#loopA;
    const end = this.#loopB ?? start;
    if (!timeline || !timeline.length || this.#timelineSectionIndex !== section) return null;
    if (!start || !end || section < start.sectionIndex || section > end.sectionIndex) return null;
    const lineOf = (cfi: string) => {
      const range = this.view.resolveCFI(cfi).anchor(this.#ttsDoc!);
      return range ? timeline.indexOfRange(startInNextText(range)) : -1;
    };
    const first = start.sectionIndex < section ? 0 : lineOf(start.cfi);
    const last = end.sectionIndex > section ? timeline.length - 1 : lineOf(end.cfi);
    if (first < 0 || last < 0) return null;
    return { start: this.#lyricOfTimelineIndex(first), end: this.#lyricOfTimelineIndex(last) };
  }

  #cfiOf(range: Range): string | null {
    try {
      return this.view.getCFI(this.#ttsSectionIndex, range) || null;
    } catch {
      return null;
    }
  }

  #isLoopEnd(range: Range): boolean {
    const end = this.#loopB;
    return !!end && end.sectionIndex === this.#ttsSectionIndex && this.#cfiOf(range) === end.cfi;
  }

  async #goToLoopStart(isPlaying: boolean) {
    const { sectionIndex, cfi } = this.#loopA!;
    if (sectionIndex !== this.#ttsSectionIndex) await this.#initTTSForSection(sectionIndex);
    const range = this.view.resolveCFI(cfi).anchor(this.#ttsDoc!);
    await this.#handleNavigationWithSSML(this.#getTts()?.from(startInNextText(range)), isPlaying);
    if (!isPlaying) this.reapplyCurrentHighlight();
  }

  // `startsPaused` is asked once, as the text is taken over: if so it loads, and
  // is read on Play.
  async speak(
    ssml: string | Promise<string>,
    oneTime = false,
    oneTimeCallback?: () => void,
    startsPaused?: () => boolean,
  ) {
    this.#syncSilentAudio();
    await this.initViewTTS();
    this.#speak(ssml, oneTime, false, startsPaused)
      .then(() => {
        if (oneTime && oneTimeCallback) {
          oneTimeCallback();
        }
      })
      .catch((e) => this.error(e));
    if (!oneTime) this.dispatchSpeakMark();
  }

  play() {
    if (this.state !== 'playing') {
      this.start();
    } else {
      this.pause();
    }
  }

  async start() {
    this.suspension = null;
    this.#syncSilentAudio();
    // A page step reads its page once it is there: Play only says to play it.
    if (this.#loadingPage) {
      this.state = 'playing';
      this.#syncAudioKeepAlive();
      return;
    }
    await this.initViewTTS();
    // Always resume from the current list position instead of calling tts.start().
    // tts.start() resets the TTS list to position 0 (section beginning), which is
    // wrong when state transiently becomes 'stopped' during forward()/backward()
    // — a fast play tap in that window would otherwise jump back to section start.
    // tts.resume() falls back to tts.next() on a fresh TTS, so it's safe at init.
    // Sentences being skipped are still to be read, by another voice say.
    const ssml =
      this.#skipping && this.#shownCfi ? this.#textFrom(this.#shownCfi) : this.#getTts()?.resume();
    // After a paused seek, the next utterance must position the recording
    // before it plays. Resuming the prior clock here would play stale audio.
    const resumesExistingAudio =
      this.state === 'paused' || !this.ttsClient.getCapabilities().continuousTimeline;
    if (this.state.includes('paused') && resumesExistingAudio) {
      this.resume();
    }
    this.#speak(ssml);
  }

  async #textFrom(cfi: string): Promise<string | undefined> {
    const { index, anchor } = this.view.resolveCFI(cfi);
    if (index !== this.#ttsSectionIndex) await this.#initTTSForSection(index);
    return this.#getTts()?.from(startInNextText(anchor(this.#ttsDoc!)));
  }

  async pause() {
    this.suspension = null;
    this.state = 'paused';
    this.#syncAudioKeepAlive();
    if (!(await this.ttsClient.pause().catch((e) => this.error(e)))) {
      await this.stop();
      this.state = 'stop-paused';
    }
  }

  // Pauses for a voice preview by stopping, as pause() does for an engine that
  // cannot pause: a preview may speak through the same engine (the shared Web
  // Speech queue, the system synthesizer), which would drop or replay a paused
  // utterance. Playing again re-reads from the current sentence, or, for a
  // recording, from where it stopped.
  async suspend() {
    if (this.state === 'playing' || this.suspension) this.suspension = {};
    if (this.state !== 'playing') return;
    const pausedPosition = this.#currentChunkPosition();
    this.state = 'paused';
    this.#syncAudioKeepAlive();
    await this.stop();
    if (pausedPosition !== null) this.ttsClient.setNextChunkPosition?.(pausedPosition);
    this.state = 'stop-paused';
  }

  async resume() {
    this.suspension = null;
    this.state = 'playing';
    this.#syncAudioKeepAlive();
    await this.ttsClient.resume().catch((e) => this.error(e));
  }

  #withdrawPreloads() {
    this.#preloadAbort.abort();
    this.#preloadAbort = new AbortController();
  }

  async stop(handover = false) {
    this.#awaitingAudioSince = null;
    // A handover (the next paragraph starting) keeps them: they are its audio.
    if (!handover) this.#withdrawPreloads();
    if (this.#currentSpeakAbortController) {
      this.#currentSpeakAbortController.abort();
    }
    await this.ttsClient.stop(handover).catch((e) => this.error(e));

    if (this.#currentSpeakPromise) {
      const timeout = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Stop operation timed out')), 3000),
      );
      await Promise.race([this.#currentSpeakPromise.catch((e) => this.error(e)), timeout]).catch(
        (e) => this.error(e),
      );
      this.#currentSpeakPromise = null;
    }
    this.state = 'stopped';
  }

  // The start of the adjacent page, shown while paused as a paragraph step is.
  // Pages with nothing to read (blank, a picture) are stepped over. Before the
  // first page is the start of the first page; after the last one, the session
  // has run out of content.
  async #stepPage(direction: 1 | -1, isPlaying: boolean) {
    const step = ++this.#pageStep;
    // Pause, Play, Stop and another step can all come while a page loads: keep
    // the state they act on, and read it again once the page is there.
    if (isPlaying) this.state = 'playing';
    let ssml: string | undefined;
    this.#loadingPage = true;
    try {
      while (!ssml) {
        const moved =
          direction > 0 ? await this.#initTTSForNextSection() : await this.#initTTSForPrevSection();
        if (step !== this.#pageStep || this.state === 'stopped') return;
        if (!moved && direction > 0) {
          this.#terminate('ended');
          await this.stop();
          return;
        }
        if (!moved) direction = 1;
        ssml = this.#getTts()?.start();
      }
    } catch (e) {
      // Nothing will be read: wait where reading was, as pause() does for an
      // engine that cannot pause, so the player shows Play and Play reads on.
      if (step === this.#pageStep && this.state !== 'stopped') {
        this.state = 'stop-paused';
        this.#syncAudioKeepAlive();
      }
      throw e;
    } finally {
      // A newer step is still loading its page.
      if (step === this.#pageStep) this.#loadingPage = false;
    }
    const playing = this.state === 'playing';
    // Not 'paused', which Play would resume: there is no utterance to resume.
    if (!playing) this.state = 'forward-paused';
    await this.#handleNavigationWithSSML(ssml, playing);
  }

  // goto previous mark/paragraph
  async backward(byMark = false) {
    if (this.usesAudioTransport()) {
      if (byMark) await this.seekBy(-SKIP_BACKWARD_SEC);
      else await this.#stepAudioChapter(-1);
      return;
    }
    await this.initViewTTS();
    const isPlaying = this.state === 'playing';
    // While playing, this is a handover to the utterance about to be spoken
    // below; only a stopped session should actually be silenced here.
    await this.stop(isPlaying);
    if (!isPlaying) this.state = 'backward-paused';
    if (!byMark && this.stepsByPage()) {
      await this.#stepPage(-1, isPlaying);
      return;
    }

    const tts = this.#getTts();
    // Mark navigation needs a current paragraph. resume() positions a fresh
    // iterator without resetting an existing position; empty sections return no SSML.
    const ssml = byMark
      ? tts?.resume()
        ? tts.prevMark(!isPlaying)
        : undefined
      : tts?.prev(!isPlaying);
    if (!ssml) {
      await this.#handleNavigationWithoutSSML(
        () => this.#initTTSForPrevSection(),
        isPlaying,
        () => this.#fromEnd(byMark, !isPlaying),
      );
    } else {
      await this.#handleNavigationWithSSML(ssml, isPlaying);
    }
  }

  // goto next mark/paragraph. `isAutoAdvance` marks the calls the speak loop
  // makes to continue on its own — the only ones "stop at end of chapter" may
  // gate. A user skip (the next buttons, and the media session's nexttrack /
  // seekforward) lands here too and must always cross the boundary: asking to
  // skip ahead and getting playback stopped instead is the opposite of the
  // request, and on the lock screen there is no obvious way to recover.
  async forward(byMark = false, isAutoAdvance = false) {
    if (!isAutoAdvance && this.usesAudioTransport()) {
      if (byMark) await this.seekBy(SKIP_FORWARD_SEC);
      else await this.#stepAudioChapter(1);
      return;
    }
    await this.initViewTTS();
    const isPlaying = this.state === 'playing';
    // While playing, this is a handover to the utterance about to be spoken
    // below; only a stopped session should actually be silenced here. This is
    // the auto-advance path, so for recorded narration it is what decides
    // whether every paragraph boundary gets a gap.
    await this.stop(isPlaying);
    if (!isPlaying) this.state = 'forward-paused';
    // Reading on by itself goes sentence by sentence; only a skip moves by page.
    if (!byMark && !isAutoAdvance && this.stepsByPage()) {
      await this.#stepPage(1, isPlaying);
      return;
    }

    const tts = this.#getTts();
    // Mark navigation needs a current paragraph. resume() positions a fresh
    // iterator without resetting an existing position; empty sections return no SSML.
    const ssml = byMark
      ? tts?.resume()
        ? tts.nextMark(!isPlaying)
        : undefined
      : tts?.next(!isPlaying);
    if (!ssml) {
      // the end of a chunk is not the end of the chapter
      if (isAutoAdvance && isPlaying && this.stopAtChapterEnd && !this.#adjacentChunkAnchor(1)) {
        return await this.#stopAtChapterBoundary();
      }
      await this.#handleNavigationWithoutSSML(
        () => this.#initTTSForNextSection(),
        isPlaying,
        undefined,
        isAutoAdvance,
      );
    } else {
      await this.#handleNavigationWithSSML(ssml, isPlaying, isAutoAdvance);
    }
  }

  async setLang(lang: string) {
    this.ttsLang = lang;
    if (this.#ttsDoc) this.#setPDFTextLang(this.#ttsDoc);
    // The text is in a language another voice reads: choose as init() would have.
    if (this.#startedOnDevice && !this.#readsOnDevice(lang)) {
      await this.#enginesReady;
      if (!this.narrationActive) this.ttsClient = this.#rememberedClient();
    }
    this.#startedOnDevice = false;
    // The engine chosen for this language (its default voice) wins over the
    // global one; the book's own narration wins over both.
    const preferred = TTSUtils.getPreferredClientForLang(lang);
    const languageClient = this.#availableClients.find((client) => client.name === preferred);
    if (languageClient && !this.narrationActive) this.ttsClient = languageClient;
    // Readest Voice is a remembered choice, never a default: for a book in a
    // language it has no voice for, the default engine reads instead, and the
    // choice stays remembered for books it can read.
    // On-device voices likewise, and custom services unless a voice of theirs
    // reads any language.
    if (
      (this.ttsClient === this.ttsReadestClient && !this.#speaks(this.ttsReadestVoices, lang)) ||
      (this.ttsClient === this.ttsCustomClient && !this.#speaks(this.ttsCustomVoices, lang)) ||
      (this.ttsClient === this.ttsNeuTTSClient && !this.#speaks(this.ttsNeuTTSVoices, lang))
    ) {
      this.ttsClient = this.ttsEdgeClient.initialized ? this.ttsEdgeClient : this.ttsWebClient;
    }
    this.setPrimaryLang(lang);
  }

  async setPrimaryLang(lang: string) {
    if (this.ttsEdgeClient.initialized) this.ttsEdgeClient.setPrimaryLang(lang);
    if (this.ttsReadestClient.initialized) this.ttsReadestClient.setPrimaryLang(lang);
    if (this.ttsCustomClient.initialized) this.ttsCustomClient.setPrimaryLang(lang);
    if (this.ttsNeuTTSClient?.initialized) this.ttsNeuTTSClient.setPrimaryLang(lang);
    if (this.ttsWebClient.initialized) this.ttsWebClient.setPrimaryLang(lang);
    if (this.ttsNativeClient?.initialized) this.ttsNativeClient?.setPrimaryLang(lang);
    if (this.ttsMediaOverlayClient.initialized) this.ttsMediaOverlayClient.setPrimaryLang(lang);
  }

  async setRate(rate: number) {
    // Live rate changes (Edge/MO native AVPlayer) must not flip the state
    // machine to paused — audio keeps rolling and the UI would desync.
    if (this.state !== 'playing') this.state = 'setrate-paused';
    this.ttsRate = rate;
    this.#sectionTimeline?.setRate(rate);
    await this.ttsClient.setRate(this.ttsRate);
    if (!this.terminated) {
      this.dispatchEvent(new CustomEvent('tts-rate-change', { detail: { rate } }));
    }
  }

  async getVoices(lang: string) {
    await this.#enginesReady;
    const ttsWebVoices = await this.ttsWebClient.getVoices(lang);
    const ttsEdgeVoices = await this.ttsEdgeClient.getVoices(lang);
    const ttsNativeVoices = (await this.ttsNativeClient?.getVoices(lang)) ?? [];
    // Listed for every reader, the voices their plan lacks greyed out; hidden
    // only when there is no catalog (kill switch, offline).
    const ttsReadestVoices =
      (await this.ttsReadestClient.getAllVoices()).length > 0
        ? (await this.ttsReadestClient.getVoices(lang)).filter((group) => group.voices.length > 0)
        : [];
    // The picker is open: boot a GPU worker so the first window is warm, but
    // only for a reader whose plan has a Readest voice to play.
    if (ttsReadestVoices.some((group) => group.voices.some((voice) => !voice.disabled))) {
      this.#readestProvider.warmup();
    }
    // The book's own narrator leads the list when there is one: it is the best
    // voice available for that book by a wide margin.
    const narrationVoices = this.narrationAvailable
      ? await this.ttsMediaOverlayClient.getVoices(lang)
      : [];
    // Services the user set up themselves come next, hidden when unavailable.
    // A service whose list failed to load as Read Aloud started is asked again.
    if (this.ttsCustomClient.initialized) {
      this.ttsCustomVoices = await this.ttsCustomClient.refreshVoices();
    }
    const ttsCustomVoices = this.ttsCustomClient.initialized
      ? (await this.ttsCustomClient.getVoices(lang)).filter((group) => group.voices.length > 0)
      : [];
    // Asked again too: they may have been downloaded or deleted meanwhile.
    if (this.ttsNeuTTSClient?.initialized) {
      this.ttsNeuTTSVoices = await this.ttsNeuTTSClient.refreshVoices();
      const others = this.#availableClients.filter((client) => client !== this.ttsNeuTTSClient);
      this.#availableClients = this.ttsNeuTTSVoices.length
        ? [...others, this.ttsNeuTTSClient]
        : others;
    }
    const ttsNeuTTSVoices = ((await this.ttsNeuTTSClient?.getVoices(lang)) ?? []).filter(
      (group) => group.voices.length > 0,
    );

    const voicesGroups = [
      ...narrationVoices,
      ...ttsCustomVoices,
      ...ttsNeuTTSVoices,
      ...ttsReadestVoices,
      ...ttsEdgeVoices,
      ...ttsNativeVoices,
      ...ttsWebVoices,
    ];
    return voicesGroups;
  }

  // An engine that started too late for this session isn't one of its engines.
  hasEngine(name: string): boolean {
    return this.#availableClients.some((client) => client.name === name);
  }

  // `savedEngine`: Settings has saved the choice already, for its language only,
  // with this engine. Engines can share voice ids: Apple's voices have the same
  // ones in the system engine and in Web Speech.
  async setVoice(voiceId: string, lang: string, savedEngine?: string) {
    this.state = 'setvoice-paused';
    this.#withdrawPreloads();

    // Switching into or out of narration changes the mark source, not just the
    // engine: the current section's TTS instance has to be rebuilt.
    const wantsNarration = voiceId === MEDIA_OVERLAY_VOICE_ID && this.narrationAvailable;
    if (wantsNarration !== this.narrationActive) {
      // Edge/native share the iOS playout AVPlayer with Media Overlay. Leaving
      // narration (or returning after Edge aborted it) must drop the cached
      // clock, or speak() resumes a dead session and the reader hears silence.
      this.ttsMediaOverlayClient.invalidatePlayback();
      this.#useNarration = wantsNarration;
      if (wantsNarration) await this.ttsMediaOverlayClient.init();
      this.ttsClient = wantsNarration ? this.ttsMediaOverlayClient : this.ttsWebClient;
      await this.#rebuildTextSource();
      // Re-dispatch after swapping ttsClient so the media session refreshes
      // skip intervals (e.g. switching into/out of a paired audiobook while paused).
      this.dispatchEvent(new CustomEvent('tts-state-change', { detail: { state: this.state } }));
    }
    if (wantsNarration) {
      await this.ttsMediaOverlayClient.setRate(this.ttsRate);
      TTSUtils.setPreferredVoice(this.ttsMediaOverlayClient.name, lang, voiceId);
      this.#sectionTimeline?.setVoice(this.ttsMediaOverlayClient.getVoiceId());
      return;
    }

    // Never for the engine-default voice (''): Edge and native treat it as
    // "any enabled voice", and matching it here would move a paying reader who
    // never chose Readest Voice onto it.
    const useCustomTTS =
      voiceId !== '' &&
      this.ttsCustomClient.initialized &&
      this.ttsCustomVoices.some((voice) => voice.id === voiceId);
    const useNeuTTS = this.ttsNeuTTSVoices.some((voice) => voice.id === voiceId);
    const useReadestTTS =
      voiceId !== '' &&
      this.ttsReadestClient.initialized &&
      this.ttsReadestVoices.some((voice) => voice.id === voiceId && !voice.disabled);
    const useEdgeTTS = !!this.ttsEdgeVoices.find(
      (voice) => (voiceId === '' || voice.id === voiceId) && !voice.disabled,
    );
    const useNativeTTS = !!this.ttsNativeVoices.find(
      (voice) => (voiceId === '' || voice.id === voiceId) && !voice.disabled,
    );
    const savedClient = this.#availableClients.find((client) => client.name === savedEngine);
    if (savedClient) {
      this.ttsClient = savedClient;
      await this.ttsClient.setRate(this.ttsRate);
    } else if (useCustomTTS) {
      this.ttsClient = this.ttsCustomClient;
      await this.ttsClient.setRate(this.ttsRate);
    } else if (useNeuTTS && this.ttsNeuTTSClient) {
      this.ttsClient = this.ttsNeuTTSClient;
      await this.ttsClient.setRate(this.ttsRate);
    } else if (useReadestTTS) {
      this.ttsClient = this.ttsReadestClient;
      await this.ttsClient.setRate(this.ttsRate);
    } else if (useEdgeTTS) {
      this.ttsClient = this.ttsEdgeClient;
      await this.ttsClient.setRate(this.ttsRate);
    } else if (useNativeTTS) {
      if (!this.ttsNativeClient) {
        throw new Error('Native TTS client is not available');
      }
      this.ttsClient = this.ttsNativeClient;
      await this.ttsClient.setRate(this.ttsRate);
    } else {
      this.ttsClient = this.ttsWebClient;
      await this.ttsClient.setRate(this.ttsRate);
    }
    if (!savedClient) {
      // Remembered for the book's language too, so it reads that language next time.
      TTSUtils.setPreferredClient(this.ttsClient.name, this.ttsLang);
      TTSUtils.setPreferredVoice(this.ttsClient.name, lang, voiceId);
      // A multilingual voice reads any language, but a voice picked earlier for
      // the book's language comes first: replace that one too (#7430).
      if (lang === MULTILINGUAL_LANG) {
        TTSUtils.setPreferredVoice(this.ttsClient.name, this.ttsLang, voiceId);
      }
    }
    await this.ttsClient.setVoice(voiceId);
    // A different voice speaks at a different pace: re-estimate the timeline
    // under the new voice (measured durations are keyed per voice already).
    this.#sectionTimeline?.setVoice(this.ttsClient.getVoiceId());
  }

  getVoiceId() {
    return this.ttsClient.getVoiceId();
  }

  getSpeakingLang() {
    return this.ttsClient.getSpeakingLang();
  }

  setTargetLang(lang: string) {
    this.ttsTargetLang = lang;
  }

  // Whether the sentence being read is known: a paired audiobook knows only
  // the chapter playing (#6060).
  get supportsPassageHighlight(): boolean {
    return this.ttsClient.getCapabilities().textHighlight !== false;
  }

  get nativePlayout(): boolean {
    return this.ttsClient.getCapabilities().nativePlayout === true;
  }

  getSpokenSentence(): { cfi: string; text: string } | null {
    return this.#getSpokenText('sentence');
  }

  getSpokenParagraph(): { cfi: string; text: string } | null {
    return this.#getSpokenText('paragraph');
  }

  #getSpokenText(unit: 'sentence' | 'paragraph'): { cfi: string; text: string } | null {
    if (!this.supportsPassageHighlight || this.#ttsSectionIndex < 0) return null;
    // While the next section opens, the range is still the outgoing one's.
    if (this.#ttsTextSectionIndex !== this.#ttsSectionIndex) return null;
    const tts = this.#getTts();
    const sentence =
      unit === 'sentence' && tts && 'getLastSentence' in tts ? tts.getLastSentence() : undefined;
    let range = sentence?.range ?? tts?.getLastRange();
    if (range && unit === 'paragraph') range = paragraphRangeOf(range) ?? range;
    if (!range) return null;
    try {
      const cfi = this.view.getCFI(this.#ttsSectionIndex, range);
      const text = getTextFromRange(range, ['rt', 'rp', 'rtc']).trim();
      if (!cfi || !text) return null;
      return { cfi, text: sentence?.text ?? text };
    } catch {
      return null;
    }
  }

  // Canonical position signal emitted from the same paths as
  // tts-highlight-mark / tts-highlight-word. The controller is the source of
  // truth (it owns the section index and current word/sentence CFI).
  #dispatchPosition(cfi: string, kind: 'word' | 'sentence', playbackRange?: Range) {
    this.dispatchEvent(
      new CustomEvent('tts-position', {
        detail: {
          cfi,
          kind,
          sectionIndex: this.#ttsSectionIndex,
          sheet: this.#ttsDocSheet,
          sequence: ++ttsPositionSequence,
          ...(playbackRange && { playbackRange }),
        },
      }),
    );
  }

  // Returns where the mark landed on the section timeline (section index +
  // sentence ordinal) when a timeline exists, so the buffered client can
  // record the sentence's cache key against the section manifest.
  // How far through the sentence now sounding, 0..1, or null when the engine
  // has no clock to say. The view uses it to follow the reading position across
  // a page break inside a single sentence.
  getSentenceProgress(): number | null {
    return this.ttsClient.getChunkProgress?.() ?? null;
  }

  #getCurrentPlaybackRange(): Range | undefined {
    const tts = this.#getTts();
    if (!tts) return undefined;
    if (this.ttsClient.getCapabilities().textHighlight === false && 'getPlaybackRange' in tts) {
      return tts.getPlaybackRange(this.ttsClient.getChunkProgress?.());
    }
    return tts.getLastRange();
  }

  // Where a later part of the sentence goes on: after the words already spoken,
  // which can be in it too. Without word times, or when its last words aren't as
  // on the page (“nineteen ninety” for 1990), all of the part's text was.
  #endOfPart({ text, range, wordsFrom }: SpokenPart, words: (TTSWordOffset | null)[]): number {
    const lastWord = words.at(-1);
    if (lastWord) return lastWord.end;
    const sentence = rangeTextExcludingInert(range);
    const [part] = computeWordOffsets(sentence, [text], wordsFrom);
    if (part) return part.end;
    // Not found where the spoken text has other punctuation than the page's (a
    // comma for a dash): as many letters on.
    const letter = /[\p{L}\p{N}]/gu;
    const count = text.match(letter)?.length ?? 0;
    const last = [...sentence.slice(wordsFrom).matchAll(letter)].slice(0, count).at(-1);
    return last ? wordsFrom + last.index + last[0].length : wordsFrom;
  }

  dispatchSpeakMark(
    mark?: TTSMark,
    startingPlayback = false,
    hasWords = true,
  ): { sectionIndex: number; ordinal: number } | null {
    // Where the audible sentence sits in the section manifest, for the cache.
    let located: { sectionIndex: number; ordinal: number } | null = null;
    const last = this.#speakPart;
    const lastWords = this.#speakWordOffsets;
    this.#speakPart = undefined;
    this.#resetSpeakWords();
    this.#markHasWords = hasWords;
    // A recording can mark single words, but the notification names the sentence.
    const sentence = mark && this.#narratedSection?.sentenceByMark(mark.name);
    this.dispatchEvent(
      new CustomEvent('tts-speak-mark', {
        detail: sentence ? { ...mark, text: sentence.text } : mark || { text: '' },
      }),
    );
    if (mark && mark.name !== '-1') {
      try {
        // When the active client highlights word-by-word, suppress the
        // sentence highlight that setMark would otherwise draw, so the page
        // doesn't flash the whole sentence before the first word. The fallback
        // (no boundaries) is drawn later in prepareSpeakWords. When the user
        // forces sentence granularity we keep the sentence highlight, so don't
        // suppress it.
        const wordMode =
          this.ttsClient.getCapabilities().wordBoundaries && this.#highlightGranularity === 'word';
        this.#suppressMarkHighlight = wordMode;
        const range = this.#getTts()?.setMark(mark.name);
        this.#suppressMarkHighlight = false;
        if (range) {
          this.#lastSetMark = { name: mark.name, range };
          const goesOn =
            !!last &&
            range.startContainer === last.range.startContainer &&
            range.startOffset === last.range.startOffset &&
            mark.offset > last.offset;
          this.#speakPart = {
            offset: mark.offset,
            text: mark.text.trim(),
            range,
            wordsFrom: goesOn ? this.#endOfPart(last, lastWords) : 0,
          };
        }
        this.#speakWordsArmed = !!range;
        this.#markInWordMode = wordMode;
        if (wordMode && range) {
          // The previous sentence's last word is no longer sounding.
          this.#getSpeakingContent()?.overlayer?.remove(HIGHLIGHT_KEY);
          this.#drawSentenceTint(range);
        }
        if (this.#sectionTimeline && range) {
          // Keep the timeline honest as measurements land, then locate the
          // audible sentence for position reporting.
          this.#sectionTimeline.refresh();
          this.#currentSentenceIndex = this.#sectionTimeline.indexOfRange(range);
          const ordinal = this.#manifestOrdinals[this.#currentSentenceIndex] ?? -1;
          if (ordinal >= 0 && this.#isListedText(ordinal, range)) {
            located = { sectionIndex: this.#ttsSectionIndex, ordinal };
          }
        }
        const playbackRange =
          this.ttsClient.getCapabilities().textHighlight === false
            ? (this.#getCurrentPlaybackRange() ?? range)
            : range;
        const cfi = this.view.getCFI(this.#ttsSectionIndex, playbackRange);
        this.#shownCfi = cfi;
        this.#heardCfi ??= cfi;
        // A chapter-only pairing highlights a one-character reading dot, but the
        // view needs the whole sounding sentence to know where the page cuts it
        // off (followSentenceAcrossPages). Carry that range's cfi too; it is the
        // mark range itself when the client highlights the full text, so no
        // extra work for synthesized voices or exact Media Overlays.
        const sentenceCfi =
          playbackRange === range ? cfi : this.view.getCFI(this.#ttsSectionIndex, range);
        this.dispatchEvent(
          new CustomEvent('tts-highlight-mark', { detail: { cfi, sentenceCfi, range } }),
        );
        this.#dispatchPosition(cfi, 'sentence', startingPlayback ? playbackRange : undefined);
      } catch {
        this.#suppressMarkHighlight = false;
      }
    }
    return located;
  }

  #resetSpeakWords() {
    this.#speakWordsArmed = false;
    this.#speakWordBaseRange = null;
    this.#speakWordOffsets = [];
    this.#speakWordRanges = [];
    this.#wordHighlightActive = false;
    this.#lastSpeakWordRange = null;
  }

  // Word mode tints the sentence as soon as its mark is dispatched, before its
  // audio may be ready, and keeps it until the next sentence: the tint is where
  // the reader is, the word highlight is what is sounding now.
  #drawSentenceTint(range: Range) {
    const content = this.#getSpeakingContent();
    const overlayer = content?.overlayer;
    overlayer?.remove(SENTENCE_KEY);
    if (!(this.sentenceTint || this.#hideTextAhead)) return;
    // Once a word is lit the word highlight moves the mask; until then a
    // sentence marked in word mode is still all unread.
    const maskUnread = (sentence: Range, index: number) => {
      if (!this.#hideTextAhead || (this.#wordHighlightActive && this.#lastSpeakWordRange)) return;
      const anchor = sentence.cloneRange();
      if (this.#markInWordMode) anchor.collapse(true);
      this.#applyAheadMask(anchor, index, sentence);
    };
    if (!content?.doc || content.index !== this.#ttsSectionIndex) {
      // As in the highlighter: the view is away from the spoken section, and
      // what it shows is still masked by where reading is.
      if (content && this.#ttsSectionIndex >= 0) maskUnread(range, this.#ttsSectionIndex);
      return;
    }
    try {
      const cfi = this.view.getCFI(content.index, expandRangeOverRuby(range));
      const visibleRange = this.view.resolveCFI(cfi).anchor(content.doc);
      if (!visibleRange) return;
      this.#aheadSentence = visibleRange;
      if (this.sentenceTint) {
        overlayer?.add(
          SENTENCE_KEY,
          visibleRange,
          drawSentenceTint,
          this.#getOverlayOptions(content.doc, visibleRange, this.options.color),
        );
      }
      // Drawn over the tint, as each word's mask is.
      maskUnread(visibleRange, content.index);
    } catch (e) {
      console.error('Failed to tint sentence', e);
    }
  }

  // Re-apply the active highlight after the view relocates (page turn,
  // re-render). In word mode this re-draws the current word so the sentence
  // never reappears over it; otherwise it re-draws the sentence.
  reapplyCurrentHighlight() {
    if (!this.#attached) return;
    if (this.ttsClient.getCapabilities().textHighlight === false) {
      clearAheadMask(this.view);
      return;
    }
    if (this.#wordHighlightActive && this.#lastSpeakWordRange) {
      if (this.#speakWordBaseRange) this.#drawSentenceTint(this.#speakWordBaseRange);
      this.#getHighlighter()(this.#lastSpeakWordRange.cloneRange());
      return;
    }
    // Word mode: between a sentence's mark and its first word boundary only the
    // sentence tint shows; re-drawing the full sentence here is exactly the
    // flash word mode suppresses at setMark. Paused, it is still all that
    // marks the sentence (after Next, or a pause before the first word), so a
    // page turn or a scroll must not swap it for the full highlight, nor keep
    // one drawn before a switch from sentence mode. Without the tint (e-ink), a
    // paused sentence is drawn in full, and so is a sentence the voice
    // reported no words for: prepareSpeakWords drew it so.
    if (
      (this.state === 'playing' || this.sentenceTint) &&
      this.ttsClient.getCapabilities().wordBoundaries &&
      this.#highlightGranularity === 'word'
    ) {
      const range = this.#getTts()?.getLastRange();
      if (range) this.#drawSentenceTint(range);
      const wordless = this.#speakWordBaseRange && !this.#wordHighlightActive;
      if (!wordless) {
        this.#getSpeakingContent()?.overlayer?.remove(HIGHLIGHT_KEY);
        return;
      }
    }
    const range = this.#getTts()?.getLastRange();
    if (range) this.#getHighlighter()(range.cloneRange());
  }

  // CFI of the currently highlighted word during word-by-word playback. Used
  // for the "in view" check that drives the back-to-TTS button: when a sentence
  // spans a page break, the word can be on a different page than the sentence's
  // ttsLocation, so the word position is the accurate reference. Returns null
  // outside word mode, where the sentence-level ttsLocation is correct.
  // Whether any part of the sentence now sounding is still on the visible page.
  //
  // A sentence can be laid out across a page break, and once the view has
  // followed the voice onto the next page, the sentence's *start* — which is
  // what ttsLocation records — is behind it. Judging by that alone reads as
  // "the reader navigated away" and raises the back-to-position prompt while
  // the reader is in fact looking at the words being spoken. Engines that
  // report words dodge this because their highlight cfi moves with the voice;
  // a phrase-timed recording has no such cfi, so ask the layout instead.
  isSoundingSentenceOnScreen(): boolean {
    if (!this.#attached) return false;
    // Approximate chapter mapping already exposes a single live-position CFI;
    // judging its full chapter as a "sentence on screen" is what hid the return
    // button on every page in that chapter.
    if (this.ttsClient.getCapabilities().textHighlight === false) return false;
    const range = this.#getCurrentPlaybackRange();
    if (!range) return false;
    try {
      const { start, end } = this.view.renderer;
      // A fixed-layout page measures its text from the page, not the book's start.
      const placement = pagePlacement(this.view, range);
      return [...range.getClientRects()].some((rect) => {
        const { from, to } = spanAlongScroll(this.view, rect, placement);
        return from < end && to > start;
      });
    } catch {
      return false;
    }
  }

  getCurrentHighlightCfi(): string | null {
    if (!this.#attached) return null;
    if (!this.#wordHighlightActive || !this.#lastSpeakWordRange || this.#ttsSectionIndex < 0) {
      return null;
    }
    try {
      return this.view.getCFI(this.#ttsSectionIndex, this.#lastSpeakWordRange) || null;
    } catch {
      return null;
    }
  }

  // Live playback location for navigation. For paired audiobooks this is a
  // one-character estimate derived from track progress, not the whole chapter
  // range; synthesized and precisely timed narration retain their normal mark.
  getCurrentPlaybackCfi(): string | null {
    const wordCfi = this.getCurrentHighlightCfi();
    if (wordCfi) return wordCfi;
    if (!this.#attached || this.#ttsSectionIndex < 0) return null;
    const range = this.#getCurrentPlaybackRange();
    if (!range) return null;
    try {
      return this.view.getCFI(this.#ttsSectionIndex, range) || null;
    } catch {
      return null;
    }
  }

  // Re-emit the controller's current position on the canonical 'tts-position'
  // signal with a fresh (monotonic) sequence. Lets a follower that engages
  // mid-session (paragraph / RSVP mode entered while TTS is already playing or
  // paused) sync to the current position without waiting for the next word or
  // sentence boundary. Mirrors reapplyCurrentHighlight's word-vs-sentence
  // choice, but dispatches a position instead of drawing a highlight.
  redispatchPosition() {
    if (this.#ttsSectionIndex < 0) return;
    if (this.#wordHighlightActive && this.#lastSpeakWordRange) {
      try {
        const cfi = this.view.getCFI(this.#ttsSectionIndex, this.#lastSpeakWordRange);
        if (cfi) {
          this.#dispatchPosition(cfi, 'word');
          return;
        }
      } catch {}
    }
    const range = this.#getCurrentPlaybackRange();
    if (!range) return;
    try {
      const cfi = this.view.getCFI(this.#ttsSectionIndex, range);
      if (cfi) this.#dispatchPosition(cfi, 'sentence');
    } catch {}
  }

  // Word-level highlighting within the chunk of the last dispatched mark,
  // driven by TTS clients that report word boundaries (Edge TTS). It only
  // swaps the visual highlight from the sentence to the spoken word —
  // ttsLocation, media-session metadata and mark navigation keep their
  // sentence-level semantics.
  prepareSpeakWords(words: string[]) {
    if (!this.#speakWordsArmed) return;
    // User forced sentence-level highlighting: the sentence highlight was drawn
    // at mark dispatch (not suppressed), so there's nothing to do here — leave
    // word mode off even though the client reported word boundaries.
    if (this.#highlightGranularity === 'sentence') return;
    const range = this.#getTts()?.getLastRange();
    if (!range) return;
    this.#speakWordBaseRange = range;
    const matchText = rangeTextExcludingInert(range);
    this.#speakWordOffsets = computeWordOffsets(matchText, words, this.#speakPart?.wordsFrom);
    this.#speakWordRanges = [];
    if (words.length === 0) {
      // No word boundaries for this chunk: the sentence highlight was
      // suppressed at mark dispatch, so draw it now as the fallback.
      this.#wordHighlightActive = false;
      this.#getHighlighter()(range.cloneRange());
    } else {
      // The first word lights when its audio does; until then the sentence
      // tint drawn at mark dispatch shows where reading is.
      this.#wordHighlightActive = true;
    }
  }

  dispatchSpeakWord(index: number) {
    const base = this.#speakWordBaseRange;
    if (!base) return;
    let range = this.#speakWordRanges[index];
    if (range === undefined) {
      const offset = this.#speakWordOffsets[index];
      range = offset ? getTextSubRange(base, offset.start, offset.end) : null;
      this.#speakWordRanges[index] = range;
    }
    if (range) {
      this.#lastSpeakWordRange = range;
      this.#getHighlighter()(range.cloneRange());
      // Let the view follow the spoken word so it turns the page mid-sentence
      // when the word crosses a page boundary, instead of waiting for the next
      // sentence's mark.
      try {
        const cfi = this.view.getCFI(this.#ttsSectionIndex, range);
        if (cfi) {
          this.dispatchEvent(new CustomEvent('tts-highlight-word', { detail: { cfi } }));
          this.#dispatchPosition(cfi, 'word');
        }
      } catch {}
    }
  }

  error(e: unknown) {
    // AbortError is expected during normal stop/restart cycles (rate change,
    // forward/backward, voice change) — on iOS especially, the in-flight
    // audio.play() promise rejects with AbortError after audio.src is reset,
    // and that rejection can leak through one of the .catch chains. Letting it
    // flip state to 'stopped' desyncs the state machine: handleSetRate's
    // `state === 'playing'` check then falls through to a no-op, and #speak's
    // auto-forward gate skips advancing to the next paragraph.
    if (e instanceof Error && (e.name === 'AbortError' || e.message === 'Aborted')) {
      return;
    }
    console.error(e);
    this.#terminate('error');
    this.state = 'stopped';
  }

  async shutdown() {
    // An attach still preparing has nothing left to attach.
    this.#attachEpoch++;
    stopAudioKeepAlive();
    await this.stop();
    // A controller replaced by a newer session leaves that session's text
    // and highlights on the shared view alone.
    const ownsView = !this.view.tts || this.view.tts === this.#tts;
    if (ownsView) this.#clearAllHighlights();
    if (ownsView && this.#attached) clearAheadMask(this.view);
    this.#ttsSectionIndex = -1;
    this.#sectionTimeline = null;
    this.#timelineSectionIndex = -1;
    this.#currentSentenceIndex = -1;
    this.#ttsDoc = null;
    this.#tts = null;
    this.#mediaOverlaySection = null;
    if (ownsView) this.view.tts = null;
    if (this.ttsWebClient.initialized) {
      await this.ttsWebClient.shutdown();
    }
    if (this.ttsEdgeClient.initialized) {
      await this.ttsEdgeClient.shutdown();
    }
    if (this.ttsReadestClient.initialized) {
      await this.ttsReadestClient.shutdown();
    }
    if (this.ttsCustomClient.initialized) {
      await this.ttsCustomClient.shutdown();
    }
    if (this.ttsNeuTTSClient?.initialized) {
      await this.ttsNeuTTSClient.shutdown();
    }
    if (this.ttsNativeClient?.initialized) {
      await this.ttsNativeClient.shutdown();
    }
    if (this.ttsMediaOverlayClient.initialized) {
      await this.ttsMediaOverlayClient.shutdown();
    }
  }
}
