// The user's own speech services (OpenAI, Kokoro-FastAPI, SiliconFlow,
// LocalAI, Xiaomi MiMo, Fish Audio, ElevenLabs, ...) as one SpeechProvider.
// OpenAI-compatible services use POST {baseUrl}/audio/speech; Xiaomi MiMo uses
// chat completions, and Fish Audio and ElevenLabs their own timestamped
// routes, with their key, straight from the device. Every configured service
// lives behind this one provider; a voice id is `<service id>:<voice>`, so a
// request routes to the service the picked voice belongs to. Only Fish and
// ElevenLabs return word timings; the others highlight sentences.

import type { TTSWordBoundary } from '@/libs/edgeTTS';
import { getAIFetch } from '@/services/ai/utils/httpFetch';
import type { CustomTTSService } from '@/types/customTTS';
import { withCustomHeaders } from '@/utils/customHeaders';
import { withExtraBody } from '@/utils/extraBody';
import { normalizeParagraphPauseMs } from '../gap';
import { mp3Sound } from '../mp3';
import { joinTexts, splitSpeech } from '../passages';
import { MULTILINGUAL_LANG, type TTSVoice, type TTSVoicesGroup } from '../types';
import {
  type SpeechProvider,
  SpeechSynthesisFatalError,
  SpeechSynthesisPermanentError,
  type SpeechSynthesisRequest,
  type SpeechSynthesisResult,
} from './types';

export const CUSTOM_TTS_PROVIDER_ID = 'custom-tts';

export const OPENAI_TTS_VOICES = [
  'alloy',
  'ash',
  'ballad',
  'coral',
  'echo',
  'fable',
  'nova',
  'onyx',
  'sage',
  'shimmer',
  'verse',
];

// How long a service gets to list its voices before the standard names stand in.
const VOICE_LIST_TIMEOUT_MS = 5000;

// Xiaomi MiMo has no /audio/voices endpoint; its preset voices are fixed.
// https://github.com/XiaomiMiMo/MiMo-Skills/tree/main/skills/mimo-v2-5-tts
const MIMO_VOICES: ListedVoice[] = [
  ...['冰糖', '茉莉', '苏打', '白桦'].map((name) => ({ name, lang: 'zh-CN' })),
  ...['Mia', 'Chloe', 'Milo', 'Dean'].map((name) => ({ name, lang: 'en-US' })),
];

// MiMo serves speech only from chat completions, so any service on its host
// (whatever the model) uses them; a proxy elsewhere keeps the OpenAI route.
export const isMiMoService = (service: Pick<CustomTTSService, 'baseUrl'>): boolean => {
  try {
    return /(^|\.)xiaomimimo\.com$/.test(new URL(service.baseUrl).hostname);
  } catch {
    return false;
  }
};

// Fish Audio's own voices, offered when none are typed: its OpenAI route
// refuses OpenAI's names, and it has no /audio/voices. Its models speak any
// language in any voice.
const FISH_VOICES: ListedVoice[] = [
  { name: '933563129e564b19a115bedd57b7406a', label: 'Sarah' },
  { name: 'bf322df2096a46f18c579d0baa36f41d', label: 'Adrian' },
  { name: '536d3a5e000945adb7038665781a4aca', label: 'Ethan' },
  { name: 'b347db033a6549378b48d00acb0d06cd', label: 'Selene' },
].map((voice) => ({ ...voice, lang: MULTILINGUAL_LANG }));

// Fish's OpenAI route returns audio only; its own route also times each word,
// so any service on its host uses that one.
export const isFishService = (service: Pick<CustomTTSService, 'baseUrl'>): boolean => {
  try {
    return /(^|\.)fish\.audio$/.test(new URL(service.baseUrl).hostname);
  } catch {
    return false;
  }
};

// ElevenLabs has no OpenAI route; its own one times every character, so any
// service on its host (or a regional one) uses that.
export const isElevenLabsService = (service: Pick<CustomTTSService, 'baseUrl'>): boolean => {
  try {
    return /(^|\.)elevenlabs\.io$/.test(new URL(service.baseUrl).hostname);
  } catch {
    return false;
  }
};

// Statuses that no later request can get past (bad key, wrong URL or model).
const FATAL_STATUSES = new Set([401, 403, 404]);
// Statuses worth retrying; any other 4xx is about this sentence.
const TRANSIENT_STATUSES = new Set([408, 409, 425, 429]);

export const customVoiceId = (serviceId: string, voice: string) => `${serviceId}:${voice}`;

// A base URL pasted with the endpoint on it (`…/v1/audio/speech`) works too.
const endpoint = (service: CustomTTSService, path: string) =>
  `${service.baseUrl.replace(/(\/audio\/(speech|voices))?\/*$/, '')}${path}`;

// MiMo's, Fish's and ElevenLabs' endpoints are known, so the path typed into
// their base URL is ignored. ElevenLabs names the voice in the path.
export const speechEndpoint = (service: CustomTTSService, voice = '{voice_id}') => {
  if (isMiMoService(service)) return new URL('/v1/chat/completions', service.baseUrl).href;
  if (isFishService(service)) return new URL('/v1/tts/stream/with-timestamp', service.baseUrl).href;
  if (isElevenLabsService(service)) {
    return `${new URL(service.baseUrl).origin}/v1/text-to-speech/${voice}/with-timestamps`;
  }
  return endpoint(service, '/audio/speech');
};

const voicesEndpoint = (service: CustomTTSService) =>
  isElevenLabsService(service)
    ? `${new URL(service.baseUrl).origin}/v1/voices`
    : endpoint(service, '/audio/voices');

// ElevenLabs refuses its key as a bearer token.
const authHeaders = (service: CustomTTSService): Record<string, string> =>
  !service.apiKey
    ? {}
    : isElevenLabsService(service)
      ? { 'xi-api-key': service.apiKey }
      : { Authorization: `Bearer ${service.apiKey}` };

interface ListedVoice {
  /** The voice sent to the service. */
  name: string;
  lang?: string;
  /** What the picker shows, when the service names the voice apart from its id. */
  label?: string;
  gender?: TTSVoice['gender'];
}

// Kokoro names a voice by language and gender (`zf_xiaobei`: Mandarin, female).
const KOKORO_LANGS: Record<string, string> = {
  a: 'en-US',
  b: 'en-GB',
  e: 'es-ES',
  f: 'fr-FR',
  h: 'hi-IN',
  i: 'it-IT',
  j: 'ja-JP',
  p: 'pt-BR',
  z: 'zh-CN',
};

const parseGender = (value: unknown): TTSVoice['gender'] => {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().toLowerCase();
  return normalized === 'female' || normalized === 'male' ? normalized : undefined;
};

// A voice's gender: the one the service states, else the one a Kokoro name
// carries, else unknown.
const voiceGender = ({ name, gender }: ListedVoice): TTSVoice['gender'] => {
  if (gender) return gender;
  const letter = name.match(/^[a-z]([fm])_/)?.[1];
  return letter ? (letter === 'f' ? 'female' : 'male') : undefined;
};

// A voice's language: the one the service states, else the one a Kokoro name
// carries, else any (OpenAI's voices speak every language).
const voiceLang = ({ name, lang }: ListedVoice): string =>
  lang ?? (/^[a-z][fm]_/.test(name) ? KOKORO_LANGS[name[0]!] : undefined) ?? MULTILINGUAL_LANG;

// `{ voices: [...] }` of names (Kokoro-FastAPI) or of `{ id, name, lang, gender }`
// objects (`language` also read; ElevenLabs' id is `voice_id` and its gender is
// under `labels.gender`). An object's id is spoken with, its name shown.
const parseVoiceList = (body: unknown): ListedVoice[] => {
  const list = (body as { voices?: unknown } | null)?.voices;
  if (!Array.isArray(list)) return [];
  return list.flatMap((item: unknown) => {
    if (typeof item === 'string') return [{ name: item }];
    const { id, voice_id, name, lang, language, gender, labels } = (item ?? {}) as Record<
      string,
      unknown
    >;
    const voice = [id, voice_id, name].find((v): v is string => typeof v === 'string');
    if (!voice) return [];
    const stated = typeof lang === 'string' ? lang : typeof language === 'string' ? language : '';
    const label = typeof name === 'string' && name.trim() ? name.trim() : undefined;
    const statedGender =
      parseGender(gender) ?? parseGender((labels as { gender?: unknown } | null)?.gender);
    return [
      {
        name: voice,
        ...(stated && { lang: stated }),
        ...(label && { label }),
        ...(statedGender && { gender: statedGender }),
      },
    ];
  });
};

const STANDARD_VOICES: ListedVoice[] = OPENAI_TTS_VOICES.map((name) => ({ name }));

// ElevenLabs knows none of OpenAI's names, so these stand in when its list
// can't be read (a key without access to voices, offline). They replace the
// premade Sarah, George, Alice and Brian, which expire on December 31, 2026,
// and need a paid plan.
const ELEVENLABS_VOICES: ListedVoice[] = [
  { name: 'OZ0L6eISlOejga3XjDFt', label: 'Talia - Warm Soft Guide' },
  { name: '6WwXjDDEMyNmFG95zycZ', label: 'Eldrin - Crisp British Baritone' },
  { name: 'BFd5oBc2DDna33pSi4Gf', label: 'Alicia - Polished Global Anchor' },
  { name: '8dEUmyPMdDdK91vboYih', label: 'Sawyer - Midnight Storyteller' },
];

// The premade voices this list offered before, each with ElevenLabs' own
// replacement. Used only when the old voice is no longer offered.
const ELEVENLABS_REPLACEMENTS: Record<string, string> = {
  EXAVITQu4vr4xnSDxMaL: 'OZ0L6eISlOejga3XjDFt',
  JBFqnCBsd6RMkjVDRZzb: '6WwXjDDEMyNmFG95zycZ',
  Xb7hH8MSUJpSbSDYk0k2: 'BFd5oBc2DDna33pSi4Gf',
  nPczCjzI2devNBz1zQrb: '8dEUmyPMdDdK91vboYih',
};

const standardVoices = (service: CustomTTSService) =>
  isElevenLabsService(service) ? ELEVENLABS_VOICES : STANDARD_VOICES;

// GET {baseUrl}/audio/voices. OpenAI itself has no such endpoint, so a service
// without one (404, 405) or that answers without a list gets its standard
// voices. Null when the request failed (timed out, unreachable, busy, rate
// limited, not JSON): the list is unknown.
const requestVoiceList = async (service: CustomTTSService): Promise<ListedVoice[] | null> => {
  // A timer rather than AbortSignal.timeout: tauriFetch rejects unhandled when
  // a finished request is aborted.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), VOICE_LIST_TIMEOUT_MS);
  try {
    const res = await getAIFetch()(voicesEndpoint(service), {
      headers: withCustomHeaders(authHeaders(service), service.customHeaders),
      signal: controller.signal,
    });
    if (!res.ok) return res.status === 404 || res.status === 405 ? standardVoices(service) : null;
    const voices = parseVoiceList(await res.json());
    return voices.length ? voices : standardVoices(service);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
};

// The list each service last gave on this device, so a failed request still
// offers that service's own voices, the reader's choice among them, rather
// than OpenAI's (#7974).
const SAVED_VOICES_KEY = 'readest-custom-tts-voices';
type SavedVoices = Record<string, { baseUrl: string; voices: ListedVoice[] }>;

const readSavedVoices = (): SavedVoices => {
  try {
    return JSON.parse(localStorage.getItem(SAVED_VOICES_KEY) ?? '{}') as SavedVoices;
  } catch {
    return {};
  }
};

const savedVoices = (service: CustomTTSService): ListedVoice[] | null => {
  const saved = readSavedVoices()[service.id];
  return saved?.baseUrl === service.baseUrl ? saved.voices : null;
};

const saveVoices = (service: CustomTTSService, voices: ListedVoice[]) => {
  try {
    const saved = readSavedVoices();
    saved[service.id] = { baseUrl: service.baseUrl, voices };
    localStorage.setItem(SAVED_VOICES_KEY, JSON.stringify(saved));
  } catch {
    // No storage here: the list just isn't remembered.
  }
};

// MiMo chat completions wraps the generated MP3 in a Base64 audio.data field.
const decodeMiMoAudio = async (res: Response): Promise<ArrayBuffer> => {
  const body = (await res.json()) as {
    choices?: { message?: { audio?: { data?: unknown } } }[];
  };
  const data = body.choices?.[0]?.message?.audio?.data;
  const binary = atob(typeof data === 'string' ? data : '');
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  if (!bytes.length) throw new Error('MiMo returned no audio data');
  return bytes.buffer;
};

const TICKS_PER_SECOND = 10_000_000;

interface FishEvent {
  audio_base64?: string;
  chunk_seq?: number;
  chunk_audio_offset_sec?: number;
  alignment?: { segments?: { text: string; start: number; end: number }[] } | null;
}

const straightApostrophes = (text: string) => text.replace(/[‘’ʼ]/g, "'");

// Fish streams Server-Sent Events, each with a Base64 piece of the MP3 and,
// for the text chunk it belongs to (`chunk_seq`), every word timed so far, in
// seconds from that chunk's start (`chunk_audio_offset_sec`).
const decodeFishStream = async (res: Response, text: string): Promise<SpeechSynthesisResult> => {
  let binary = '';
  const words = new Map<number, TTSWordBoundary[]>();
  for (const line of (await res.text()).split('\n')) {
    if (!line.startsWith('data:')) continue;
    const event = JSON.parse(line.slice(5)) as FishEvent;
    if (event.audio_base64) binary += atob(event.audio_base64);
    const segments = event.alignment?.segments;
    if (!segments) continue;
    const at = event.chunk_audio_offset_sec ?? 0;
    // A later snapshot of a chunk holds all of its words: it replaces the last.
    words.set(
      event.chunk_seq ?? 0,
      segments.map(({ text, start, end }) => ({
        text,
        offset: Math.round((at + start) * TICKS_PER_SECOND),
        duration: Math.round((end - start) * TICKS_PER_SECOND),
      })),
    );
  }
  if (!binary) throw new Error('Fish Audio returned no audio');
  const audio = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  // Fish writes a curly apostrophe straight (`can’t` as `can't`), so each word
  // is found in the text sent and spelled as there, to match the book.
  const sent = straightApostrophes(text);
  let cursor = 0;
  const boundaries = [...words.values()].flat().map((word) => {
    const at = sent.indexOf(straightApostrophes(word.text), cursor);
    if (at < 0) return word;
    cursor = at + word.text.length;
    return { ...word, text: text.slice(at, cursor) };
  });
  return { audio: audio.buffer, boundaries };
};

interface ElevenLabsTimedSpeech {
  audio_base64?: string;
  alignment?: {
    characters: string[];
    character_start_times_seconds: number[];
    character_end_times_seconds: number[];
  } | null;
}

// ElevenLabs answers with the whole MP3 in Base64 and the start and end of
// each character of the text, in seconds. A word runs from its first
// character's start to its last one's end; Intl.Segmenter finds the words,
// also in text written without spaces.
const decodeElevenLabs = async (res: Response, text: string): Promise<SpeechSynthesisResult> => {
  const { audio_base64, alignment } = (await res.json()) as ElevenLabsTimedSpeech;
  const binary = atob(audio_base64 ?? '');
  if (!binary) throw new Error('ElevenLabs returned no audio');
  const audio = Uint8Array.from(binary, (c) => c.charCodeAt(0)).buffer;
  if (!alignment || !('Segmenter' in Intl)) return { audio, boundaries: [] };
  const { characters, character_start_times_seconds: starts } = alignment;
  const ends = alignment.character_end_times_seconds;
  // The character each UTF-16 unit of the text belongs to.
  const owner = characters.flatMap((c, i) => Array<number>(c.length).fill(i));
  // Words are spelled as in the text sent when ElevenLabs' copy lines up with
  // it, in case it writes a curly apostrophe straight, as Fish does.
  const spoken = characters.join('');
  const source = spoken.length === text.length ? text : spoken;
  const words = new Intl.Segmenter(undefined, { granularity: 'word' }).segment(source);
  const boundaries = [...words].flatMap(({ segment, index, isWordLike }) => {
    if (!isWordLike) return [];
    const first = owner[index]!;
    const last = owner[index + segment.length - 1]!;
    return [
      {
        text: segment,
        offset: Math.round(starts[first]! * TICKS_PER_SECOND),
        duration: Math.round((ends[last]! - starts[first]!) * TICKS_PER_SECOND),
      },
    ];
  });
  return { audio, boundaries };
};

// Fish and ElevenLabs take text in square brackets as a direction for the
// voice (`[whispers]`) and a word or two in angle brackets as markup
// (`<break/>`), but in a book it is text to read. Anything else between
// `<` and `>` is read as it is, as in `x<y, then z>w` and `x<y-z>w`.
const plainText = (text: string) =>
  text
    .replace(/[[\]]/g, ' ')
    .replace(
      /<\/?(?!\p{L}[-/][\p{L}\p{N}]>)(\p{L}(?:[\p{L}\p{M}\p{N}_.'’/-]|:(?!\/)|&(?!&))*?[!?]*(?:\s+[\p{L}\p{N}][^\s<>]*?)?)\s*\/?>/gu,
      ' $1 ',
    );

// How many passages are kept. The cache has a sentence once it was asked for.
const MAX_PASSAGES = 8;
// After as many passages in a row that couldn't be cut into sentences (their
// words came without times, say), sentences are requested by themselves: each
// of those was paid for twice.
const MAX_UNCUT = 2;
// By voice and scope, how many in a row couldn't be. Kept while the app runs:
// each book that is opened has a provider of its own.
const uncut = new Map<string, number>();
// Services without word times that refused a paragraph and answer in a format
// that can't be joined: they are sent sentences, also while the app runs. An
// edited service is tried again.
const unjoined = new Set<string>();
const unjoinedKey = ({ id, updatedAt }: CustomTTSService) => `${id}:${updatedAt}`;

const abortError = () => new DOMException('Aborted', 'AbortError');

const fourCC = (bytes: Uint8Array, at: number) =>
  String.fromCharCode(...bytes.subarray(at, at + 4));

const isWav = (bytes: Uint8Array) =>
  bytes.length >= 12 && fourCC(bytes, 0) === 'RIFF' && fourCC(bytes, 8) === 'WAVE';

const wavSamples = (audio: ArrayBuffer): Uint8Array<ArrayBuffer> | null => {
  const bytes = new Uint8Array(audio);
  if (!isWav(bytes)) return null;
  const view = new DataView(audio);
  for (let at = 12; at + 8 <= bytes.length; ) {
    const size = view.getUint32(at + 4, true);
    const start = at + 8;
    if (fourCC(bytes, at) === 'data') return bytes.subarray(start, start + size);
    at = start + size + (size & 1);
  }
  return null;
};

// Some proxies (LiteLLM with Gemini TTS) take a service's whole WAV file for
// raw PCM and wrap it in a WAV of their own. Players then read the inner
// header and whatever follows its audio (Gemini's C2PA provenance manifest)
// as samples: a click before every sentence and static after it. The inner
// file is the service's own and intact, so it is the one to play.
const unwrapNestedWav = (audio: ArrayBuffer): ArrayBuffer => {
  const inner = wavSamples(audio);
  if (!inner || !isWav(inner)) return audio;
  const innerLength = 8 + new DataView(inner.buffer, inner.byteOffset).getUint32(4, true);
  return inner.slice(0, innerLength).buffer;
};

const canJoin = (audio: ArrayBuffer) => !!(wavSamples(audio) ?? mp3Sound(audio));

// Recordings that can be joined, all WAV or all MP3, one after another as one.
const joinRecordings = (recordings: ArrayBuffer[]): Promise<ArrayBuffer> => {
  const samples = recordings.map(wavSamples);
  if (samples.every((each) => each !== null)) {
    const length = samples.reduce((sum, each) => sum + each.length, 0);
    const header = recordings[0]!.slice(0, samples[0]!.byteOffset);
    const view = new DataView(header);
    view.setUint32(4, header.byteLength - 8 + length, true);
    view.setUint32(header.byteLength - 4, length, true);
    return new Blob([header, ...samples]).arrayBuffer();
  }
  return new Blob(recordings.map((audio) => mp3Sound(audio)!)).arrayBuffer();
};

export class OpenAICompatibleSpeechProvider implements SpeechProvider {
  readonly id = CUSTOM_TTS_PROVIDER_ID;
  readonly label = 'Custom TTS';
  readonly cacheable = true;

  // `getServices`: the enabled services, read on every call so edits apply
  // without restarting Read Aloud. `isAllowed`: the premium gate.
  constructor(
    readonly getServices: () => CustomTTSService[],
    private readonly isAllowed: () => Promise<boolean>,
  ) {}

  async init(): Promise<boolean> {
    return this.getServices().length > 0 && (await this.isAllowed());
  }

  // Each service's list once known in this session. A service whose request
  // failed with no list saved is asked again on the next call (the voice list
  // opening), so a timeout as Read Aloud starts doesn't leave OpenAI's voices
  // standing in for the whole session.
  #lists = new Map<string, ListedVoice[]>();

  // The voices a service offers: the names typed for it, else the list it gives.
  async #serviceVoices(service: CustomTTSService): Promise<ListedVoice[]> {
    const typed = service.voices?.split(',').flatMap((name) => name.trim() || []);
    if (typed?.length) return typed.map((name) => ({ name }));
    if (isMiMoService(service)) return MIMO_VOICES;
    if (isFishService(service)) return FISH_VOICES;
    const key = JSON.stringify([service.id, service.baseUrl, service.customHeaders]);
    const known = this.#lists.get(key);
    if (known) return known;
    const listed = await requestVoiceList(service);
    if (listed) saveVoices(service, listed);
    const voices = listed ?? savedVoices(service);
    if (!voices) return standardVoices(service);
    this.#lists.set(key, voices);
    return voices;
  }

  async getAllVoices(): Promise<TTSVoice[]> {
    if (!(await this.init())) return [];
    const services = this.getServices();
    const lists = await Promise.all(services.map((service) => this.#serviceVoices(service)));
    return services.flatMap((service, i) =>
      lists[i]!.map((voice) => {
        const gender = voiceGender(voice);
        return {
          id: customVoiceId(service.id, voice.name),
          name: voice.label ?? voice.name,
          literalName: true,
          lang: voiceLang(voice),
          ...(gender && { gender }),
        };
      }),
    );
  }

  groupVoices(voices: TTSVoice[]): Omit<TTSVoicesGroup, 'disabled'>[] {
    return this.getServices().map((service) => ({
      id: `${this.id}:${service.id}`,
      name: service.name,
      literalName: true,
      voices: voices.filter((voice) => voice.id.startsWith(`${service.id}:`)),
    }));
  }

  replacementVoiceId(voiceId: string): string | undefined {
    const resolved = this.#resolve(voiceId);
    if (!resolved || !isElevenLabsService(resolved.service)) return undefined;
    const replacement = ELEVENLABS_REPLACEMENTS[resolved.voice];
    return replacement && customVoiceId(resolved.service.id, replacement);
  }

  cacheScope(req: SpeechSynthesisRequest): string {
    const service = this.#resolve(req.voice)?.service;
    // Only a non-MP3 format and extra fields join the key, so existing MP3
    // caches stay valid.
    const format = service?.responseFormat;
    return JSON.stringify([
      service?.baseUrl,
      service?.model,
      service?.instructions,
      ...(format && format !== 'mp3' ? [format] : []),
      ...(service?.extraBody ? [service.extraBody] : []),
      // A sentence read as part of its paragraph is not the one read alone. The
      // request says which it is: the setting can have changed since it was made.
      ...(req.passage || this.paragraphRequests(req.voice) === 'whole' ? ['paragraph'] : []),
    ]);
  }

  paragraphRequests(voiceId: string): 'timed' | 'whole' | undefined {
    const service = this.#resolve(voiceId)?.service;
    if (service?.requestText !== 'paragraph') return undefined;
    if (isFishService(service) || isElevenLabsService(service)) return 'timed';
    return unjoined.has(unjoinedKey(service)) ? undefined : 'whole';
  }

  paragraphPauseMs(voiceId: string): number | undefined {
    const service = this.#resolve(voiceId)?.service;
    return normalizeParagraphPauseMs(service?.paragraphPauseMs);
  }

  // The last passages requested, each with the audio of its sentences, or null
  // when they have to be requested one by one.
  #passages: {
    scope: string;
    texts: string[];
    speech: Promise<SpeechSynthesisResult[] | null>;
  }[] = [];

  async synthesize(
    req: SpeechSynthesisRequest,
    signal: AbortSignal,
  ): Promise<SpeechSynthesisResult> {
    const own = await this.#fromPassage(req, signal);
    if (own) return { ...own, audio: own.audio.slice(0) };
    try {
      return await this.#request(req, signal);
    } catch (err) {
      const isRefused = err instanceof SpeechSynthesisPermanentError;
      const audio = isRefused && (await this.#requestSentences(req, signal));
      if (!audio) throw err;
      return { audio, boundaries: [] };
    }
  }

  // A paragraph that was refused, as one longer than the service takes is, in
  // one recording of its sentences: those that aren't refused as well. Null
  // when it has to be read by sentence.
  async #requestSentences(
    req: SpeechSynthesisRequest,
    signal: AbortSignal,
  ): Promise<ArrayBuffer | null> {
    if (this.paragraphRequests(req.voice) !== 'whole') return null;
    const segmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' });
    const sentences = [...segmenter.segment(req.text)];
    if (sentences.length < 2) return null;
    const recordings: ArrayBuffer[] = [];
    for (const { segment: text } of sentences) {
      try {
        const { audio } = await this.#request({ ...req, text }, signal);
        if (!canJoin(audio)) {
          unjoined.add(unjoinedKey(this.#resolve(req.voice)!.service));
          return null;
        }
        recordings.push(audio);
      } catch (err) {
        if (!(err instanceof SpeechSynthesisPermanentError)) throw err;
      }
    }
    return recordings.length > 0 ? joinRecordings(recordings) : null;
  }

  // The sentence as read in its passage, which the first of its sentences asked
  // for requests. Undefined when it has to be requested by itself.
  async #fromPassage(
    req: SpeechSynthesisRequest,
    signal: AbortSignal,
  ): Promise<SpeechSynthesisResult | undefined> {
    if (!req.passage || req.passage.length < 2) return undefined;
    if (signal.aborted) throw abortError();
    const scope = JSON.stringify([req.voice, this.cacheScope(req)]);
    let passage = this.#passages.find((p) => p.scope === scope && p.texts.includes(req.text));
    if (!passage) {
      if ((uncut.get(scope) ?? 0) >= MAX_UNCUT) return undefined;
      const texts = req.passage;
      const speech = this.#requestPassage(req, texts.map(plainText), scope);
      const requested = { scope, texts, speech };
      speech.catch(() => {
        this.#passages = this.#passages.filter((p) => p !== requested);
      });
      this.#passages = [...this.#passages, requested].slice(-MAX_PASSAGES);
      passage = requested;
    }
    // Stopping, or going on to the next sentence, doesn't cancel the request:
    // the rest of the paragraph is in it.
    let onAbort = () => {};
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(abortError());
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      const speech = await Promise.race([passage.speech, aborted]);
      return speech?.[passage.texts.indexOf(req.text)];
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  async #requestPassage(
    req: SpeechSynthesisRequest,
    sentences: string[],
    scope: string,
  ): Promise<SpeechSynthesisResult[] | null> {
    try {
      const text = joinTexts(sentences);
      const speech = await this.#request({ ...req, text }, new AbortController().signal);
      const cut = splitSpeech(speech, sentences);
      uncut.set(scope, cut ? 0 : (uncut.get(scope) ?? 0) + 1);
      return cut;
    } catch (err) {
      // Refused, as a text longer than the service takes is.
      if (err instanceof SpeechSynthesisPermanentError) return null;
      throw err;
    }
  }

  async #request(req: SpeechSynthesisRequest, signal: AbortSignal): Promise<SpeechSynthesisResult> {
    const resolved = this.#resolve(req.voice);
    if (!resolved) throw new SpeechSynthesisPermanentError(`Unknown voice: ${req.voice}`);
    if (signal.aborted) throw abortError();
    const { service, voice } = resolved;
    const isMiMo = isMiMoService(service);
    const isFish = isFishService(service);
    const isElevenLabs = isElevenLabsService(service);
    // Follow the caller's signal only while the request is in flight: tauriFetch
    // rejects unhandled when a finished request is aborted.
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const body = isMiMo
        ? {
            model: service.model,
            messages: [
              ...(service.instructions ? [{ role: 'user', content: service.instructions }] : []),
              { role: 'assistant', content: req.text },
            ],
            audio: { format: 'mp3', voice },
          }
        : {
            model: service.model,
            input: req.text,
            voice,
            ...(service.responseFormat !== 'none' && {
              response_format: service.responseFormat ?? 'mp3',
            }),
            ...(service.instructions ? { instructions: service.instructions } : {}),
          };
      const text = plainText(req.text);
      const res = await getAIFetch()(speechEndpoint(service, encodeURIComponent(voice)), {
        method: 'POST',
        headers: withCustomHeaders(
          {
            'Content-Type': 'application/json',
            ...authHeaders(service),
            // Fish's own route names its model without the `fish-audio/` prefix.
            ...(isFish && { model: service.model.replace(/^fish-audio\//, '') }),
          },
          service.customHeaders,
        ),
        body: JSON.stringify(
          withExtraBody(
            isFish
              ? { text, reference_id: voice, format: 'mp3' }
              : isElevenLabs
                ? { text, model_id: service.model }
                : body,
            service.extraBody,
            { voice },
          ),
        ),
        signal: controller.signal,
      });
      if (!res.ok) {
        const detail = (await res.text().catch(() => '')).slice(0, 300);
        const message = `${service.name}: HTTP ${res.status}${detail ? ` ${detail}` : ''}`;
        if (FATAL_STATUSES.has(res.status)) throw new SpeechSynthesisFatalError(message);
        if (res.status < 500 && !TRANSIENT_STATUSES.has(res.status)) {
          throw new SpeechSynthesisPermanentError(message);
        }
        throw new Error(message);
      }
      if (isFish) return await decodeFishStream(res, text);
      if (isElevenLabs) return await decodeElevenLabs(res, text);
      const audio = isMiMo ? await decodeMiMoAudio(res) : unwrapNestedWav(await res.arrayBuffer());
      return { audio, boundaries: [] };
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  #resolve(voiceId: string): { service: CustomTTSService; voice: string } | null {
    const sep = voiceId.indexOf(':');
    if (sep < 0) return null;
    const service = this.getServices().find((s) => s.id === voiceId.slice(0, sep));
    return service ? { service, voice: voiceId.slice(sep + 1) } : null;
  }
}
