// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from 'vitest';
import { playVoicePreview } from '@/services/tts/voicePreview';
import { useSettingsStore } from '@/store/settingsStore';
import type { SystemSettings } from '@/types/settings';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/api/core')>()),
  invoke,
}));

afterEach(() => vi.unstubAllGlobals());

const loadSettings = () =>
  useSettingsStore.setState({
    settings: { globalViewSettings: { ttsRate: 1 } } as SystemSettings,
  });

test('an on-device voice frees the model after a preview, played or not', async () => {
  loadSettings();
  invoke.mockImplementation(async (command: string) => {
    if (command === 'neutts_synthesize') throw new Error('no memory');
  });
  const preview = { engine: 'neutts', voiceId: 'neutts:amelia', lang: 'en', text: 'Hello.' };
  await expect(playVoicePreview(preview, new AbortController().signal)).rejects.toThrow(
    'no memory',
  );
  expect(invoke.mock.calls).toEqual([
    ['neutts_synthesize', { voice: 'amelia', text: 'Hello.' }],
    ['neutts_unload'],
  ]);
});

test('previews a browser voice with the text it reads books with', async () => {
  const speak = vi.fn((utterance: SpeechSynthesisUtterance) =>
    utterance.onend?.({} as SpeechSynthesisEvent),
  );
  vi.stubGlobal(
    'SpeechSynthesisUtterance',
    class {
      constructor(public text: string) {}
    },
  );
  vi.stubGlobal('speechSynthesis', { getVoices: () => [], cancel: vi.fn(), speak });
  loadSettings();
  const preview = { engine: 'web-speech', voiceId: 'Ioana', lang: 'ro', text: 'dl. Pop' };
  await playVoicePreview(preview, new AbortController().signal);
  expect(speak.mock.calls[0]![0].text).toBe('domnul Pop');
});
