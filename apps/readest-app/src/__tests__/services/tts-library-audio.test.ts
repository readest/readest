import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import '@/services/environment';
import { openLibraryAudio } from '@/services/tts/libraryAudio';
import { ttsDownloadManager } from '@/services/tts/ttsDownloadManager';
import { TTSUtils } from '@/services/tts/TTSUtils';
import { BookTTSCacheStore } from '@/services/tts/providers/bookCacheStore';
import { EdgeSpeechProvider } from '@/services/tts/providers/edge';
import { ReadestVoiceProvider } from '@/services/tts/providers/readest';
import type { AppService } from '@/types/system';
import type { Book } from '@/types/book';
import { filterSSMLWithLang } from '@/utils/ssml';

const openAlice = async (
  ttsReadAloudText = 'both',
  translateTargetLang = 'fr',
  language?: string,
) => {
  const app = {
    resolveNativeBookFilePath: async () => undefined,
    loadBookContent: async () => ({
      file: new File(
        [readFileSync(resolve(__dirname, '../fixtures/data/sample-alice.epub'))],
        'alice.epub',
      ),
    }),
    loadBookConfig: async () => ({
      viewSettings: { translationEnabled: true, ttsReadAloudText, translateTargetLang },
    }),
  } as unknown as AppService;
  const saved = language && { primaryLanguage: language, metadata: { language } };
  const audio = await openLibraryAudio(app, { hash: 'alice', ...saved } as Book, false);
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

test('uses the EPUB language for source speech on older imports', async () => {
  const { controller } = await openAlice('source');
  expect(controller.ttsTargetLang).toBe('en');
});

test('keeps the Tagalog source filter and voice separate from Finnish', async () => {
  TTSUtils.setPreferredVoice('edge-tts', 'fil-PH', 'fil-PH-BlessicaNeural');
  TTSUtils.setPreferredVoice('edge-tts', 'fi-FI', 'fi-FI-NooraNeural');
  const { controller, speaker } = await openAlice('source', 'en', 'tl');
  expect(controller.ttsTargetLang).toBe('tl');
  expect(speaker.voice.id).toBe('fil-PH-BlessicaNeural');
  TTSUtils.setPreferredVoice('edge-tts', 'fil-PH', 'fil-PH-AngeloNeural');
  expect(await controller.ttsEdgeClient.getVoiceIdFromLang('fil')).toBe(speaker.voice.id);
  expect(await controller.ttsEdgeClient.getVoiceIdFromLang('fi')).toBe('fi-FI-NooraNeural');
  const title = '<lang xml:lang="fil">Florante at Laura</lang>';
  const heading = `<speak xml:lang="en">The Project Gutenberg eBook of ${title}</speak>`;
  expect(filterSSMLWithLang(heading, controller.ttsTargetLang)).toBe(
    `<speak xml:lang="en">${title}</speak>`,
  );
});

test('uses a Filipino voice for Tagalog when only a Finnish voice is saved', async () => {
  TTSUtils.setPreferredVoice('edge-tts', 'fi', 'fi-FI-NooraNeural');
  const { speaker } = await openAlice('source', 'en', 'tl');
  expect(speaker.voice.id).toMatch(/^fil-PH-/);
});

test('keeps the Filipino default engine and voice when a Finnish voice is saved', async () => {
  localStorage.setItem(
    'ttsPreferredVoices',
    JSON.stringify({
      preferredClient: 'custom-tts',
      'preferredClient-fi': 'edge-tts',
      'edge-tts-fi': 'fil-PH-BlessicaNeural',
    }),
  );
  expect(TTSUtils.getPreferredVoice('edge-tts', 'fi')).toBeNull();
  expect(TTSUtils.getPreferredClient('fi')).toBe('custom-tts');
  TTSUtils.setDefaultVoice('edge-tts', 'fi', 'fi-FI-NooraNeural');
  expect(TTSUtils.getDefaultVoice('fil-PH')).toEqual({
    engine: 'edge-tts',
    voiceId: 'fil-PH-BlessicaNeural',
  });
  const { speaker } = await openAlice('source', 'en', 'tl');
  expect(speaker.voice.id).toBe('fil-PH-BlessicaNeural');
});

test.each([
  ['eng', 'book', 'en'],
  ['en', 'ENG-US', 'en-US'],
])('matches the English edition of Alice (%s) to %s speech', async (language, target, expected) => {
  const { controller } = await openAlice('translated', target, language);
  expect(controller.ttsLang).toBe('en');
  expect(controller.ttsTargetLang).toBe(expected);
});

test('does not send source text for a translation the library cannot supply', async () => {
  await expect(openAlice('translated')).rejects.toThrow('Translation');
  expect(EdgeSpeechProvider.prototype.init).not.toHaveBeenCalled();
  const { controller } = await openAlice('translated', 'book');
  expect(controller.ttsTargetLang).toBe('en');
});

test('purge waits for the opening book to close and prevents reopening during deletion', async () => {
  const ready = Promise.withResolvers<boolean>();
  const init = vi.mocked(EdgeSpeechProvider.prototype.init).mockReturnValueOnce(ready.promise);
  const close = vi.spyOn(BookTTSCacheStore.prototype, 'close');
  const opening = openAlice();
  await vi.waitFor(() => expect(init).toHaveBeenCalled());
  const remove = vi.fn(async () => {
    expect(close).toHaveBeenCalledTimes(1);
    await expect(openAlice()).rejects.toThrow('being deleted');
  });
  const purge = ttsDownloadManager.purgeBook('alice', remove);
  ready.resolve(true);
  await expect(opening).rejects.toThrow('being deleted');
  await purge;
  expect(remove).toHaveBeenCalledTimes(1);
  expect(init).toHaveBeenCalledTimes(1);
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
