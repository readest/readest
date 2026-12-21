import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import '@/services/environment';
import { openLibraryAudio } from '@/services/tts/libraryAudio';
import { TTSUtils } from '@/services/tts/TTSUtils';
import { BookTTSCacheStore } from '@/services/tts/providers/bookCacheStore';
import { EdgeSpeechProvider } from '@/services/tts/providers/edge';
import { ReadestVoiceProvider } from '@/services/tts/providers/readest';
import type { AppService } from '@/types/system';
import type { Book } from '@/types/book';

const openAlice = async (ttsReadAloudText = 'both') => {
  const app = {
    resolveNativeBookFilePath: async () => undefined,
    loadBookContent: async () => ({
      file: new File(
        [readFileSync(resolve(__dirname, '../fixtures/data/sample-alice.epub'))],
        'alice.epub',
      ),
    }),
    loadBookConfig: async () => ({
      viewSettings: { translationEnabled: true, ttsReadAloudText, translateTargetLang: 'fr' },
    }),
  } as unknown as AppService;
  const audio = await openLibraryAudio(
    app,
    { hash: 'alice', primaryLanguage: 'en' } as Book,
    false,
  );
  onTestFinished(audio.release);
  return audio;
};

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(BookTTSCacheStore.prototype, 'canStoreDownloads').mockResolvedValue(true);
  vi.spyOn(BookTTSCacheStore.prototype, 'open').mockResolvedValue();
  vi.spyOn(EdgeSpeechProvider.prototype, 'init').mockResolvedValue(true);
  vi.spyOn(ReadestVoiceProvider.prototype, 'getAllVoices').mockResolvedValue([]);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

test.each([
  ['source', 'en'],
  ['translated', 'fr'],
  ['both', ''],
])('uses the Read Aloud language filter for %s', async (mode, lang) => {
  const { controller } = await openAlice(mode);
  expect(controller.ttsTargetLang).toBe(lang);
});

test.each([
  'custom-tts',
  'readest-tts',
])('falls back without replacing the unavailable %s preference', async (engine) => {
  TTSUtils.setPreferredClient(engine, 'en');
  const { speaker } = await openAlice();
  expect(speaker.provider).toBe('Edge TTS');
  expect(TTSUtils.getPreferredClient('en')).toBe(engine);
});

test('keeps the displayed voice when the reader picks another voice', async () => {
  TTSUtils.setPreferredVoice('edge-tts', 'en', 'en-US-AriaNeural');
  const { speaker, controller } = await openAlice();
  expect(speaker.voice.id).toBe('en-US-AriaNeural');
  TTSUtils.setPreferredVoice('edge-tts', 'en', 'en-US-GuyNeural');
  expect(await controller.ttsEdgeClient.getVoiceIdFromLang('en-US')).toBe(speaker.voice.id);
});
