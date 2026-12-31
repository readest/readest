import { TTSGranularity, TTSMark, TTSVoice, TTSVoicesGroup } from './types';
import type { SectionMark } from './providers/cache';

type TTSMessageCode = 'boundary' | 'error' | 'end';

export interface TTSMessageEvent {
  code: TTSMessageCode;
  message?: string;
  mark?: string;
}

// What the active engine can actually do, so the controller and UI degrade
// uniformly instead of probing per-feature or comparing client identities.
export interface TTSCapabilities {
  // Reports word-boundary timings during playback: the controller highlights
  // word-by-word and suppresses the sentence highlight.
  wordBoundaries: boolean;
  // Has a real audio clock: getChunkPosition() returns positions, enabling
  // the scrubber/seek via the section timeline.
  mediaClock: boolean;
  // The inter-sentence gap setting applies.
  gapControl: boolean;
  // Rate changes apply to in-flight audio without restarting the session.
  liveRateChange: boolean;
  // Consecutive blocks are one continuous recording rather than separate
  // utterances, so the controller must not insert its own pauses between them —
  // the recording already contains the pauses its narrator made.
  continuousTimeline?: boolean;
  // Whether the source has text timing precise enough to draw a meaningful
  // highlight. Chapter-only audiobook mappings keep location/navigation but
  // disable the visual overlay.
  textHighlight?: boolean;
  // Schedules the pause between two blocks itself, as silence on its own audio
  // clock. The controller must not also sleep for it: doing both plays the gap
  // twice and puts synthesis latency on top of it instead of inside it (#5750).
  scheduledGaps?: boolean;
  // Preloads are cheap hints the engine batches into synthesis windows, not
  // immediate syntheses: the controller keeps minutes of upcoming paragraphs
  // requested instead of a fixed handful.
  windowedPrefetch?: boolean;
  // A preload synthesizes and keeps the audio, so preloading the next
  // chapter's opening pays off; engines that ignore preloads skip that work.
  preloadsAudio?: boolean;
  // A recording holds a paragraph, without the times of the sentences in it: the
  // text is marked, highlighted and stepped through a paragraph at a time.
  paragraphMarks?: boolean;
  // The audio plays in the native-tts plugin's playout player, in the app
  // process rather than the WebView, so Android's media service can pause and
  // resume it while the WebView is frozen (#8141).
  nativePlayout?: boolean;
}

export interface TTSClient {
  name: string;
  initialized: boolean;
  init(): Promise<boolean>;
  shutdown(): Promise<void>;
  speak(ssml: string, signal: AbortSignal, preload?: boolean): AsyncIterable<TTSMessageEvent>;
  pause(): Promise<boolean>;
  resume(): Promise<boolean>;
  // `handover` marks the stop the controller performs between two consecutive
  // utterances of the same session, as opposed to a real stop. An engine whose
  // timeline is continuous uses it to stay rolling instead of silencing itself;
  // engines that synthesize per utterance must stop either way and ignore it.
  stop(handover?: boolean): Promise<void>;
  setPrimaryLang(lang: string): void;
  setRate(rate: number): Promise<void>;
  setPitch(pitch: number): Promise<void>;
  setVoice(voice: string): Promise<void>;
  getAllVoices(): Promise<TTSVoice[]>;
  getVoices(lang: string): Promise<TTSVoicesGroup[]>;
  getGranularities(): TTSGranularity[];
  getCapabilities(): TTSCapabilities;
  // Which voice reads `lang` can decide a capability: called before an utterance
  // or a download is made of text in it.
  settleCapabilities?(lang: string): Promise<void>;
  // A paragraph's marks as the engine requests them, when not one by one.
  joinMarks?(marks: TTSMark[]): Promise<TTSMark[]>;
  // Ordered sentences of a section (timeline enumeration), consumed by
  // clients with a persistent cache to drive section-pack compaction.
  registerSectionManifest?(section: number, marks: SectionMark[]): void | Promise<void>;
  // Cached per-ordinal audio durations (seconds) for a section under the
  // current voice or one of `roleVoices`; empty when the client has no
  // persistent cache.
  getSectionDurations?(section: number, roleVoices: string[]): Promise<Map<number, number>>;
  getVoiceId(): string;
  getSpeakingLang(): string;
  // Inter-paragraph pause (wall-clock seconds at the current rate) for the
  // active voice, when the engine overrides the controller's default.
  getParagraphGapSec?(): number;
  // Playback position within the currently audible sentence, in trimmed media
  // seconds at rate 1.0, clamped to [0, sentenceDuration]. Only meaningful
  // when capabilities.mediaClock is true; the section timeline treats absence
  // as sentence-granularity positions.
  getChunkPosition?(markName?: string): number | null;
  // Milliseconds for which the speakers still play the last utterance after its
  // 'end', which comes early so that the next one starts on time.
  getUnheardMs?(): number;
  // How far through the chunk now sounding, 0..1. Reported as a single value
  // rather than position/duration so it cannot skew between two calls, and so a
  // playback rate change cannot be applied to one but not the other.
  getChunkProgress?(): number | null;
  // On automatic continuation, locate the text that a native recording has
  // already advanced to while the reader was stalled. Does not move the audio.
  getPlaybackCatchUp?(ssml: string, signal: AbortSignal): Promise<Range | 'past-section' | null>;
  // Move within the currently audible chunk while keeping its play/pause state.
  // Continuous recordings use this so chapter-scale clips do not snap back to
  // their start when the scrubber moves inside them.
  seekToChunkPosition?(seconds: number): Promise<boolean>;
  // Start the next recording chunk at an offset within its audio, including
  // a seek into another clip or an estimated page position in an audiobook.
  setNextChunkPosition?(seconds: number): void;
}
