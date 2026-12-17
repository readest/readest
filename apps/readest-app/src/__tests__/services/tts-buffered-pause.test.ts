// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { TTSController } from '@/services/tts/TTSController';
import type { SpeechProvider } from '@/services/tts/providers/types';
import { FakeAudioContext } from './tts-fake-audio';

vi.mock('@/utils/ssml', () => ({
  parseSSMLMarks: vi.fn(() => ({ marks: [{ name: '0', text: 'One.', language: 'en' }] })),
}));
vi.mock('@/utils/misc', () => ({
  getUserLocale: vi.fn((lang: string) => (lang === 'en' ? 'en-US' : lang)),
  getOSPlatform: vi.fn(() => 'android'),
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
vi.spyOn(console, 'log').mockImplementation(() => {});

const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  FakeAudioContext.instances = [];
  vi.stubGlobal('AudioContext', FakeAudioContext);
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => {});
});

afterEach(() => vi.unstubAllGlobals());

test('a pause while the audio resumes for a new paragraph keeps it paused', async () => {
  await import('@/services/tts/EdgeTTSClient');
  const { BufferedTTSClient } = await import('@/services/tts/BufferedTTSClient');
  const provider: SpeechProvider = {
    id: 'mem',
    label: 'Mem',
    init: async () => true,
    getAllVoices: async () => [{ id: 'v1', name: 'Voice 1', lang: 'en-US' }],
    synthesize: async () => ({
      audio: new ArrayBuffer(48000),
      boundaries: [{ offset: 0, duration: 1e7, text: 'One.' }],
    }),
  };
  const controller = {
    dispatchSpeakMark: vi.fn(),
    prepareSpeakWords: vi.fn(),
    dispatchSpeakWord: vi.fn(),
  } as unknown as TTSController;
  const client = new BufferedTTSClient(provider, controller);
  await client.init();
  const speak = async () => {
    for await (const _ of await client.speak('<ssml/>', new AbortController().signal));
  };

  void speak();
  await flush();
  const ctx = FakeAudioContext.instances.at(-1)!;
  await client.pause();
  // A line picked while paused: its paragraph wakes the audio, and Pause lands
  // before the audio is running.
  let resumed!: () => void;
  ctx.resumeGate = new Promise<void>((resolve) => {
    resumed = resolve;
  });
  void speak();
  await flush();
  await client.pause();
  resumed();
  await flush();
  expect(ctx.state).toBe('suspended');
});
