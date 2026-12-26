// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from 'vitest';
import { playVoicePreview } from '@/services/tts/voicePreview';
import { useSettingsStore } from '@/store/settingsStore';
import type { SystemSettings } from '@/types/settings';

afterEach(() => vi.unstubAllGlobals());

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
  useSettingsStore.setState({
    settings: { globalViewSettings: { ttsRate: 1 } } as SystemSettings,
  });
  const preview = { engine: 'web-speech', voiceId: 'Ioana', lang: 'ro', text: 'dl. Pop' };
  await playVoicePreview(preview, new AbortController().signal);
  expect(speak.mock.calls[0]![0].text).toBe('domnul Pop');
});
