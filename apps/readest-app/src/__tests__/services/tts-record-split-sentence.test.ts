// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { TTSController } from '@/services/tts/TTSController';
import type { TTSCacheStore } from '@/services/tts/providers/cache';
import type { SpeechProvider, SpeechSynthesisRequest } from '@/services/tts/providers/types';
import { FakeAudioContext } from './tts-fake-audio';

// "*Yes*, she said. Go on." The first sentence starts in italics, so it is
// spoken in two parts under one mark.
vi.mock('@/utils/ssml', () => ({
  parseSSMLMarks: vi.fn(() => ({
    marks: [
      { name: '0', text: 'Yes', language: 'en' },
      { name: '0', text: ', she said.', language: 'en' },
      { name: '1', text: 'Go on.', language: 'en' },
    ],
  })),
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

test('a sentence a tag splits is recorded once its last part plays, with every part', async () => {
  await import('@/services/tts/EdgeTTSClient');
  const { BufferedTTSClient } = await import('@/services/tts/BufferedTTSClient');
  const { CachingProvider, computeTTSCacheKey } = await import('@/services/tts/providers/cache');
  const requests = new Map<string, SpeechSynthesisRequest>();
  const provider: SpeechProvider = {
    id: 'mem',
    label: 'Mem',
    init: async () => true,
    getAllVoices: async () => [{ id: 'v1', name: 'Voice 1', lang: 'en-US' }],
    synthesize: async (req) => {
      requests.set(req.text, req);
      return { audio: new ArrayBuffer(24000), boundaries: [] };
    },
  };
  const recorded: unknown[][] = [];
  const store: TTSCacheStore = {
    get: async () => null,
    put: async () => {},
    recordMarkKey: async (...args) => {
      recorded.push(args);
    },
  };
  // Mark '0' is the section's sentence 2, mark '1' its sentence 3.
  const controller = {
    dispatchSpeakMark: vi.fn((mark: { name: string }) => ({
      sectionIndex: 4,
      ordinal: Number(mark.name) + 2,
    })),
    prepareSpeakWords: vi.fn(),
    dispatchSpeakWord: vi.fn(),
  } as unknown as TTSController;
  const client = new BufferedTTSClient(new CachingProvider(provider, store), controller);
  await client.init();

  const done = (async () => {
    for await (const _ of await client.speak('<ssml/>', new AbortController().signal));
  })();
  await flush();
  await FakeAudioContext.instances.at(-1)!.advanceTo(10);
  await done;
  await flush();

  const key = (text: string) => computeTTSCacheKey('mem', requests.get(text)!);
  expect(recorded).toEqual([
    [4, 2, key(', she said.'), [key('Yes')]],
    [4, 3, key('Go on.'), []],
  ]);
});
