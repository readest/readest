// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import type { TTSController } from '@/services/tts/TTSController';
import type { SpeechProvider } from '@/services/tts/providers/types';
import { FakeAudioBuffer, FakeAudioContext } from './tts-fake-audio';

vi.mock('@/utils/ssml', () => ({
  parseSSMLMarks: vi.fn(() => ({ marks: [{ name: 'm0', text: 'One.', language: 'en' }] })),
}));
vi.mock('@/utils/misc', () => ({
  getUserLocale: vi.fn((lang: string) => (lang === 'en' ? 'en-US' : lang)),
  getOSPlatform: vi.fn(() => 'windows'),
  stubTranslation: (key: string) => key,
}));
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  isTauriAppPlatform: () => false,
}));
vi.mock('@/services/tts/TTSUtils', () => ({
  TTSUtils: {
    getPreferredVoice: vi.fn(() => null),
    sortVoicesPreferLocaleFunc: () => () => 0,
  },
}));
// Calls on the page's thread are counted; the fake worker runs the real one.
vi.mock('@/services/tts/timeStretch', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/tts/timeStretch')>();
  return { timeStretch: vi.fn(actual.timeStretch) };
});
vi.spyOn(console, 'warn').mockImplementation(() => {});

const { timeStretch: stretch } = await vi.importActual<typeof import('@/services/tts/timeStretch')>(
  '@/services/tts/timeStretch',
);

type StretchMessage = { id: number; samples: Float32Array; sampleRate: number; tempo: number };

class FakeWorker {
  static instances: FakeWorker[] = [];
  static fails = false;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  messages: StretchMessage[] = [];
  replies: Float32Array[] = [];

  constructor() {
    FakeWorker.instances.push(this);
  }

  postMessage(message: StretchMessage) {
    this.messages.push(message);
    setTimeout(() => {
      if (FakeWorker.fails) {
        this.onerror?.(new Event('error'));
        return;
      }
      const samples = stretch(message.samples, message.sampleRate, message.tempo);
      this.replies.push(samples);
      this.onmessage?.(new MessageEvent('message', { data: { id: message.id, samples } }));
    });
  }

  terminate() {}
}

// One second of a tone at the fake context's rate, with nothing to trim.
const SAMPLES = 24000;
class ToneAudioContext extends FakeAudioContext {
  override decodeImpl = async () => {
    const samples = new Float32Array(SAMPLES);
    for (let i = 0; i < samples.length; i++) samples[i] = 0.3 * Math.sin(i / 8);
    return new FakeAudioBuffer(samples, this.sampleRate);
  };
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};

describe('time-stretching a sentence', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    localStorage.clear();
    FakeAudioContext.instances = [];
    FakeWorker.instances = [];
    FakeWorker.fails = false;
    vi.stubGlobal('AudioContext', ToneAudioContext);
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => {});
  });

  afterEach(() => vi.unstubAllGlobals());

  // Speaks one sentence at 1.5× and returns the buffer scheduled for it.
  const speakOneSentence = async () => {
    const { BufferedTTSClient } = await import('@/services/tts/BufferedTTSClient');
    const provider: SpeechProvider = {
      id: 'mem',
      label: 'Mem',
      init: async () => true,
      getAllVoices: async () => [{ id: 'v1', name: 'Voice 1', lang: 'en-US' }],
      synthesize: async (req) => ({
        audio: new TextEncoder().encode(req.text).buffer as ArrayBuffer,
        boundaries: [{ offset: 0, duration: 1e7, text: req.text }],
      }),
    };
    const controller = {
      dispatchSpeakMark: vi.fn(),
      prepareSpeakWords: vi.fn(),
      dispatchSpeakWord: vi.fn(),
    } as unknown as TTSController;
    const client = new BufferedTTSClient(provider, controller);
    await client.init();
    await client.setRate(1.5);
    const events = await client.speak('<ssml/>', new AbortController().signal);
    void (async () => {
      for await (const _ of events);
    })();
    await flush();
    return FakeAudioContext.instances.at(-1)!.sources[0]?.buffer;
  };

  test('runs in a worker, off the page', async () => {
    const buffer = await speakOneSentence();
    const { timeStretch } = await import('@/services/tts/timeStretch');

    expect(FakeWorker.instances).toHaveLength(1);
    expect(FakeWorker.instances[0]!.messages).toHaveLength(1);
    expect(timeStretch).not.toHaveBeenCalled();
    // The worker's output is what plays.
    expect(buffer?.length).toBe(FakeWorker.instances[0]!.replies[0]!.length);
  });

  test('runs on the page when the worker fails', async () => {
    FakeWorker.fails = true;
    const buffer = await speakOneSentence();
    const { timeStretch } = await import('@/services/tts/timeStretch');

    expect(timeStretch).toHaveBeenCalledTimes(1);
    expect(buffer).toBeDefined();
  });
});
