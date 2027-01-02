import { NativeAudioPlayer } from './NativeAudioPlayer';
import { TTSClient, TTSCapabilities, TTSMessageEvent } from './TTSClient';
import { TTSWordBoundary } from '@/libs/edgeTTS';
import { MULTILINGUAL_LANG, TTSGranularity, TTSMark, TTSVoice } from './types';
import { AppService } from '@/types/system';
import { speechLangCode } from '@/utils/lang';
import { parseSSMLMarks } from '@/utils/ssml';
import type { TTSController } from './TTSController';
import { TTSUtils } from './TTSUtils';
import type { SentencePart } from './TTSDownloader';
import { groupProviderVoices, offersVoice } from './voiceGroups';
import { alignBoundariesToSpeech, findBoundaryIndexAtTime } from './wordHighlight';
import { applyEdgeFade, findSpeechBounds } from './pcm';
import { timeStretchInWorker } from './timeStretchWorker';
import { DEFAULT_PARAGRAPH_GAP_SEC, DEFAULT_SENTENCE_GAP_SEC, gapAfterSentence } from './gap';
import {
  calibrateVoiceRate,
  estimateSentenceSeconds,
  recordMeasuredDuration,
  recordParts,
  recordProvisionalDuration,
} from './ttsDuration';
import { fitsPassage, joinTexts } from './passages';
import { CachingProvider, type SectionMark } from './providers/cache';
import {
  type PrefetchOptions,
  SpeechProvider,
  SpeechSynthesisFatalError,
  SpeechSynthesisPermanentError,
  SpeechSynthesisRefusedError,
  SpeechSynthesisRequest,
  SpeechSynthesisResult,
} from './providers/types';
import { TTSAudioBuffer, WebAudioPlayer, WebAudioPlayerEvent } from './WebAudioPlayer';

// The generic buffered TTS client: one SpeechProvider synthesizes compressed
// audio + word boundaries, and everything engine-independent lives here —
// the scheduler with backpressure, decode/trim/time-stretch (web path), native raw
// playout (iOS), word tracking against the player's media clock, preload,
// and duration bookkeeping. A new engine is just a new SpeechProvider.
//
// Playback pipeline: synthesize MP3 (cached at rate 1.0) -> decode -> trim
// silence -> time-stretch (Sonic) to the playback rate -> schedule gaplessly on
// the shared AudioContext. Marks are dispatched when a chunk becomes AUDIBLE
// (player chunk-start events ride source onended, which keeps working with
// the screen off), not when it is fetched — schedule-ahead would otherwise
// run foliate's mark cursor ahead of the voice and break prev/next/resume.

export { DEFAULT_SENTENCE_GAP_SEC };
const TICKS_PER_SECOND = 10_000_000;

// How many consecutive unreachable sentences (offline with nothing cached, or
// a persistent service failure) or refused ones to skip before stopping. A cached
// chapter whose heading is uncached still plays: the heading skips, the cached body
// resets the count. A wholly-uncached run stops instead of racing to the end.
const MAX_CONSECUTIVE_SKIPS = 3;

// How often a sentence is asked for before it counts as unreachable.
const MAX_TRIES = 3;

// Windowed providers (SpeechProvider.prefetch) are told about upcoming marks so
// they can synthesize several per request, minutes ahead: a GPU worker is
// slower than playback for a long sentence, and unheard audio after a stop or
// seek costs little next to an audible stall. The lookahead covers the current
// paragraph; preloads give each upcoming paragraph its first minute.
const PREFETCH_AHEAD_MARKS = 32;
const PREFETCH_AHEAD_SEC = 180;
const PRELOAD_AHEAD_SEC = 60;
const MAX_PREPARED_CHUNKS = 8;

interface PreparedChunk {
  buffer: TTSAudioBuffer;
  trimStartSec: number;
  trimmedDurationSec: number;
}

interface ChunkMeta {
  mark: TTSMark;
  boundaries: TTSWordBoundary[];
  trimStartSec: number;
  trimmedDurationSec: number;
  // The exact synthesis request, for manifest key recording at chunk-start.
  req: SpeechSynthesisRequest;
}

type SpeakQueueEvent =
  | { kind: 'chunk-start'; index: number }
  | { kind: 'chunk-skip'; markName: string; unreachable?: boolean }
  | { kind: 'session-end' }
  // No more is fetched: an error once what was fetched has played.
  | { kind: 'give-up'; message: string; skipped?: boolean }
  | { kind: 'error'; message: string };

class AsyncQueue<T> {
  #items: T[] = [];
  #resolvers: Array<(item: T) => void> = [];

  push(item: T): void {
    const resolve = this.#resolvers.shift();
    if (resolve) resolve(item);
    else this.#items.push(item);
  }

  next(): Promise<T> {
    const item = this.#items.shift();
    if (item !== undefined) return Promise.resolve(item);
    return new Promise((resolve) => this.#resolvers.push(resolve));
  }
}

export class BufferedTTSClient implements TTSClient {
  name: string;
  initialized = false;
  controller?: TTSController;
  appService?: AppService | null;

  protected readonly provider: SpeechProvider;
  protected voices: TTSVoice[] = [];
  #primaryLang = 'en';
  #speakingLang = '';
  #currentVoiceId = '';
  #downloadVoice?: { lang: string; id: string };
  // Whether the reading voice's recordings hold paragraphs that can't be told
  // apart into sentences (see settleCapabilities).
  #paragraphMarks = false;
  #rate = 1.0;
  #pitch = 1.0;
  #sentenceGapSec = DEFAULT_SENTENCE_GAP_SEC;
  #paragraphGapSec = DEFAULT_PARAGRAPH_GAP_SEC;
  // The last utterance that played to its end, and when the speakers reach that
  // end (performance.now()).
  #ended: { generation: number; chunkMeta: ChunkMeta[] } | null = null;
  #heardUntil = 0;

  // iOS plays natively (app-process AVPlayer): audio in the app's own audio
  // session makes Now Playing, pause-slot retention, AirPods routing, and the
  // mute switch behave like a music app — the WebAudio path renders in
  // WebKit's GPU process under a session the app cannot own. Everywhere else
  // the gapless time-stretched WebAudio pipeline stays.
  #player: WebAudioPlayer | NativeAudioPlayer;
  #activeGeneration: number | null = null;
  #activeQueue: AsyncQueue<SpeakQueueEvent> | null = null;
  #chunkMeta: ChunkMeta[] = [];
  #speakingMarks: TTSMark[] = [];
  #isPlaying = false;
  #wordTrackingRafId: number | null = null;
  // Run of consecutive unreachable or refused sentences (offline misses / persistent
  // failures) in the current session. Reset by any successful chunk; persists
  // across auto-advanced sections so a wholly-uncached run stops instead of
  // skipping to the end. A user-initiated restart builds a fresh client, so it
  // starts at 0 there too.
  #consecutiveSkips = 0;
  // Sentences a preload is asking for now.
  #preloading = new Set<TTSMark>();
  // Upcoming paragraphs' first sentences, decoded and time-stretched while the
  // current one plays, in reading order (see #prepareAhead).
  #preparedChunks = new Map<string, Promise<PreparedChunk>>();
  // The prepared key of the playing paragraph's first sentence: no longer ahead.
  #playingParagraphKey: string | null = null;

  constructor(
    provider: SpeechProvider,
    controller?: TTSController,
    appService?: AppService | null,
  ) {
    this.provider = provider;
    this.name = provider.id;
    this.controller = controller;
    this.appService = appService;
    this.#player = appService?.isIOSApp ? new NativeAudioPlayer() : new WebAudioPlayer();
  }

  async init(): Promise<boolean> {
    this.voices = await this.provider.getAllVoices();
    this.initialized = await this.provider.init();
    return this.initialized;
  }

  // Lists the provider's voices again, for a list that failed to load at init.
  async refreshVoices(): Promise<TTSVoice[]> {
    this.voices = await this.provider.getAllVoices();
    return this.getAllVoices();
  }

  // Synthesis requests fail intermittently (network transports); retry a few
  // times before giving up so a single transient failure doesn't stall
  // playback. SpeechSynthesisPermanentError is permanent for a given
  // sentence, so it rethrows immediately for the caller's skip path.
  #synthesizeWithRetry = async (
    req: SpeechSynthesisRequest,
    signal: AbortSignal,
    options?: PrefetchOptions,
    maxAttempts = MAX_TRIES,
  ): Promise<{ data: ArrayBuffer; boundaries: TTSWordBoundary[] } | undefined> => {
    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (signal.aborted) return undefined;
      try {
        // Rate is deliberately absent from the request: the provider
        // synthesizes at rate 1.0 and playout applies the playback rate.
        const { audio, boundaries } = await this.provider.synthesize(req, signal, options);
        return { data: audio, boundaries };
      } catch (err) {
        if (err instanceof SpeechSynthesisPermanentError) throw err;
        if (err instanceof SpeechSynthesisFatalError) throw err;
        // Stopped on purpose (stop, seek, voice change): not a failure.
        if (signal.aborted) return undefined;
        lastError = err;
        console.warn(`TTS synthesis attempt ${attempt}/${maxAttempts} failed`, err);
        if (attempt < maxAttempts && !signal.aborted) {
          await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
        }
      }
    }
    throw lastError;
  };

  #recordDurations = (
    voiceId: string,
    text: string,
    boundaries: TTSWordBoundary[],
    trimmedDurationSec?: number,
  ) => {
    if (trimmedDurationSec !== undefined) {
      // Canonical: decode-time trimmed duration; also feeds the per-voice
      // speaking-rate calibration used by timeline estimates.
      recordMeasuredDuration(voiceId, text, trimmedDurationSec);
      calibrateVoiceRate(voiceId, text, trimmedDurationSec);
      return;
    }
    const last = boundaries[boundaries.length - 1];
    if (last) {
      recordProvisionalDuration(voiceId, text, (last.offset + last.duration) / TICKS_PER_SECOND);
    }
  };

  // A library batch keeps the voice shown when it was queued, even if
  // playback changes the saved preference between sentences.
  async selectDownloadVoice(lang: string) {
    const id = await this.getVoiceIdFromLang(lang);
    if (!id) return;
    this.#downloadVoice = { lang: speechLangCode(lang), id };
    return this.voices.find((voice) => voice.id === id);
  }

  getVoiceIdFromLang = async (lang: string) => {
    if (this.#downloadVoice && speechLangCode(lang) === this.#downloadVoice.lang) {
      return this.#downloadVoice.id;
    }
    // A multilingual voice is remembered under its own language and reads any.
    const preferredVoiceId =
      TTSUtils.getPreferredVoice(this.name, lang) ??
      TTSUtils.getPreferredVoice(this.name, MULTILINGUAL_LANG);
    // A voice the plan lacks (listed, disabled) is never spoken with.
    const offered = (id?: string | null) => this.voices.find((v) => v.id === id && !v.disabled);
    const preferredVoice =
      offered(preferredVoiceId) ??
      offered(preferredVoiceId && this.provider.replacementVoiceId?.(preferredVoiceId));
    if (preferredVoice) return preferredVoice.id;

    // Every group: a provider grouping its voices (one group per custom
    // service) may have them in a later one.
    const availableVoices = (await this.getVoices(lang))
      .flatMap((group) => group.voices)
      .filter((v) => !v.disabled);
    const picked = this.provider.pickDefaultVoice?.(availableVoices);
    if (this.provider.sameLanguageVoicesOnly) return picked || availableVoices[0]?.id || '';
    return (
      picked ||
      availableVoices[0]?.id ||
      this.#currentVoiceId ||
      this.provider.fallbackVoiceId ||
      ''
    );
  };

  // The voice for a sentence, or for a part of one: its character's where this
  // engine reads the language with it, else the language's.
  #voiceFor = async (lang: string, roleVoice?: string) =>
    roleVoice &&
    !this.provider.refusedVoice?.(roleVoice) &&
    offersVoice(await this.getVoices(lang), roleVoice)
      ? roleVoice
      : this.getVoiceIdFromLang(lang);

  // Synthesizes a sentence, or a part of one, in `voiceId`: its character's, or
  // the reading voice, which takes over when the service refuses the first.
  async #synthesizePart(
    part: SentencePart,
    voiceId: string,
    signal: AbortSignal,
    maxAttempts?: number,
  ) {
    let req = this.#request(part, voiceId);
    const synthesize = () => this.#synthesizeWithRetry(req, signal, undefined, maxAttempts);
    const audio = await synthesize().catch(async (error) => {
      if (!this.provider.refusedVoice?.(voiceId)) throw error;
      const readingVoice = await this.#voiceFor(part.lang, part.voice);
      if (readingVoice === voiceId) throw error;
      req = this.#request(part, readingVoice);
      return synthesize();
    });
    return { req, audio };
  }

  // The marks of a paragraph as they are requested. Where a voice's service is
  // sent paragraphs, what a tag splits is one text again, and each sentence
  // knows the ones sent along with it.
  async joinMarks(marks: TTSMark[]): Promise<TTSMark[]> {
    if (!this.provider.paragraphRequests) return marks;
    const joined: TTSMark[] = [];
    let texts: string[] = [];
    let voice = '';
    for (const mark of marks) {
      const voiceId = await this.#voiceFor(mark.language, mark.voice);
      const requests = this.provider.paragraphRequests(voiceId);
      const goesOn = requests && voiceId === voice && fitsPassage(texts, mark.text);
      const last = joined.at(-1);
      voice = voiceId;
      if (goesOn && last?.name === mark.name) {
        const text = mark.adjoins ? last.text + mark.text : joinTexts([last.text, mark.text]);
        last.text = texts[texts.length - 1] = text;
        continue;
      }
      if (!goesOn || requests === 'whole') texts = [];
      texts.push(mark.text);
      joined.push({ ...mark, ...(requests === 'timed' && { passage: texts }) });
    }
    return joined;
  }

  async *speak(ssml: string, signal: AbortSignal, preload = false) {
    const marks = await this.joinMarks(parseSSMLMarks(ssml, this.#primaryLang).marks);

    if (preload) {
      yield* this.#preload(marks, signal);
      return;
    }

    await this.stopInternal();

    const queue = new AsyncQueue<SpeakQueueEvent>();
    const chunkMeta: ChunkMeta[] = [];
    this.#activeQueue = queue;
    this.#chunkMeta = chunkMeta;
    this.#speakingMarks = marks;

    // Sentences the speakers have not reached yet.
    const waiting: number[] = [];
    const startUpTo = (index: number) => {
      while (waiting.length && waiting[0]! <= index) {
        queue.push({ kind: 'chunk-start', index: waiting.shift()! });
      }
    };

    // startSession before ensureContext: starting a session declares playback
    // intent, clearing any lingering user-pause so the context may resume.
    const generation = this.#player.startSession(
      (event: WebAudioPlayerEvent) => {
        if (event.type === 'chunk-start') {
          const index = event.chunkIndex;
          waiting.push(index);
          // The speakers still play the sentence before it. Playback that stops
          // there must do so before this one sounds.
          let delay = index === 0 ? this.getUnheardMs() : this.#outputDelayMs();
          if (index > 0 && delay > 0 && this.controller?.stopsAfterSentence()) delay = 0;
          if (delay > 0) setTimeout(() => startUpTo(index), Math.ceil(delay));
          else startUpTo(index);
          return;
        }
        // Not later: the next paragraph is scheduled from here.
        startUpTo(Infinity);
        if (event.type === 'session-end') {
          if (chunkMeta.length) {
            this.#ended = { generation, chunkMeta };
            this.#heardUntil = performance.now() + this.#outputDelayMs();
          }
          queue.push({ kind: 'session-end' });
        } else {
          queue.push({ kind: 'error', message: event.message });
        }
      },
      // One speak() is one paragraph, so the pause before this session's first
      // sample is the inter-paragraph pause. Scheduling it against the previous
      // session's end is what hides synthesis and decode inside the pause; when
      // they overrun it the player just starts as soon as it can (#5750).
      { startAfterPreviousSec: this.#paragraphGapSec },
    );
    this.#activeGeneration = generation;
    // Before the context wakes, which takes a moment: a Pause meanwhile must
    // reach the player.
    this.#isPlaying = true;
    await this.#player.ensureContext();

    this.#runScheduler(marks, signal, generation, queue, chunkMeta);

    let abortHandler: (() => void) | null = null;
    try {
      if (signal.aborted) {
        yield { code: 'error', message: 'Aborted' } as TTSMessageEvent;
        return;
      }
      abortHandler = () => queue.push({ kind: 'error', message: 'Aborted' });
      signal.addEventListener('abort', abortHandler);

      let last: TTSMessageEvent = { code: 'end', message: 'Speak finished' };
      for (;;) {
        const event = await queue.next();
        if (event.kind === 'chunk-start') {
          const meta = chunkMeta[event.index];
          if (!meta) continue;
          // The audio says whether the sentence has words to follow.
          const hasWords = meta.boundaries.length > 0;
          const located = this.controller?.dispatchSpeakMark(meta.mark, false, hasWords);
          // A sentence a tag splits plays in several chunks under one mark.
          const parts = marks.filter((mark) => mark.name === meta.mark.name);
          const played = chunkMeta.filter((chunk) => chunk.mark.name === meta.mark.name);
          if (
            located &&
            meta.mark === parts.at(-1) &&
            played.length === parts.length &&
            this.provider instanceof CachingProvider
          ) {
            // The sentence audibly played, every part of it: record its cache
            // keys against the section manifest so a fully covered section
            // can compact.
            const reqs = played.map((chunk) => chunk.req);
            void this.provider.recordMark(located.sectionIndex, located.ordinal, reqs);
          }
          this.#startWordTracking(generation, event.index, meta);
          yield {
            code: 'boundary',
            message: `Start chunk: ${meta.mark.name}`,
            mark: meta.mark.name,
          } as TTSMessageEvent;
        } else if (event.kind === 'chunk-skip') {
          yield {
            code: 'end',
            message: `Chunk skipped: ${event.markName}`,
            mark: event.markName,
            skipped: event.unreachable,
          } as TTSMessageEvent;
        } else if (event.kind === 'give-up') {
          const { message, skipped } = event;
          last = { code: 'error', message, skipped };
        } else if (event.kind === 'session-end') {
          yield last;
          return;
        } else {
          yield { code: 'error', message: event.message } as TTSMessageEvent;
          return;
        }
      }
    } finally {
      // The controller aborts the signal after every successful paragraph; a
      // lingering listener would push a stale 'Aborted' into a dead queue.
      if (abortHandler) signal.removeEventListener('abort', abortHandler);
      if (!this.getUnheardMs()) this.#stopWordTracking();
      if (this.#activeGeneration === generation) {
        this.#isPlaying = false;
        this.#activeGeneration = null;
        this.#activeQueue = null;
        this.#player.abortSession();
      }
    }
  }

  // Parts of a sentence share its mark, one after another. One a character says
  // from start to end has a single part, in their voice.
  async #noteParts(marks: TTSMark[]): Promise<void> {
    let parts: { voiceId: string; text: string }[] = [];
    for (const [i, { name, language, voice, text }] of marks.entries()) {
      const isFirst = name !== marks[i - 1]?.name;
      const isLast = name !== marks[i + 1]?.name;
      if (isFirst && isLast && !voice) continue;
      if (isFirst) parts = [];
      parts.push({ voiceId: await this.#voiceFor(language, voice), text });
      if (isLast) recordParts(await this.getVoiceIdFromLang(language), parts);
    }
  }

  #request({ lang, text, passage }: SentencePart, voice: string): SpeechSynthesisRequest {
    return { lang, text, voice, pitch: this.#pitch, ...(passage && { passage }) };
  }

  // Requests with their voices resolved exactly as playback does.
  async #requestsOf(parts: SentencePart[]): Promise<SpeechSynthesisRequest[]> {
    const reqs: SpeechSynthesisRequest[] = [];
    for (const part of parts) {
      reqs.push(this.#request(part, await this.#voiceFor(part.lang, part.voice)));
    }
    return reqs;
  }

  #requestsFor(marks: TTSMark[]): Promise<SpeechSynthesisRequest[]> {
    return this.#requestsOf(marks.map((mark) => ({ ...mark, lang: mark.language })));
  }

  // The marks from `from` within `horizonSec` of estimated audio (at least the
  // first, at most PREFETCH_AHEAD_MARKS).
  async #marksAhead(marks: TTSMark[], from: number, horizonSec: number): Promise<TTSMark[]> {
    const ahead: TTSMark[] = [];
    let seconds = 0;
    for (let i = from; i < marks.length && ahead.length < PREFETCH_AHEAD_MARKS; i++) {
      const mark = marks[i]!;
      const voice = await this.#voiceFor(mark.language, mark.voice);
      seconds += estimateSentenceSeconds(mark.text, mark.language, voice);
      if (ahead.length > 0 && seconds > horizonSec) break;
      ahead.push(mark);
    }
    return ahead;
  }

  // A prefetched sentence counts as buffered once its audio exists, as an Edge
  // preload does once synthesized.
  #onPrefetchDelivered = (req: SpeechSynthesisRequest, result: SpeechSynthesisResult) => {
    if (req.voice) this.#recordDurations(req.voice, req.text, result.boundaries);
  };

  // Tell a windowed provider which marks come next.
  async #prefetchAhead(marks: TTSMark[], from: number, signal: AbortSignal) {
    if (!this.provider.prefetch) return;
    const ahead = await this.#marksAhead(marks, from, PREFETCH_AHEAD_SEC);
    if (signal.aborted) return;
    this.provider.prefetch(await this.#requestsFor(ahead), 'listen', signal, {
      onDelivered: this.#onPrefetchDelivered,
    });
  }

  async *#preload(marks: TTSMark[], signal: AbortSignal) {
    await this.#noteParts(marks);
    // The lookahead cannot see past the current paragraph: hint each upcoming
    // paragraph's first minute at background priority, and let the scheduler's
    // lookahead do the rest once the paragraph starts.
    if (this.provider.prefetch) {
      const reqs = await this.#requestsFor(await this.#marksAhead(marks, 0, PRELOAD_AHEAD_SEC));
      if (reqs.length && !signal.aborted) {
        const first = reqs[0];
        this.provider.prefetch(reqs, 'listen', signal, {
          background: true,
          onDelivered: (req, result) => {
            this.#onPrefetchDelivered(req, result);
            if (req === first && !signal.aborted) this.#prepareAhead(req, result.audio);
          },
        });
      }
      yield { code: 'end', message: 'Preload finished' } as TTSMessageEvent;
      return;
    }
    // The first sentence is worth waiting for, since playback starts with it. The
    // rest follow in the background; the provider's in-flight dedup keeps this
    // from racing duplicate requests against the playback scheduler.
    const synthesize = async (index: number) => {
      const mark = marks[index]!;
      this.#preloading.add(mark);
      try {
        const voiceId = await this.#voiceFor(mark.language, mark.voice);
        const req = this.#request({ ...mark, lang: mark.language }, voiceId);
        const audio = await this.#synthesizeWithRetry(req, signal, { background: true });
        if (audio) this.#recordDurations(voiceId, mark.text, audio.boundaries);
        if (audio && index === 0 && !signal.aborted) this.#prepareAhead(req, audio.data);
      } catch (err) {
        console.warn('Error preloading mark', index, err);
      } finally {
        this.#preloading.delete(mark);
      }
    };
    if (marks.length && !signal.aborted) {
      this.#currentVoiceId = await this.getVoiceIdFromLang(marks[0]!.language);
      await synthesize(0);
    }
    void (async () => {
      for (let i = 1; i < marks.length && !signal.aborted; i++) await synthesize(i);
    })();

    yield {
      code: 'end',
      message: 'Preload finished',
    } as TTSMessageEvent;
  }

  // Detached scheduler: fetches, prepares, and schedules chunks ahead of the
  // playhead under the player's backpressure. Never throws; failures surface
  // through the event queue.
  async #runScheduler(
    marks: TTSMark[],
    signal: AbortSignal,
    generation: number,
    queue: AsyncQueue<SpeakQueueEvent>,
    chunkMeta: ChunkMeta[],
  ): Promise<void> {
    const rate = this.#rate;
    try {
      await this.#noteParts(marks);
      for (const [index, mark] of marks.entries()) {
        if (signal.aborted || this.#activeGeneration !== generation) return;
        await this.#prefetchAhead(marks, index, signal);
        // Voices resolve per mark: mixed-language sections speak (and record
        // durations under) the voice actually used for each sentence.
        const voiceId = await this.#voiceFor(mark.language, mark.voice);
        this.#speakingLang = mark.language;
        // The reading voice, which the player shows: never a character's.
        this.#currentVoiceId = await this.getVoiceIdFromLang(mark.language);

        const part = { ...mark, lang: mark.language };
        let req = this.#request(part, voiceId);
        if (index === 0) this.#playingParagraphKey = this.#preparedKey(req, rate);
        let audio: { data: ArrayBuffer; boundaries: TTSWordBoundary[] } | undefined;
        try {
          // The cache joins this request with a preload's: the tries they share
          // are the preload's, and playback still has its own.
          const shared = [...this.#preloading].some(({ text }) => text === mark.text);
          const tries = shared ? 2 * MAX_TRIES : MAX_TRIES;
          ({ req, audio } = await this.#synthesizePart(part, voiceId, signal, tries));
        } catch (error) {
          if (error instanceof SpeechSynthesisFatalError) {
            // Nothing later can succeed either (e.g. the daily quota is used up).
            queue.push({ kind: 'give-up', message: error.message });
            break;
          }
          const isRefused = error instanceof SpeechSynthesisRefusedError;
          if (error instanceof SpeechSynthesisPermanentError && !isRefused) {
            // Genuinely unsynthesizable sentence (server returned no audio):
            // skip it and keep going — a few bad sentences must not stop a
            // chapter. These don't count toward the offline stop budget.
            console.warn('No audio data received for:', mark.text);
            queue.push({ kind: 'chunk-skip', markName: mark.name });
            continue;
          }
          // A synthesis error that survived the retries: offline with this
          // sentence uncached, or a persistent service failure. Or the service
          // refused the sentence, which it may do with every one. Skip it so
          // cached neighbours still play (a cached section whose heading is
          // uncached must not stop on the heading), but stop after a RUN of
          // such sentences rather than silently skipping to the end of
          // the book. A later cached hit resets the budget below.
          const message = error instanceof Error ? error.message : String(error);
          this.#consecutiveSkips += 1;
          if (this.#consecutiveSkips > MAX_CONSECUTIVE_SKIPS) {
            console.warn('TTS stopping after consecutive skipped sentences:', message);
            queue.push({ kind: 'give-up', message, skipped: true });
            break;
          }
          const reason = isRefused ? 'refused' : 'unreachable';
          console.warn(`TTS skipping ${reason} sentence:`, mark.text, message);
          queue.push({ kind: 'chunk-skip', markName: mark.name, unreachable: !isRefused });
          continue;
        }
        if (!audio || signal.aborted || this.#activeGeneration !== generation) return;
        // A character still heard doesn't make up for a reading voice that is refused.
        if (
          req.voice === this.#currentVoiceId ||
          !this.provider.refusedVoice?.(this.#currentVoiceId)
        ) {
          this.#consecutiveSkips = 0;
        }
        this.#recordDurations(req.voice, mark.text, audio.boundaries);

        if (this.#player instanceof NativeAudioPlayer) {
          // Native playout: no decode/time-stretch here — the raw MP3 goes to the
          // AVPlayer, which stops it at the end of speech and time-stretches at
          // the pitch-preserving native rate. Only the tail is cut, so the file
          // still starts where it always did: word boundaries stay in original
          // media time, matching the player's media clock, and trimStartSec is
          // 0 by construction.
          const ready = await this.#player.waitUntilReady(generation);
          if (!ready || signal.aborted) return;
          const index = chunkMeta.length;
          const meta: ChunkMeta = {
            mark,
            boundaries: audio.boundaries,
            trimStartSec: 0,
            trimmedDurationSec: 0,
            req,
          };
          // Push before enqueue: the chunk-start event can arrive as soon as
          // the native side starts the item.
          chunkMeta.push(meta);
          try {
            const durationSec = await this.#player.scheduleRawChunk(generation, index, audio.data, {
              gapSec: gapAfterSentence(this.#sentenceGapSec, mark.text),
            });
            meta.trimmedDurationSec = durationSec;
            this.#recordDurations(req.voice, mark.text, audio.boundaries, durationSec);
          } catch (error) {
            console.warn('Failed to enqueue TTS audio for:', mark.text, error);
            queue.push({ kind: 'chunk-skip', markName: mark.name });
          }
          continue;
        }

        const webPlayer = this.#player;
        let prepared: PreparedChunk;
        try {
          const ahead = index === 0 ? this.#takePrepared(req, rate) : null;
          prepared = await (ahead ?? this.#prepareChunkBuffer(webPlayer, audio.data, rate));
        } catch (error) {
          // Malformed MP3 must not dead-end the session: same UX as no-audio.
          console.warn('Failed to decode TTS audio for:', mark.text, error);
          queue.push({ kind: 'chunk-skip', markName: mark.name });
          continue;
        }
        this.#recordDurations(req.voice, mark.text, audio.boundaries, prepared.trimmedDurationSec);

        const ready = await this.#player.waitUntilReady(generation);
        if (!ready || signal.aborted) return;
        chunkMeta.push({
          mark,
          boundaries: alignBoundariesToSpeech(audio.boundaries, prepared.trimStartSec),
          trimStartSec: prepared.trimStartSec,
          trimmedDurationSec: prepared.trimmedDurationSec,
          req,
        });
        this.#player.scheduleChunk(generation, prepared.buffer, {
          trimStartSec: prepared.trimStartSec,
          mediaScale: prepared.trimmedDurationSec / prepared.buffer.duration,
          gapSec: gapAfterSentence(this.#sentenceGapSec, mark.text),
        });
      }
      if (!signal.aborted && this.#activeGeneration === generation) {
        // Fires session-end synchronously when every mark was skipped or the
        // last chunk already ended, so the session always terminates.
        this.#player.endSession(generation);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      queue.push({ kind: 'error', message });
    }
  }

  #preparedKey(req: SpeechSynthesisRequest, rate: number): string {
    return JSON.stringify([req.lang, req.voice, req.pitch, req.text, !!req.passage, rate]);
  }

  // Prepare a preloaded paragraph's first sentence now, so the paragraph
  // doesn't open on decode and time-stretch. Preloads come in reading order:
  // once full, the nearest paragraphs are the ones kept.
  #prepareAhead(req: SpeechSynthesisRequest, data: ArrayBuffer): void {
    const player = this.#player;
    if (!(player instanceof WebAudioPlayer)) return;
    if (this.#preparedChunks.size >= MAX_PREPARED_CHUNKS) return;
    const key = this.#preparedKey(req, this.#rate);
    // A windowed preload can deliver a first sentence only as its paragraph
    // starts: added then, it would sit after the paragraphs that follow it.
    if (key === this.#playingParagraphKey || this.#preparedChunks.has(key)) return;
    // decodeAudioData detaches its input, which may be a cache's own copy.
    const prepared = this.#prepareChunkBuffer(player, data.slice(0), this.#rate);
    this.#preparedChunks.set(key, prepared);
    prepared.catch(() => {
      if (this.#preparedChunks.get(key) === prepared) this.#preparedChunks.delete(key);
    });
  }

  // A paragraph's prepared first sentence, used once. Whatever was prepared
  // before it belongs to paragraphs already passed.
  #takePrepared(req: SpeechSynthesisRequest, rate: number): Promise<PreparedChunk> | null {
    const key = this.#preparedKey(req, rate);
    const prepared = this.#preparedChunks.get(key);
    if (!prepared) return null;
    for (const passed of this.#preparedChunks.keys()) {
      this.#preparedChunks.delete(passed);
      if (passed === key) break;
    }
    return prepared;
  }

  async #prepareChunkBuffer(
    player: WebAudioPlayer,
    data: ArrayBuffer,
    rate: number,
  ): Promise<PreparedChunk> {
    // decodeAudioData resamples to the context rate (44.1/48kHz on real
    // devices, not the stream's 24kHz) — all math below must use the decoded
    // buffer's sampleRate.
    const decoded = await player.decode(data);
    const sampleRate = decoded.sampleRate;
    const channel = decoded.getChannelData(0);
    const bounds = findSpeechBounds(channel, sampleRate);
    const startSample = Math.floor(bounds.startSec * sampleRate);
    const endSample = Math.min(channel.length, Math.ceil(bounds.endSec * sampleRate));
    // A subarray is a view; timeStretch never writes its input and
    // createMonoBuffer copies, so no mutation can reach the decoded buffer.
    const trimmed = channel.subarray(startSample, endSample);
    const trimmedDurationSec = trimmed.length / sampleRate;
    const samples = rate !== 1 ? await timeStretchInWorker(trimmed, sampleRate, rate) : trimmed;
    const buffer = await player.createMonoBuffer(samples, sampleRate);
    // Silence-trimmed edges sit on non-zero samples; fade the buffer's own copy
    // so chunk starts/ends don't click against the inter-sentence gap.
    applyEdgeFade(buffer.getChannelData(0), sampleRate);
    return { buffer, trimStartSec: startSample / sampleRate, trimmedDurationSec };
  }

  // Poll the audio clock (visual concern only, so rAF throttling with the
  // screen off is fine) and tell the controller which word is being spoken.
  // The player reports original (rate-1.0) media time, so the boundary
  // ticks need no rescaling for trim or rate.
  #startWordTracking(generation: number, chunkIndex: number, meta: ChunkMeta): void {
    this.#stopWordTracking();
    const controller = this.controller;
    if (!controller) return;
    // Always hand the words to the controller — with boundaries it highlights
    // word-by-word; with none it draws the sentence highlight that was
    // suppressed at mark dispatch (see TTSController.prepareSpeakWords).
    controller.prepareSpeakWords(meta.boundaries.map((boundary) => boundary.text));
    if (!meta.boundaries.length) return;
    let lastIndex = -1;
    const tick = () => {
      if (this.#activeGeneration !== generation && !this.getUnheardMs()) {
        this.#wordTrackingRafId = null;
        return;
      }
      const pos = this.#player.getPlaybackPosition(generation);
      // Guard the one-frame window around a transition where this tick still
      // holds the previous chunk's boundaries.
      if (pos && pos.chunkIndex === chunkIndex) {
        const index = findBoundaryIndexAtTime(meta.boundaries, pos.mediaTimeSec);
        if (index !== lastIndex && index >= 0) {
          lastIndex = index;
          controller.dispatchSpeakWord(index);
        }
      }
      this.#wordTrackingRafId = requestAnimationFrame(tick);
    };
    this.#wordTrackingRafId = requestAnimationFrame(tick);
  }

  #stopWordTracking(): void {
    if (this.#wordTrackingRafId !== null) {
      cancelAnimationFrame(this.#wordTrackingRafId);
      this.#wordTrackingRafId = null;
    }
  }

  async pause() {
    if (!this.#isPlaying) return true;
    await this.#player.pauseContext();
    return true;
  }

  async resume() {
    // Throws when the context refuses to run again (iOS post-interruption);
    // the controller's catch stops playback visibly instead of showing
    // "playing" over silence.
    await this.#player.resumeContext();
    return true;
  }

  async stop(handover = false) {
    // A handover (the next paragraph starting) keeps what was prepared for it.
    if (!handover) {
      this.#heardUntil = 0;
      this.#preparedChunks.clear();
      this.#playingParagraphKey = null;
    }
    await this.stopInternal();
  }

  protected async stopInternal() {
    if (!this.getUnheardMs()) this.#stopWordTracking();
    this.#isPlaying = false;
    if (this.#activeGeneration !== null) {
      this.#activeGeneration = null;
      // Unblock a generator awaiting the queue; without this a stop() outside
      // the abort path would leave the consumer parked forever.
      this.#activeQueue?.push({ kind: 'error', message: 'Aborted' });
      this.#activeQueue = null;
      this.#player.abortSession();
    }
  }

  // Nobody watches a hidden page, and its timers can be late.
  #outputDelayMs(): number {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return 0;
    // The native player's events come with the sound.
    if (this.#player instanceof NativeAudioPlayer) return 0;
    return this.#player.getOutputDelaySec() * 1000;
  }

  getUnheardMs(): number {
    return Math.max(0, this.#heardUntil - performance.now());
  }

  getChunkPosition(): number | null {
    const { generation, chunkMeta } =
      this.getUnheardMs() && this.#ended
        ? this.#ended
        : { generation: this.#activeGeneration, chunkMeta: this.#chunkMeta };
    if (generation === null) return null;
    const pos = this.#player.getPlaybackPosition(generation);
    if (!pos) return null;
    const meta = chunkMeta[pos.chunkIndex];
    if (!meta) return null;
    // Trim-relative and clamped: the section timeline sums TRIMMED durations,
    // while the player reports untrimmed media time (kept that way for word
    // boundaries).
    const within = Math.min(
      Math.max(pos.mediaTimeSec - meta.trimStartSec, 0),
      meta.trimmedDurationSec,
    );
    // The position is in the sentence, which can play in several parts.
    let before = 0;
    for (let i = pos.chunkIndex - 1; chunkMeta[i]?.mark.name === meta.mark.name; i--) {
      before += chunkMeta[i]!.trimmedDurationSec;
    }
    return before + within;
  }

  // Only for a paragraph: it can run on over the page with no word to follow.
  getChunkProgress(): number | null {
    if (!this.#paragraphMarks || this.#activeGeneration === null) return null;
    const pos = this.#player.getPlaybackPosition(this.#activeGeneration);
    const meta = pos && this.#chunkMeta[pos.chunkIndex];
    if (!meta) return null;
    const { mark, trimStartSec, trimmedDurationSec } = meta;
    const heard = (pos.mediaTimeSec - trimStartSec) / (trimmedDurationSec || Infinity);
    // Lines in the voice of a character are parts of it with audio of their own.
    const parts = this.#speakingMarks.filter(({ name }) => name === mark.name);
    const length = (marks: TTSMark[]) => marks.reduce((sum, { text }) => sum + text.length, 0);
    const before = length(parts.slice(0, parts.indexOf(mark)));
    return (before + Math.min(Math.max(heard, 0), 1) * mark.text.length) / length(parts);
  }

  async setRate(rate: number) {
    // Web path: applied client-side via time-stretch (Sonic) at schedule time;
    // takes effect on the next speak() session (the controller restarts
    // playback on rate changes). Native path: applied live by the AVPlayer.
    this.#rate = rate;
    if (this.#player instanceof NativeAudioPlayer) {
      await this.#player.setRate(rate);
    }
  }

  async setPitch(pitch: number) {
    // Passed through to the provider per synthesis request (Edge accepts
    // pitch in [0.5 .. 1.5]).
    this.#pitch = pitch;
  }

  async setVoice(voice: string) {
    const selectedVoice = this.voices.find((v) => v.id === voice);
    if (selectedVoice) {
      this.#currentVoiceId = selectedVoice.id;
    }
  }

  setSentenceGap(sec: number): void {
    this.#sentenceGapSec = sec;
  }

  setParagraphGap(sec: number): void {
    this.#paragraphGapSec = sec;
  }

  registerSectionManifest(section: number, marks: SectionMark[]): Promise<void> | void {
    if (this.provider instanceof CachingProvider) {
      return this.provider.registerSectionManifest(section, marks);
    }
  }

  // Per-ordinal cached durations for the section under the current voice,
  // consumed by the timeline's hydration pass.
  async getSectionDurations(section: number, roleVoices: string[]): Promise<Map<number, number>> {
    if (!(this.provider instanceof CachingProvider)) return new Map();
    return this.provider.getSectionDurations(section, this.#currentVoiceId, ...roleVoices);
  }

  // ── Headless pre-synthesis (TTSDownloader CacheWarmer) ─────────────────

  // Whether this client has a persistent cache to download into.
  canDownload(): boolean {
    return this.provider instanceof CachingProvider;
  }

  // Chapter downloads: hand a windowed provider the whole section on the
  // download lane (cached sentences are filtered out by CachingProvider).
  // Whether it did: its sentences then arrive in windows, in any order.
  async prefetchSentences(sentences: SentencePart[], signal?: AbortSignal): Promise<boolean> {
    if (!this.provider.prefetch) return false;
    const reqs = await this.#requestsOf(sentences);
    this.provider.prefetch(reqs, 'download', signal ?? new AbortController().signal);
    return true;
  }

  // The ordinals of a section's sentences already stored, with their marks
  // recorded, keyed exactly as warmSentence keys them (a whole section in a
  // few queries).
  async cachedSentences(
    section: number,
    sentences: { ordinal: number; parts: SentencePart[] }[],
  ): Promise<Set<number>> {
    if (!(this.provider instanceof CachingProvider)) return new Set();
    const keyed = [];
    for (const { ordinal, parts } of sentences) {
      keyed.push({ ordinal, reqs: await this.#requestsOf(parts) });
    }
    return this.provider.cachedSentences(section, keyed);
  }

  // Synthesize one sentence into the cache (a hit is a no-op) and record its
  // key against the section manifest. Resolves the voice exactly as live
  // playback does, so the computed key matches. A sentence that a tag splits
  // is synthesized part by part, as playback speaks it, and recorded with
  // every part's key, as playback records it, once every part is in the
  // store (a failed cache write still returns the audio). Returns whether
  // audio is now cached for it.
  async warmSentence(
    section: number,
    ordinal: number,
    parts: SentencePart[],
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (!(this.provider instanceof CachingProvider)) return false;
    const reqs: SpeechSynthesisRequest[] = [];
    for (const part of parts) {
      const { lang, text } = part;
      const voiceId = await this.#voiceFor(lang, part.voice);
      try {
        // Retry transient failures exactly like live playback: a single network
        // blip (DNS, socket reset) must not drop a sentence and fail a chapter.
        // Abort with the caller's signal so cancelling a download interrupts an
        // in-flight synthesis instead of waiting for it to finish. An aborted
        // synthesis resolves undefined: nothing was cached, so record nothing.
        const { req, audio } = await this.#synthesizePart(
          part,
          voiceId,
          signal ?? new AbortController().signal,
        );
        if (!audio) return false;
        reqs.push(req);
      } catch (err) {
        // A fatal failure (quota) ends the whole download, not just this
        // sentence: let it reach the downloader.
        if (err instanceof SpeechSynthesisFatalError) throw err;
        // Offline / permanent failure: leave the ordinal unrecorded so the
        // section stays incomplete and can be retried later.
        console.warn(
          `[TTS] warmSentence FAIL s=${section} o=${ordinal} lang=${lang} voice=${voiceId} ` +
            `text="${text.slice(0, 80)}" err=${err instanceof Error ? err.message : String(err)}`,
        );
        return false;
      }
    }
    const cached = await this.provider.cachedSentences(section, [{ ordinal, reqs }]);
    return cached.has(ordinal);
  }

  async beginDownloadSections(sections: number[]): Promise<void> {
    if (this.provider instanceof CachingProvider) {
      await this.provider.beginDownloadSections(sections);
    }
  }

  async completeDownloadSections(sections: number[]): Promise<void> {
    if (this.provider instanceof CachingProvider) {
      await this.provider.completeDownloadSections(sections);
    }
  }

  async cancelDownloadSections(sections: number[]): Promise<void> {
    if (this.provider instanceof CachingProvider) {
      await this.provider.cancelDownloadSections(sections);
    }
  }

  async clearDownloads(): Promise<void> {
    if (this.provider instanceof CachingProvider) {
      await this.provider.clearDownloads();
    }
  }

  async compactCache(): Promise<void> {
    if (this.provider instanceof CachingProvider) await this.provider.compact();
  }

  async getSectionCacheStatuses(): Promise<
    Map<
      number,
      { total: number; recorded: number; packed: boolean; pinned: boolean; active: boolean }
    >
  > {
    if (!(this.provider instanceof CachingProvider)) return new Map();
    return this.provider.getSectionStatuses();
  }

  async getCacheBytes(): Promise<number> {
    if (!(this.provider instanceof CachingProvider)) return 0;
    return this.provider.totalCacheBytes();
  }

  async getAllVoices(): Promise<TTSVoice[]> {
    // Initialized, each voice keeps the provider's own flag (a voice the plan
    // lacks stays disabled); otherwise none is usable.
    return this.initialized
      ? this.voices
      : this.voices.map((voice) => ({ ...voice, disabled: true }));
  }

  async getVoices(lang: string) {
    return groupProviderVoices(
      this.provider,
      this.name,
      await this.getAllVoices(),
      lang,
      !this.initialized,
    );
  }

  setPrimaryLang(lang: string) {
    this.#primaryLang = lang;
  }

  async settleCapabilities(lang: string): Promise<void> {
    if (!this.provider.paragraphRequests) return;
    const voiceId = await this.getVoiceIdFromLang(lang);
    this.#paragraphMarks = this.provider.paragraphRequests(voiceId) === 'whole';
  }

  getCapabilities(): TTSCapabilities {
    return {
      wordBoundaries: true,
      mediaClock: true,
      gapControl: true,
      // The native player time-stretches live; the web path bakes the rate
      // into the scheduled buffers, so it needs a session restart.
      liveRateChange: this.#player instanceof NativeAudioPlayer,
      // Only the web path carries an audio clock across sessions; the native
      // queue starts each session fresh, so its paragraph pause stays with the
      // controller.
      scheduledGaps: !(this.#player instanceof NativeAudioPlayer),
      windowedPrefetch: !!this.provider.prefetch,
      preloadsAudio: true,
      paragraphMarks: this.#paragraphMarks,
    };
  }

  getGranularities(): TTSGranularity[] {
    return ['sentence'];
  }

  getVoiceId(): string {
    return this.#currentVoiceId;
  }

  getSpeakingLang(): string {
    return this.#speakingLang;
  }

  get providerLabel() {
    return this.provider.label;
  }

  // A library download never started a player. Stopping the native player
  // here would interrupt the book the user is listening to.
  async closeProvider(): Promise<void> {
    await this.provider.shutdown?.();
  }

  async shutdown(): Promise<void> {
    await this.stopInternal();
    this.#preparedChunks.clear();
    await this.#player.shutdown();
    await this.closeProvider();
    this.initialized = false;
    this.voices = [];
  }
}
