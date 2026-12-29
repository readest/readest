// Gapless chunk scheduler on a persistent Web Audio context.
//
// Sentence buffers are scheduled back-to-back into an always-running
// AudioContext so the OS-level output stream never stops between sentences or
// paragraphs — per-sentence track restarts are what let Bluetooth fade-in /
// noise gates swallow the first word (#3851) and what put audible gaps
// between sentences (#2033). Chunk transitions ride source onended callbacks
// (background-safe when rAF and timers are throttled with the screen off);
// word-highlight polling is the only rAF consumer, and it lives in the client.
//
// The real AudioContext is a MODULE-LEVEL SINGLETON shared by all player
// instances and never closed: a fresh TTSController (and thus client+player)
// is constructed per tts-speak, and WebKit caps live AudioContexts (~4 on
// iOS) — per-player contexts would leak until every new one is born suspended
// and TTS goes silent. Sessions are isolated purely by generation tokens.
//
// This module speaks to the context through structural interfaces so jsdom
// tests can drive a fake clock.
//
// iOS now-playing note: TTS has no HTMLMediaElement (chunks connect straight
// to ctx.destination), so WebKit never publishes a now-playing session for it.
// Routing the graph through a MediaStreamAudioDestinationNode + <audio> was
// tried and reverted: WebKit then published the element's own stream clock,
// fighting setPositionState on the lock screen/CarPlay (jumping timeline) and
// rendering underrun glitches while the context was suspended. iOS instead
// drives MPNowPlayingInfoCenter/MPRemoteCommandCenter natively via the
// native-tts plugin (getMediaSession -> TauriMediaSession).

import { getOSPlatform } from '@/utils/misc';
import type { TTSAudioPlayer } from './TTSAudioPlayer';

export interface TTSAudioBuffer {
  readonly sampleRate: number;
  readonly length: number;
  readonly duration: number;
  getChannelData(channel: number): Float32Array;
  copyToChannel(source: Float32Array, channel: number): void;
}

export interface TTSAudioBufferSourceNode {
  buffer: TTSAudioBuffer | null;
  onended: (() => void) | null;
  connect(destination: unknown): void;
  start(when?: number, offset?: number, duration?: number): void;
  stop(when?: number): void;
}

export interface TTSAudioGainNode {
  readonly gain: {
    readonly value: number;
    cancelScheduledValues(time: number): unknown;
    setValueAtTime(value: number, time: number): unknown;
    linearRampToValueAtTime(value: number, time: number): unknown;
  };
  connect(destination: unknown): void;
}

export interface TTSAudioContext {
  readonly currentTime: number;
  readonly outputLatency?: number;
  readonly state: string; // 'running' | 'suspended' | 'interrupted' | 'closed'
  readonly destination: unknown;
  onstatechange: (() => void) | null;
  resume(): Promise<void>;
  suspend(): Promise<void>;
  close(): Promise<void>;
  createBufferSource(): TTSAudioBufferSourceNode;
  createGain(): TTSAudioGainNode;
  createBuffer(numberOfChannels: number, length: number, sampleRate: number): TTSAudioBuffer;
  decodeAudioData(data: ArrayBuffer): Promise<TTSAudioBuffer>;
}

export interface ChunkTiming {
  // Leading trim in original (rate-1.0) media time; word boundaries live there.
  trimStartSec: number;
  // originalTrimmedDuration / outputDuration (≈ playback rate).
  mediaScale: number;
  // Silence scheduled after this chunk; the caller rate-scales it.
  gapSec: number;
}

export interface SessionOptions {
  // Silence to leave between the previous session's last sample and this
  // session's first one, scheduled on the audio clock. A paragraph is one
  // session, so this is the inter-paragraph pause: putting it here (rather
  // than sleeping between sessions) lets the next paragraph's synthesis and
  // decode run *inside* the pause instead of extending it (#5750).
  startAfterPreviousSec?: number;
}

export type WebAudioPlayerEvent =
  | { type: 'chunk-start'; chunkIndex: number }
  | { type: 'session-end' }
  | { type: 'context-error'; message: string };

interface ScheduledChunk {
  index: number;
  buffer: TTSAudioBuffer;
  // Null when scheduled while paused: it starts on Play.
  output: { source: TTSAudioBufferSourceNode; gain: TTSAudioGainNode['gain'] } | null;
  startTime: number;
  duration: number;
  timing: ChunkTiming;
  ended: boolean;
}

interface PlayerSession {
  generation: number;
  onEvent: (event: WebAudioPlayerEvent) => void;
  chunks: ScheduledChunk[];
  nextStartTime: number;
  // Audio-clock time of the user's pause, or null while playing.
  pausedAt: number | null;
  // Audio-clock time of the latest sound reported as heard.
  heardAt: number;
  ended: boolean;
  endedEmitted: boolean;
  waiters: Array<(ready: boolean) => void>;
}

// Where a session's sound is, without the audio itself.
interface SessionTimes extends Pick<PlayerSession, 'generation' | 'pausedAt' | 'heardAt'> {
  chunks: Pick<ScheduledChunk, 'index' | 'startTime' | 'duration' | 'timing'>[];
}

const timesOf = ({ generation, pausedAt, heardAt, chunks }: PlayerSession): SessionTimes => ({
  generation,
  pausedAt,
  heardAt,
  chunks: chunks.map(({ index, startTime, duration, timing }) => ({
    index,
    startTime,
    duration,
    timing,
  })),
});

// Small offset so start() never lands in the past between the read of
// currentTime and the schedule call.
const SCHEDULE_SAFETY_SEC = 0.03;
// Speech cut off mid-wave pops, so it fades out, and back in on Play.
const FADE_SEC = 0.01;
// Suspending drops what the output has queued, the fade included. That can be
// more than outputLatency says.
const SUSPEND_DELAY_MS = 500;
// Screen-off JS throttling must not starve the queue between onended and the
// next schedule, so the pending budget deepens when the page is hidden.
const MAX_PENDING_VISIBLE = 2;
const MAX_PENDING_HIDDEN = 5;
// Bounds decoded PCM at slow rates (0.2x stretches a 30s sentence to 150s).
const MAX_AHEAD_SEC = 60;

// A default AudioContext asks Android for a low-latency stream, which a device
// with an MMAP output path plays past the mixer. A BOOX Palma 3 (Android 16)
// never applied the system volume there, so Read Aloud played at full volume
// with media muted. A 'playback' context asks for a power-saving stream, which
// Android never puts on MMAP, so the mixer applies the volume.
export const createAudioContext = (): AudioContext =>
  getOSPlatform() === 'android'
    ? new AudioContext({ latencyHint: 'playback' })
    : new AudioContext();

let sharedContext: TTSAudioContext | null = null;

const getSharedContext = (): TTSAudioContext => {
  if (!sharedContext) {
    sharedContext = createAudioContext() as unknown as TTSAudioContext;
  }
  return sharedContext;
};

// Warm up (create + resume) the shared context. Call this synchronously in a
// user-gesture handler: speak() itself runs after network awaits, outside
// WebKit's gesture window, where resume() can be rejected by autoplay policy.
export const ensureSharedAudioContext = async (): Promise<void> => {
  if (typeof AudioContext === 'undefined') return;
  try {
    const ctx = getSharedContext();
    if (ctx.state !== 'running') {
      await ctx.resume();
    }
  } catch (err) {
    console.warn('[TTS] audio context warmup failed', err);
  }
};

// Inaudible background keep-alive for a page that must stay schedulable.
//
// When the app is backgrounded (or the screen locks) the WebView page becomes
// hidden, and Chromium throttles — then outright freezes — a hidden page's
// timers and task queues. A page that is emitting audio is exempt: that is
// precisely why Edge TTS keeps reading with the screen off (its speech is
// audible WebAudio output) while system TTS stops after a page. Merely having a
// running-but-idle context does NOT earn the exemption — Chromium keys off
// actual, non-silent output — so we play a continuous 40 Hz tone at ~-62 dBFS:
// below the reach of phone speakers and masked to inaudibility by the speech,
// but non-silent enough to keep the page "audible" and its timers alive.
//
// Two things depend on it: the JS-driven per-sentence auto-advance loop that
// direct-speak engines rely on while playing (#4408), and — for EVERY engine —
// the media-session transport handlers of a *paused* session, which live in the
// page even though the notification itself is served by the native foreground
// service (#5561).
//
// The tone plays only while it is needed, because some Bluetooth headphones
// whine at any non-zero signal, however quiet (#8708): while the page is
// hidden (Chromium never freezes a visible one), and not while the media
// service resumes the session's native player itself on Play (#8478).
const KEEP_ALIVE_FREQ_HZ = 40;
const KEEP_ALIVE_GAIN = 0.0008;
let keepAliveCtx: AudioContext | null = null;
let keepAliveOsc: OscillatorNode | null = null;
let keepAliveGain: GainNode | null = null;
let keepAliveWanted = false;
let keepAliveNativePlayout = false;

const startKeepAliveTone = (): void => {
  if (typeof AudioContext === 'undefined') return;
  if (keepAliveOsc) return;
  try {
    // A context of its OWN, never the shared one: buffered engines suspend the
    // shared context to pause (WebAudioPlayer.pauseContext), which would
    // silence the tone exactly when a paused session needs it — and resuming
    // that context to feed the tone would un-pause the speech.
    if (!keepAliveCtx) keepAliveCtx = createAudioContext();
    const ctx = keepAliveCtx;
    // TTS only ever starts from a user gesture, so the page has sticky
    // activation and the context comes up running; nudge it best-effort in
    // case autoplay policy left it suspended.
    if (ctx.state !== 'running') void ctx.resume();
    const osc = ctx.createOscillator();
    osc.frequency.value = KEEP_ALIVE_FREQ_HZ;
    const gain = ctx.createGain();
    gain.gain.value = KEEP_ALIVE_GAIN;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    keepAliveOsc = osc;
    keepAliveGain = gain;
  } catch (err) {
    console.warn('[TTS] audio keep-alive start failed', err);
  }
};

const stopKeepAliveTone = (): void => {
  if (!keepAliveOsc && !keepAliveGain) return;
  try {
    keepAliveOsc?.stop();
    keepAliveOsc?.disconnect();
    keepAliveGain?.disconnect();
    // Close rather than suspend: an idle-but-running context still renders
    // silence to an open output stream, and unlike the shared context this one
    // has no other use. A later start() builds a fresh one, which is also the
    // path that has to work when Pause arrives with the app already hidden.
    void keepAliveCtx?.close();
  } catch (err) {
    console.warn('[TTS] audio keep-alive stop failed', err);
  }
  keepAliveCtx = null;
  keepAliveOsc = null;
  keepAliveGain = null;
};

const syncKeepAliveTone = (): void => {
  if (keepAliveWanted && !keepAliveNativePlayout && document.visibilityState === 'hidden') {
    startKeepAliveTone();
  } else {
    stopKeepAliveTone();
  }
};

export const startAudioKeepAlive = (): void => {
  if (keepAliveWanted || typeof document === 'undefined') return;
  keepAliveWanted = true;
  document.addEventListener('visibilitychange', syncKeepAliveTone);
  syncKeepAliveTone();
};

export const stopAudioKeepAlive = (): void => {
  if (!keepAliveWanted) return;
  keepAliveWanted = false;
  document.removeEventListener('visibilitychange', syncKeepAliveTone);
  stopKeepAliveTone();
};

// Mirrors the nativePlayout flag last sent to Android's media service: while
// it holds, Play and Pause act on the native player even with the page frozen.
export const setKeepAliveNativePlayout = (nativePlayout: boolean): void => {
  keepAliveNativePlayout = nativePlayout;
  if (keepAliveWanted) syncKeepAliveTone();
};

export class WebAudioPlayer implements TTSAudioPlayer {
  #createContext: () => TTSAudioContext;
  #usesSharedContext: boolean;
  #ctx: TTSAudioContext | null = null;
  #generation = 0;
  #session: PlayerSession | null = null;
  // The last session that played to its end: the speakers may still play that.
  #finished: SessionTimes | null = null;
  #userPaused = false;
  // Audio-clock time the last naturally-ended session stopped sounding, or 0
  // when there is nothing to hand over (first session, or one that was aborted
  // mid-playback by a stop/seek/skip). Consumed by the next startSession.
  #carryOverEndTime = 0;

  constructor(createContext?: () => TTSAudioContext) {
    this.#createContext = createContext ?? getSharedContext;
    this.#usesSharedContext = !createContext;
  }

  async ensureContext(): Promise<TTSAudioContext> {
    if (!this.#ctx) {
      this.#ctx = this.#createContext();
      this.#ctx.onstatechange = () => this.#handleStateChange();
    }
    if (this.#ctx.state !== 'running' && !this.#userPaused) {
      await this.#resume(this.#ctx);
    }
    return this.#ctx;
  }

  // A pause while the context wakes finds it not running and leaves it be
  // (pauseContext): suspend it once awake. False when it was paused meanwhile.
  async #resume(ctx: TTSAudioContext): Promise<boolean> {
    await ctx.resume();
    if (!this.#userPaused) return true;
    await ctx.suspend();
    return false;
  }

  async decode(data: ArrayBuffer): Promise<TTSAudioBuffer> {
    const ctx = await this.ensureContext();
    return ctx.decodeAudioData(data);
  }

  async createMonoBuffer(samples: Float32Array, sampleRate: number): Promise<TTSAudioBuffer> {
    const ctx = await this.ensureContext();
    const buffer = ctx.createBuffer(1, samples.length, sampleRate);
    buffer.copyToChannel(samples, 0);
    return buffer;
  }

  startSession(onEvent: (event: WebAudioPlayerEvent) => void, opts?: SessionOptions): number {
    this.abortSession();
    const generation = ++this.#generation;
    // Consume the handover once: a session that is later aborted must not pass
    // the same deadline on to the one after it.
    const carryOver = this.#carryOverEndTime;
    this.#carryOverEndTime = 0;
    this.#session = {
      generation,
      onEvent,
      chunks: [],
      nextStartTime: carryOver > 0 ? carryOver + Math.max(0, opts?.startAfterPreviousSec ?? 0) : 0,
      pausedAt: null,
      heardAt: 0,
      ended: false,
      endedEmitted: false,
      waiters: [],
    };
    // A new session is meant to be heard: a pause left from the previous one
    // must not keep the context suspended.
    this.#userPaused = false;
    console.log(`[TTS] session ${generation} start`);
    return generation;
  }

  scheduleChunk(generation: number, buffer: TTSAudioBuffer, timing: ChunkTiming): void {
    const session = this.#session;
    const ctx = this.#ctx;
    if (!session || session.generation !== generation || !ctx) return;
    const now = session.pausedAt ?? ctx.currentTime;
    const start = Math.max(session.nextStartTime, now + SCHEDULE_SAFETY_SEC);
    const chunk: ScheduledChunk = {
      index: session.chunks.length,
      buffer,
      output: null,
      startTime: start,
      duration: buffer.duration,
      timing,
      ended: false,
    };
    session.chunks.push(chunk);
    session.nextStartTime = start + buffer.duration + Math.max(0, timing.gapSec);
    if (session.pausedAt === null) this.#startChunk(ctx, session, chunk);
    console.log(
      `[TTS] schedule ${generation}:${chunk.index} at ${start.toFixed(2)} dur ${buffer.duration.toFixed(2)}`,
    );
    // The first chunk, or one whose predecessor already ended while its audio
    // was still being fetched: no onended is left to announce it.
    const previous = session.chunks[chunk.index - 1];
    if (!previous || previous.ended) {
      session.onEvent({ type: 'chunk-start', chunkIndex: chunk.index });
    }
  }

  endSession(generation: number): void {
    const session = this.#session;
    if (!session || session.generation !== generation) return;
    session.ended = true;
    // Fires synchronously when nothing is unfinished: a session whose marks
    // were all skipped (zero chunks) or whose last onended beat endSession
    // must still end, or auto-advance dead-ends with controls stuck playing.
    this.#maybeEmitSessionEnd(session);
  }

  abortSession(): void {
    const session = this.#session;
    if (!session) return;
    this.#session = null;
    // One without audio leaves the speakers with the session before it.
    if (session.chunks.length) this.#finished = session.endedEmitted ? timesOf(session) : null;
    // A session cut short (stop, seek, skip to another sentence) has no end to
    // hand over: its scheduled tail never sounds, so the next session must
    // start from the live clock. The handover between two paragraphs aborts
    // too, but only after session-end already recorded the real end time.
    if (!session.endedEmitted) this.#carryOverEndTime = 0;
    if (this.#ctx) this.#fadeOut(this.#ctx, session);
    const waiters = session.waiters;
    session.waiters = [];
    for (const waiter of waiters) waiter(false);
    console.log(`[TTS] session ${session.generation} abort`);
  }

  async waitUntilReady(generation: number): Promise<boolean> {
    for (;;) {
      const session = this.#session;
      if (!session || session.generation !== generation) return false;
      if (this.#isReadyForMore(session)) return true;
      const ready = await new Promise<boolean>((resolve) => {
        session.waiters.push(resolve);
      });
      if (!ready) return false;
    }
  }

  async pauseContext(): Promise<void> {
    this.#userPaused = true;
    const ctx = this.#ctx;
    const session = this.#session;
    if (ctx?.state !== 'running') return;
    if (session) {
      const pausedAt = (session.pausedAt ??= ctx.currentTime);
      this.#fadeOut(ctx, session);
      await new Promise((resolve) => setTimeout(resolve, SUSPEND_DELAY_MS));
      // Played, paused again, stopped or skipped meanwhile.
      if (!this.#userPaused || session.pausedAt !== pausedAt) return;
      if (this.#session !== session) return;
    }
    await ctx.suspend();
  }

  async resumeContext(): Promise<void> {
    this.#userPaused = false;
    const ctx = this.#ctx;
    if (!ctx) return;
    if (!(await this.#resume(ctx))) return;
    if (ctx.state !== 'running') {
      // iOS can refuse to leave 'interrupted' (e.g. right after a phone
      // call); fail loudly so the controller stops visibly instead of
      // showing "playing" over silence.
      throw new Error(`AudioContext failed to resume (state: ${ctx.state})`);
    }
    if (this.#session) this.#continueFromPause(ctx, this.#session);
  }

  isUserPaused(): boolean {
    return this.#userPaused;
  }

  // How far the speakers trail the audio clock, and so this player's events.
  getOutputDelaySec(): number {
    return this.#ctx?.outputLatency ?? 0;
  }

  getPlaybackPosition(generation: number): { chunkIndex: number; mediaTimeSec: number } | null {
    const sessions: (SessionTimes | null)[] = [this.#session, this.#finished];
    const session = sessions.find((s) => s?.generation === generation);
    const ctx = this.#ctx;
    if (!session || !ctx) return null;
    const first = session.chunks[0];
    if (!first) return null;
    // What the speakers play now: the clock runs ahead of them by the output
    // latency, which would light each word before it is heard.
    // Never back: outputLatency reads too low for a moment on Play.
    const heardNow = (session.pausedAt ?? ctx.currentTime) - this.getOutputDelaySec();
    const t = Math.max(session.heardAt, heardNow);
    session.heardAt = t;
    let active = first;
    for (const chunk of session.chunks) {
      if (chunk.startTime <= t) active = chunk;
      else break;
    }
    // Negative only before the first chunk starts, so its first word waits
    // for its audio instead of lighting during the pause before it.
    const within = Math.min(t - active.startTime, active.duration);
    return {
      chunkIndex: active.index,
      mediaTimeSec: active.timing.trimStartSec + within * active.timing.mediaScale,
    };
  }

  async shutdown(): Promise<void> {
    this.abortSession();
    this.#finished = null;
    if (this.#ctx && !this.#usesSharedContext) {
      // Test-injected contexts are owned by this player; the shared context
      // stays alive for the whole page (see module comment).
      await this.#ctx.close().catch(() => {});
    }
    this.#ctx = null;
  }

  // Each chunk fades on its own gain node: a shared one can stay at 0, since the
  // browser skips a gain change that comes due while nothing plays through it.
  #startChunk(ctx: TTSAudioContext, session: PlayerSession, chunk: ScheduledChunk, offset = 0) {
    const start = chunk.startTime + offset;
    const source = ctx.createBufferSource();
    const gainNode = ctx.createGain();
    const { gain } = gainNode;
    source.buffer = chunk.buffer;
    source.connect(gainNode);
    gainNode.connect(ctx.destination);
    source.onended = () => this.#handleChunkEnded(session, chunk);
    if (offset > 0) {
      gain.setValueAtTime(0, ctx.currentTime);
      gain.setValueAtTime(0, start);
      gain.linearRampToValueAtTime(1, start + FADE_SEC);
    }
    source.start(start, offset);
    chunk.output = { source, gain };
  }

  #fadeOut(ctx: TTSAudioContext, session: PlayerSession): void {
    const now = ctx.currentTime;
    for (const { output } of session.chunks) {
      if (!output) continue;
      const { source, gain } = output;
      // From where it is: another fade may still be running.
      const level = gain.value;
      gain.cancelScheduledValues(now);
      gain.setValueAtTime(level, now);
      gain.linearRampToValueAtTime(0, now + FADE_SEC);
      source.onended = null;
      source.stop(now + FADE_SEC);
    }
  }

  // A stopped source can't start again, so the unfinished chunks get new ones,
  // from where the pause came and later by the time it lasted.
  #continueFromPause(ctx: TTSAudioContext, session: PlayerSession): void {
    const { pausedAt } = session;
    if (pausedAt === null) return;
    session.pausedAt = null;
    const pausedFor = ctx.currentTime + SCHEDULE_SAFETY_SEC - pausedAt;
    session.nextStartTime += pausedFor;
    session.heardAt += pausedFor;
    for (const chunk of session.chunks) {
      if (chunk.ended) continue;
      const played = Math.max(0, pausedAt - chunk.startTime);
      chunk.startTime += pausedFor;
      this.#startChunk(ctx, session, chunk, played);
    }
  }

  #isReadyForMore(session: PlayerSession): boolean {
    const unfinished = session.chunks.reduce((n, c) => n + (c.ended ? 0 : 1), 0);
    const limit =
      typeof document !== 'undefined' && document.visibilityState === 'hidden'
        ? MAX_PENDING_HIDDEN
        : MAX_PENDING_VISIBLE;
    if (unfinished >= limit) return false;
    if (this.#ctx && session.chunks.length > 0) {
      const aheadSec = session.nextStartTime - this.#ctx.currentTime;
      if (aheadSec >= MAX_AHEAD_SEC) return false;
    }
    return true;
  }

  #handleChunkEnded(session: PlayerSession, chunk: ScheduledChunk): void {
    if (this.#session !== session) return;
    chunk.ended = true;
    const waiters = session.waiters;
    session.waiters = [];
    for (const waiter of waiters) waiter(true);
    const next = session.chunks[chunk.index + 1];
    if (next) {
      session.onEvent({ type: 'chunk-start', chunkIndex: next.index });
    }
    this.#maybeEmitSessionEnd(session);
  }

  #maybeEmitSessionEnd(session: PlayerSession): void {
    if (!session.ended || session.endedEmitted) return;
    if (session.chunks.some((c) => !c.ended)) return;
    session.endedEmitted = true;
    // Hand the audio clock to the next session. The last chunk's own trailing
    // gap is dropped: it was never sounded (nothing follows it in this
    // session), and the next session brings its own inter-paragraph pause.
    const last = session.chunks[session.chunks.length - 1];
    this.#carryOverEndTime = last ? last.startTime + last.duration : 0;
    session.onEvent({ type: 'session-end' });
  }

  #handleStateChange(): void {
    const ctx = this.#ctx;
    if (!ctx) return;
    if (ctx.state === 'running' || this.#userPaused) return;
    if (!this.#session) return;
    // Unexpected suspension (iOS 'interrupted', route change) during live
    // playback: try to keep going. If the OS refuses, the next user action
    // surfaces the failure through resumeContext().
    console.log(`[TTS] audio context ${ctx.state}; attempting auto-resume`);
    this.#resume(ctx).catch((err) => {
      console.warn('[TTS] audio context auto-resume failed', err);
      this.#session?.onEvent({
        type: 'context-error',
        message: `AudioContext ${ctx.state}`,
      });
    });
  }
}
