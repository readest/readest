import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  addPluginListener: vi.fn(),
}));

vi.mock('@tauri-apps/api/path', () => ({
  appCacheDir: vi.fn(async () => '/data/user/0/com.bilingify.readest/cache'),
  join: vi.fn(async (...parts: string[]) => parts.join('/')),
}));

vi.mock('@tauri-apps/plugin-fs', () => ({
  BaseDirectory: { Temp: 1, AppCache: 2 },
  writeFile: vi.fn(async () => undefined),
  remove: vi.fn(async () => undefined),
}));

vi.mock('@/utils/misc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/misc')>()),
  getOSPlatform: () => 'android',
}));

import { addPluginListener, invoke, type PluginListener } from '@tauri-apps/api/core';
import { writeFile } from '@tauri-apps/plugin-fs';
import type { BookDoc } from '@/libs/document';
import type { NarrationAudioSource } from '@/services/tts/mediaOverlay/MediaOverlayClient';
import type { TTSController } from '@/services/tts/TTSController';
import type { AppService } from '@/types/system';
import {
  loadMediaOverlaySection,
  type MediaOverlaySection,
} from '@/services/tts/mediaOverlay/MediaOverlaySection';
import { MediaOverlayClient } from '@/services/tts/mediaOverlay/MediaOverlayClient';

class ForbiddenAudio {
  constructor() {
    throw new Error('MediaOverlayClient buffered an Android audiobook in an HTML audio element');
  }
}

let client: MediaOverlayClient;
let section: MediaOverlaySection;
let controlCalls: Array<Record<string, unknown>>;

const pairedAudiobook: NarrationAudioSource = {
  loadBlob: vi.fn(async () => new Blob([new Uint8Array(8)])),
  resolvePath: vi.fn(async () => '/books/hash/audiobook/book.m4b'),
};

const setup = async (source: NarrationAudioSource = pairedAudiobook) => {
  const doc = new DOMParser().parseFromString(
    '<!DOCTYPE html><html><body><p id="chapter">Chapter</p></body></html>',
    'text/html',
  );
  const book = {
    sections: [{ mediaOverlay: { href: 'ch1.smil', id: 'smil1' } }],
    loadText: async () =>
      '<smil xmlns="http://www.w3.org/ns/SMIL"><body><par><text src="ch1.xhtml#chapter"/><audio src="book.m4b" clipBegin="0s" clipEnd="10s"/></par></body></smil>',
    loadBlob: vi.fn(async () => new Blob([new Uint8Array(8)])),
  } as unknown as BookDoc;
  section = (await loadMediaOverlaySection(book, 0, doc, 'en'))!;
  client = new MediaOverlayClient(
    { dispatchSpeakMark: vi.fn() } as unknown as TTSController,
    { isAndroidApp: true } as AppService,
  );
  await client.init();
  client.attachSource(source);
  client.setSection(section);
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('NEXT_PUBLIC_APP_PLATFORM', 'tauri');
  vi.stubGlobal('Audio', ForbiddenAudio);
  controlCalls = [];
  vi.mocked(addPluginListener).mockResolvedValue({
    unregister: vi.fn(),
  } as unknown as PluginListener);
  vi.mocked(invoke).mockImplementation(async (command: string, args?: unknown) => {
    const payload = (args as { payload?: Record<string, unknown> })?.payload ?? {};
    if (command === 'plugin:native-tts|playout_control') {
      controlCalls.push(payload);
      return payload['action'] === 'start-session'
        ? ({ session: 11 } as unknown)
        : ({ session: null } as unknown);
    }
    if (command === 'plugin:native-tts|playout_position') {
      return { session: 11, index: 0, positionMs: 0, playing: true } as unknown;
    }
    return undefined as unknown;
  });
});

afterEach(async () => {
  await client?.shutdown();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('MediaOverlayClient on Android Tauri', () => {
  test('queues the next section audio without replacing the current file', async () => {
    await setup();
    const utterance = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await utterance.next();
    await client.preloadSection({
      pars: [{ audioHref: 'next.m4b' }],
    } as unknown as MediaOverlaySection);

    expect(controlCalls.find((call) => call['action'] === 'queue')).toMatchObject({
      path: '/books/hash/audiobook/book.m4b',
    });
    expect(controlCalls.filter((call) => call['action'] === 'load')).toHaveLength(1);
  });

  test('streams a paired audiobook from its native path without buffering it', async () => {
    await setup();
    const utterance = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await utterance.next();

    expect(writeFile).not.toHaveBeenCalled();
    expect(controlCalls.find((call) => call['action'] === 'load')?.['path']).toBe(
      '/books/hash/audiobook/book.m4b',
    );
  });

  test('plays a stored audio entry from its window of the book file without copying it', async () => {
    const loadBlob = vi.fn(async () => new Blob([new Uint8Array(8)]));
    await setup({
      loadBlob,
      getMediaSource: vi.fn(async () => ({
        path: '/books/hash/book.epub',
        start: 1024,
        end: 9024,
      })),
    });
    const utterance = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await utterance.next();

    expect(loadBlob).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();
    const load = controlCalls.find((call) => call['action'] === 'load');
    expect(load).toMatchObject({ path: '/books/hash/book.epub', start: 1024, end: 9024 });
  });

  // #8141: the media service pauses and resumes the native player itself
  // while the WebView is frozen, but only once that player holds the audio.
  test('reports native playout once the recording is in the native player', async () => {
    await setup();
    expect(client.getCapabilities().nativePlayout).toBeUndefined();

    const utterance = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await utterance.next();

    expect(client.getCapabilities().nativePlayout).toBe(true);
  });

  test('reports native playout for a multi-file audiobook streamed natively', async () => {
    await setup({
      loadBlob: vi.fn(async () => new Blob([new Uint8Array(8)])),
      resolveTracks: vi.fn(async () => [
        { url: 'https://abs/track1.mp3', startOffset: 0, duration: 30 },
        { url: 'https://abs/track2.mp3', startOffset: 30, duration: 30 },
      ]),
    });
    const utterance = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await utterance.next();

    expect(controlCalls.find((call) => call['action'] === 'load')?.['path']).toBe(
      'https://abs/track1.mp3',
    );
    expect(client.getCapabilities().nativePlayout).toBe(true);
  });

  test('stages the entry when the player cannot open the book file', async () => {
    vi.mocked(invoke).mockImplementation(async (command: string, args?: unknown) => {
      const payload = (args as { payload?: Record<string, unknown> })?.payload ?? {};
      if (command === 'plugin:native-tts|playout_control') {
        controlCalls.push(payload);
        if (payload['action'] === 'load' && payload['start'] !== undefined) {
          throw new Error('Narration file not found');
        }
        return payload['action'] === 'start-session' ? { session: 11 } : { session: null };
      }
      if (command === 'plugin:native-tts|playout_position') {
        return { session: 11, index: 0, positionMs: 0, playing: true };
      }
      return undefined;
    });
    await setup({
      loadBlob: vi.fn(async () => new Blob([new Uint8Array(8)])),
      getMediaSource: vi.fn(async () => ({ path: 'content://books/book.epub', start: 0, end: 8 })),
    });
    const utterance = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await utterance.next();

    expect(writeFile).toHaveBeenCalledTimes(1);
    expect(controlCalls.filter((call) => call['action'] === 'load').at(-1)?.['path']).toMatch(
      /mo-narration-.*\.m4b$/,
    );
  });

  test('uses BlobAudioClock instead of nativeTrackPlayer when loadTrack source returns non-HTTP paths', async () => {
    const loadTrack = vi.fn(async () => new Blob([new Uint8Array(8)], { type: 'audio/mp4' }));
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:bookorbit-1');
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    class StubAudio extends EventTarget {
      src = '';
      currentTime = 0;
      playbackRate = 1;
      preservesPitch = true;
      paused = true;
      readyState = 2;
      play = vi.fn(async () => {
        this.paused = false;
      });
      pause = vi.fn(() => {
        this.paused = true;
      });
      load = vi.fn();
      removeAttribute = vi.fn();
    }
    vi.stubGlobal('Audio', StubAudio);
    try {
      await setup({
        loadBlob: vi.fn(async () => {
          throw new Error('BookOrbit server not found');
        }),
        resolveTracks: vi.fn(async () => [
          { url: '/api/v1/audiobooks/8/a/1/content', startOffset: 0, duration: 10 },
        ]),
        loadTrack,
      });
      const utterance = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
      const next = utterance.next();
      await vi.waitFor(() => expect(createSpy).toHaveBeenCalled());
      expect(loadTrack).toHaveBeenCalledWith('/api/v1/audiobooks/8/a/1/content');
      client.invalidatePlayback();
      await next.catch(() => {});
      expect(controlCalls.filter((call) => call['action'] === 'load')).toHaveLength(0);
      expect(revokeSpy).toHaveBeenCalledWith('blob:bookorbit-1');
    } finally {
      createSpy.mockRestore();
      revokeSpy.mockRestore();
    }
  });
});
