import { Channel, invoke } from '@tauri-apps/api/core';
import type { AppService } from '@/types/system';
import { alignSpokenWords, type SpokenWord } from '../spokenWords';
import type { TTSVoice } from '../types';
import { CachingProvider } from './cache';
import {
  type PrefetchOptions,
  type SpeechProvider,
  SpeechSynthesisPermanentError,
  type SpeechSynthesisRequest,
  type SpeechSynthesisResult,
} from './types';

// NeuTTS Mini 1 by Neuphonic: voices that run on this device, in the desktop and
// phone apps. src-tauri/src/neutts.rs downloads the model and runs it.

export const NEUTTS_PROVIDER_ID = 'neutts';

export interface NeuTTSStatus {
  // Whether there is an engine for this device.
  supported: boolean;
  installed: boolean;
  // Bytes to download.
  size: number;
}

export const canHaveNeuTTS = (appService: AppService | null) =>
  !!(appService?.isDesktopApp || appService?.isMobileApp);

export const getNeuTTSStatus = () => invoke<NeuTTSStatus>('neutts_status');

export const installNeuTTS = async (onProgress: (percent: number) => void, signal: AbortSignal) => {
  const id = crypto.getRandomValues(new Uint32Array(1))[0];
  const channel = new Channel<number>();
  channel.onmessage = onProgress;
  const cancel = () => void invoke('cancel_download', { id }).catch(() => {});
  signal.addEventListener('abort', cancel);
  try {
    await invoke('neutts_install', { id, onProgress: channel });
  } finally {
    signal.removeEventListener('abort', cancel);
  }
};

export const uninstallNeuTTS = () => invoke<void>('neutts_uninstall');

const VOICE_ID_PREFIX = `${NEUTTS_PROVIDER_ID}:`;

const voice = (name: string, lang: string, gender: TTSVoice['gender']): TTSVoice => ({
  id: VOICE_ID_PREFIX + name.toLowerCase(),
  name,
  lang,
  gender,
  literalName: true,
});

// Every voice in the download, but for Japanese: it needs a dictionary of
// 107 MB more. Feng is in the app (src-tauri/src/neutts.rs).
const VOICES = [
  voice('Amelia', 'en', 'female'),
  voice('Oscar', 'en', 'male'),
  voice('Lena', 'de-DE', 'female'),
  voice('Felix', 'de-DE', 'male'),
  voice('Jonas', 'de-DE', 'male'),
  voice('Carmen', 'es-419', 'female'),
  voice('Lucia', 'es-419', 'female'),
  voice('Diego', 'es-419', 'male'),
  voice('Camille', 'fr-FR', 'female'),
  voice('Chloe', 'fr-FR', 'female'),
  voice('Louis', 'fr-FR', 'male'),
  voice('Giulia', 'it-IT', 'female'),
  voice('Marco', 'it-IT', 'male'),
  voice('Minji', 'ko-KR', 'female'),
  voice('Junho', 'ko-KR', 'male'),
  voice('Beatriz', 'pt-BR', 'female'),
  voice('Rafael', 'pt-BR', 'male'),
  voice('Mei', 'zh-CN', 'female'),
  voice('Hao', 'zh-CN', 'male'),
  voice('Wei', 'zh-CN', 'male'),
  voice('Feng', 'zh-CN', 'male'),
];

// The engine reads one sentence at a time. What is listened to goes before
// what is fetched ahead.
const waiting: { req: SpeechSynthesisRequest; background: boolean; start: () => void }[] = [];
let reading = false;

const takeTurn = async (req: SpeechSynthesisRequest, background: boolean) => {
  if (reading) await new Promise<void>((start) => waiting.push({ req, background, start }));
  reading = true;
};

const endTurn = () => {
  const due = waiting.findIndex((job) => !job.background);
  const [job] = waiting.splice(Math.max(due, 0), 1);
  if (job) job.start();
  else reading = false;
};

export class NeuTTSProvider implements SpeechProvider {
  readonly id = NEUTTS_PROVIDER_ID;
  readonly label = 'NeuTTS';
  readonly sameLanguageVoicesOnly = true;

  async init(): Promise<boolean> {
    return (await getNeuTTSStatus()).supported;
  }

  async getAllVoices(): Promise<TTSVoice[]> {
    return (await getNeuTTSStatus()).installed ? VOICES : [];
  }

  async synthesize(
    req: SpeechSynthesisRequest,
    signal: AbortSignal,
    options?: PrefetchOptions,
  ): Promise<SpeechSynthesisResult> {
    const { text, lang, voice: voiceId } = req;
    if (!voiceId) throw new SpeechSynthesisPermanentError('no NeuTTS voice for this language');
    await takeTurn(req, !!options?.background);
    let response: ArrayBuffer;
    try {
      signal.throwIfAborted();
      response = await invoke<ArrayBuffer>('neutts_synthesize', {
        voice: voiceId.slice(VOICE_ID_PREFIX.length),
        text,
      });
    } finally {
      endTurn();
    }
    if (!response.byteLength) throw new SpeechSynthesisPermanentError('nothing to read');
    // The words as JSON after its length, then a WAV file.
    const audioStart = 4 + new DataView(response).getUint32(0, true);
    const json = new TextDecoder().decode(new Uint8Array(response, 4, audioStart - 4));
    return {
      audio: response.slice(audioStart),
      boundaries: alignSpokenWords(text, lang, JSON.parse(json) as SpokenWord[]),
    };
  }

  expedite(req: SpeechSynthesisRequest) {
    const job = waiting.find((job) => job.req === req);
    if (job) job.background = false;
  }

  async shutdown(): Promise<void> {
    await invoke('neutts_unload');
  }
}

// Its audio is uncompressed, some 170 MB an hour, and quick to make again: it
// is kept in memory only.
export const createNeuTTSReadingProvider = () =>
  new CachingProvider(new NeuTTSProvider(), { get: async () => null, put: async () => {} });
