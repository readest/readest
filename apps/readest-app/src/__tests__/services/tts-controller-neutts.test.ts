// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TTSClient, TTSMessageEvent } from '@/services/tts/TTSClient';
import type { AppService } from '@/types/system';
import type { FoliateView } from '@/types/view';

// #9589: voices that run on this computer. Real controller, client, provider
// and stored voice preferences; only the native engine and the other engines
// are fake.

const engine = vi.hoisted(() => ({ installed: true, calls: [] as string[] }));
vi.mock('@tauri-apps/api/core', () => ({
  Channel: class {},
  invoke: async (command: string) => {
    engine.calls.push(command);
    return command === 'neutts_status'
      ? { supported: true, installed: engine.installed, size: 90 }
      : undefined;
  },
}));

const otherEngine = (name: string): TTSClient => ({
  name,
  initialized: false,
  init: vi.fn().mockResolvedValue(name === 'edge-tts'),
  shutdown: vi.fn(),
  speak: vi.fn(async function* (): AsyncGenerator<TTSMessageEvent> {}),
  pause: vi.fn(),
  resume: vi.fn(),
  stop: vi.fn().mockResolvedValue(undefined),
  setPrimaryLang: vi.fn(),
  setRate: vi.fn(),
  setPitch: vi.fn(),
  setVoice: vi.fn(),
  getAllVoices: vi.fn().mockResolvedValue([]),
  getVoices: vi.fn().mockResolvedValue([]),
  getGranularities: vi.fn().mockReturnValue(['sentence']),
  getCapabilities: vi.fn(),
  getVoiceId: vi.fn().mockReturnValue(''),
  getSpeakingLang: vi.fn().mockReturnValue('en'),
});

vi.mock('@/services/tts/WebSpeechClient', () => ({
  WebSpeechClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, otherEngine('web-speech'));
  }),
}));
vi.mock('@/services/tts/EdgeTTSClient', () => ({
  DEFAULT_SENTENCE_GAP_SEC: 0.15,
  EdgeTTSClient: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, otherEngine('edge-tts'));
  }),
}));
vi.mock('@/services/tts/NativeTTSClient', () => ({ NativeTTSClient: vi.fn() }));
vi.mock('@/services/tts/providers/readest', () => ({
  ReadestVoiceProvider: vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    Object.assign(this, {
      id: 'readest-tts',
      getAllVoices: async () => [],
      init: async () => false,
    });
  }),
}));
vi.mock('foliate-js/overlayer.js', () => ({ Overlayer: { highlight: 'highlightFn' } }));

import { TTSController } from '@/services/tts/TTSController';
import { TTSUtils } from '@/services/tts/TTSUtils';

const view = {
  renderer: { primaryIndex: 0, getContents: vi.fn().mockReturnValue([]) },
  book: { sections: [] },
  language: { isCJK: false },
  tts: null,
} as unknown as FoliateView;
const desktop = { isDesktopApp: true } as AppService;
const phone = { isMobileApp: true } as AppService;

const start = async (appService: AppService | null, lang = 'en') => {
  const controller = new TTSController(appService, view, true);
  // As the real one does.
  controller.ttsEdgeClient.initialized = true;
  await controller.init();
  await controller.setLang(lang);
  return controller;
};
const engines = async (controller: TTSController, lang: string) =>
  (await controller.getVoices(lang)).map((group) => group.engine);

beforeEach(() => {
  localStorage.clear();
  engine.installed = true;
  engine.calls = [];
});

describe('on-device voices in the reader', () => {
  it.each([
    ['desktop', desktop],
    ['a phone', phone],
  ])('lists them on %s, and never picks them by itself', async (_device, appService) => {
    const controller = await start(appService);
    expect(await engines(controller, 'en')).toEqual(['neutts']);
    expect(controller.ttsClient).toBe(controller.ttsEdgeClient);
  });

  it('asks nothing of a device without the engine', async () => {
    const controller = await start(null);
    expect(await engines(controller, 'en')).toEqual([]);
    expect(engine.calls).toEqual([]);
  });

  it('lists them once downloaded while the book is open', async () => {
    engine.installed = false;
    const controller = await start(desktop);
    expect(await engines(controller, 'en')).toEqual([]);
    engine.installed = true;
    expect(await engines(controller, 'en')).toEqual(['neutts']);
    await controller.setVoice('neutts:oscar', 'en');
    expect(controller.ttsClient.name).toBe('neutts');
    expect(controller.getVoiceId()).toBe('neutts:oscar');
  });

  it('remembers a picked voice, and falls back where it cannot read', async () => {
    await (await start(desktop)).setVoice('neutts:oscar', 'en');
    expect(TTSUtils.getDefaultVoice('en')).toEqual({ engine: 'neutts', voiceId: 'neutts:oscar' });
    expect((await start(desktop)).ttsClient.name).toBe('neutts');
    expect((await start(desktop, 'ru')).ttsClient.name).toBe('edge-tts');
    // Deleted since.
    engine.installed = false;
    expect((await start(desktop)).ttsClient.name).toBe('edge-tts');
  });

  it('goes back to a voice picked after the download, past a language it cannot read', async () => {
    engine.installed = false;
    const controller = await start(desktop);
    engine.installed = true;
    await controller.getVoices('en');
    await controller.setVoice('neutts:oscar', 'en');
    await controller.setLang('ru');
    expect(controller.ttsClient.name).toBe('edge-tts');
    await controller.setLang('en');
    expect(controller.ttsClient.name).toBe('neutts');
  });

  describe('while Edge has not answered', () => {
    const openBook = (bookLang: string) => {
      const controller = new TTSController(desktop, view, true);
      const edge = controller.ttsEdgeClient;
      let answer = () => {};
      vi.mocked(edge.init).mockReturnValue(
        new Promise((resolve) => {
          answer = () => {
            edge.initialized = true;
            resolve(true);
          };
        }),
      );
      const voice = { id: 'en-US-AriaNeural', name: 'Aria', lang: 'en-US' };
      vi.mocked(edge.getAllVoices).mockResolvedValue([voice]);
      const ready = vi.fn();
      const started = controller.init(bookLang).then(ready);
      return { controller, answer: () => answer(), ready, started };
    };

    it('starts a remembered on-device voice, and lets Edge join later', async () => {
      TTSUtils.setDefaultVoice('neutts', 'en', 'neutts:oscar');
      const { controller, answer, ready } = openBook('en');
      await vi.waitFor(() => expect(ready, 'waited for Edge').toHaveBeenCalled());
      await controller.setLang('en');
      expect(controller.ttsClient.name).toBe('neutts');

      // The voice list is complete, so it waits.
      const listed = vi.fn();
      const list = controller.getVoices('en').then(listed);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(listed).not.toHaveBeenCalled();
      answer();
      await list;
      expect(controller.ttsClient.name).toBe('neutts');
      expect(controller.ttsEdgeClient.setPrimaryLang).toHaveBeenCalledWith('en');
      await controller.setVoice('en-US-AriaNeural', 'en');
      expect(controller.ttsClient.name).toBe('edge-tts');
    });

    it('waits when the text turns out to be in a language with another voice', async () => {
      TTSUtils.setDefaultVoice('neutts', 'en', 'neutts:oscar');
      const { controller, answer, ready } = openBook('en');
      await vi.waitFor(() => expect(ready, 'waited for Edge').toHaveBeenCalled());
      const chosen = controller.setLang('fr');
      answer();
      await chosen;
      expect(controller.ttsClient.name).toBe('edge-tts');
    });

    it('waits for Edge when no on-device voice was chosen', async () => {
      const { controller, answer, ready, started } = openBook('en');
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(ready).not.toHaveBeenCalled();
      answer();
      await started;
      expect(controller.ttsClient.name).toBe('edge-tts');
    });
  });

  it('frees the model when Read Aloud ends', async () => {
    await (await start(desktop)).shutdown();
    expect(engine.calls).toContain('neutts_unload');
  });
});
