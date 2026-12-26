import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import type { BookDoc } from '@/libs/document';
import type { AppService } from '@/types/system';
import type { TTSController } from '@/services/tts/TTSController';
import {
  loadMediaOverlaySection,
  type MediaOverlaySection,
} from '@/services/tts/mediaOverlay/MediaOverlaySection';
import { MediaOverlayClient } from '@/services/tts/mediaOverlay/MediaOverlayClient';

const { mediaFileUrl, nativeInvoke, writeFile } = vi.hoisted(() => ({
  mediaFileUrl: vi.fn(async (..._args: unknown[]): Promise<string | null> => null),
  nativeInvoke: vi.fn(async (..._args: unknown[]) => ({ session: 7 })),
  writeFile: vi.fn(),
}));
vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/api/core')>()),
  invoke: nativeInvoke,
  addPluginListener: async () => ({ unregister: () => {} }),
}));
vi.mock('@tauri-apps/plugin-fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tauri-apps/plugin-fs')>()),
  writeFile,
}));
vi.mock('@/services/audiobook/mediaProxy', () => ({ getMediaFileUrl: mediaFileUrl }));

// Minimal HTMLAudioElement stand-in: jsdom has no media pipeline, so the test
// drives the clock itself and emits the events a real element would.
class FakeAudio {
  static instances: FakeAudio[] = [];

  src = '';
  playbackRate = 1;
  preservesPitch = true;
  paused = true;
  playCalls = 0;
  // Every explicit currentTime write, i.e. every seek the client performs.
  seeks: number[] = [];
  #time = 0;
  #listeners = new Map<string, Set<() => void>>();

  constructor() {
    FakeAudio.instances.push(this);
  }

  get currentTime(): number {
    return this.#time;
  }
  set currentTime(value: number) {
    this.#time = value;
    this.seeks.push(value);
  }

  addEventListener(type: string, fn: () => void): void {
    if (!this.#listeners.has(type)) this.#listeners.set(type, new Set());
    this.#listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: () => void): void {
    this.#listeners.get(type)?.delete(fn);
  }
  async play(): Promise<void> {
    this.playCalls += 1;
    this.paused = false;
  }
  pause(): void {
    this.paused = true;
  }
  // HtmlAudioClock (the per-track player behind a multi-track source) calls
  // these on the element; a plain narration element never does.
  load(): void {}
  removeAttribute(): void {}

  #emit(type: string): void {
    for (const fn of [...(this.#listeners.get(type) ?? [])]) fn();
  }
  // Advance the media clock as playback would — not a seek.
  advanceTo(seconds: number): void {
    this.#time = seconds;
    this.#emit('timeupdate');
  }
  fireEnded(): void {
    this.#emit('ended');
  }
  fireError(): void {
    this.#emit('error');
  }
}

const par = (id: string, begin: number, end: number, audio = 'ch1.mp3') =>
  `<par><text src="ch1.xhtml#${id}"/><audio src="${audio}" clipBegin="${begin}s" clipEnd="${end}s"/></par>`;

const HTML =
  '<p id="p1"><span id="w1">Alpha</span> <span id="w2">beta</span> <span id="w3">gamma</span></p>' +
  '<p id="p2">Second paragraph entirely.</p>';

const makeSection = async (
  smilBody: string,
  html = HTML,
): Promise<[MediaOverlaySection, BookDoc]> => {
  const doc = new DOMParser().parseFromString(
    `<!DOCTYPE html><html lang="en"><body>${html}</body></html>`,
    'text/html',
  );
  const book = {
    sections: [{ mediaOverlay: { href: 'OEBPS/ch1.smil', id: 'smil1' } }],
    loadText: async () => `<smil xmlns="http://www.w3.org/ns/SMIL"><body>${smilBody}</body></smil>`,
    // Typeless, as blobs really come out of the EPUB container.
    loadBlob: vi.fn(async () => new Blob([new Uint8Array(8)])),
    media: { narrator: 'Jane Reader' },
  } as unknown as BookDoc;
  const section = (await loadMediaOverlaySection(book, 0, doc, 'en'))!;
  return [section, book];
};

// One block of three word-level pars, then a whole-paragraph block.
const WORD_SMIL = par('w1', 0, 1) + par('w2', 1, 2) + par('w3', 2, 3) + par('p2', 3, 6);

let controller: { dispatchSpeakMark: ReturnType<typeof vi.fn> };
let client: MediaOverlayClient;
let section: MediaOverlaySection;
let book: BookDoc;

const setup = async (smilBody = WORD_SMIL) => {
  [section, book] = await makeSection(smilBody);
  controller = { dispatchSpeakMark: vi.fn() };
  client = new MediaOverlayClient(controller as unknown as TTSController);
  await client.init();
  client.attachBook(book);
  client.setSection(section);
};

const audio = () => FakeAudio.instances.at(-1)!;

// Patch the two URL statics in place: replacing the whole global would break
// `new URL()`, which parseSmil uses to resolve hrefs.
const createObjectURL = vi.fn((_blob: Blob) => 'blob:audio');
const revokeObjectURL = vi.fn();
const originalURLStatics = {
  createObjectURL: URL.createObjectURL,
  revokeObjectURL: URL.revokeObjectURL,
};

beforeEach(() => {
  FakeAudio.instances = [];
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  vi.stubGlobal('Audio', FakeAudio);
  URL.createObjectURL = createObjectURL as unknown as typeof URL.createObjectURL;
  URL.revokeObjectURL = revokeObjectURL;
});

afterEach(() => {
  vi.unstubAllGlobals();
  URL.createObjectURL = originalURLStatics.createObjectURL;
  URL.revokeObjectURL = originalURLStatics.revokeObjectURL;
});

describe('MediaOverlayClient capabilities', () => {
  test('reports a media clock and live rate, but no word boundaries or gap control', async () => {
    await setup();
    expect(client.getCapabilities()).toEqual({
      wordBoundaries: false,
      mediaClock: true,
      gapControl: false,
      liveRateChange: true,
      continuousTimeline: true,
      textHighlight: true,
    });
  });

  test('disables text highlighting for a source without fine text timing', async () => {
    await setup();
    client.attachSource({
      loadBlob: async () => new Blob([new Uint8Array(8)]),
      textHighlight: false,
    });

    expect(client.getCapabilities().textHighlight).toBe(false);
  });

  test('offers the narrator as its only voice', async () => {
    await setup();
    const groups = await client.getVoices('en');
    expect(groups).toHaveLength(1);
    expect(groups[0]!.voices).toEqual([{ id: 'media-overlay', name: 'Jane Reader', lang: 'en' }]);
  });

  test('names the voice generically when the book declares no narrator', async () => {
    [section, book] = await makeSection(WORD_SMIL);
    (book as { media?: unknown }).media = undefined;
    client = new MediaOverlayClient({ dispatchSpeakMark: vi.fn() } as unknown as TTSController);
    await client.init();
    client.attachBook(book);
    client.setSection(section);
    const groups = await client.getVoices('en');
    expect(groups[0]!.voices[0]!.name).toBe('Book narration');
  });

  test('can load clips and a narrator name from an external narration source', async () => {
    [section] = await makeSection(WORD_SMIL);
    const loadBlob = vi.fn(async () => new Blob([new Uint8Array(8)], { type: 'audio/mpeg' }));
    client = new MediaOverlayClient({ dispatchSpeakMark: vi.fn() } as unknown as TTSController);
    await client.init();
    client.attachSource({ narrator: 'External Narrator', loadBlob });
    client.setSection(section);

    expect((await client.getVoices('en'))[0]!.voices[0]!.name).toBe('External Narrator');
    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();

    expect(loadBlob).toHaveBeenCalledWith('OEBPS/ch1.mp3');
  });

  test('streams an external narration URL without loading it into a blob', async () => {
    [section] = await makeSection(WORD_SMIL);
    const loadBlob = vi.fn(async () => new Blob([new Uint8Array(8)]));
    client = new MediaOverlayClient({ dispatchSpeakMark: vi.fn() } as unknown as TTSController);
    await client.init();
    client.attachSource({
      loadBlob,
      resolveUrl: vi.fn(async () => 'http://asset.localhost/books/ch1.mp3'),
    });
    client.setSection(section);

    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();

    expect(audio().src).toBe('http://asset.localhost/books/ch1.mp3');
    expect(loadBlob).not.toHaveBeenCalled();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  // A book's single shared track can be most of the book (900 MB, #6989):
  // a stored entry plays from the book file itself, never copied out whole.
  test('plays a stored audio entry from a slice of the book file', async () => {
    await setup();
    const slice = new Blob([new Uint8Array(8)], { type: 'audio/mpeg' });
    const getMediaSource = vi.fn(async () => ({ blob: slice }));
    (book as { getMediaSource?: unknown }).getMediaSource = getMediaSource;
    client.attachBook(book);

    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();

    expect(book.loadBlob).not.toHaveBeenCalled();
    expect(getMediaSource).toHaveBeenCalledWith('OEBPS/ch1.mp3', 'audio/mpeg');
    expect(createObjectURL).toHaveBeenCalledExactlyOnceWith(slice);
  });

  test('plays a stored audio entry of a native book through the media proxy', async () => {
    await setup();
    (book as { getMediaSource?: unknown }).getMediaSource = vi.fn(async () => ({
      path: '/books/narrated.epub',
      start: 120,
      end: 4216,
    }));
    client.attachBook(book);
    mediaFileUrl.mockResolvedValueOnce('http://127.0.0.1:9/s/file/f1');

    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();

    expect(book.loadBlob).not.toHaveBeenCalled();
    expect(mediaFileUrl).toHaveBeenCalledWith('/books/narrated.epub', 120, 4216, 'audio/mpeg');
    expect(audio().src).toBe('http://127.0.0.1:9/s/file/f1');
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  test.each([
    'opus',
    'webm',
    'ogg',
    'oga',
    'mp3',
  ])('plays a compressed Linux %s entry through an HTML blob without staging on disk', async (extension) => {
    [section, book] = await makeSection(par('p1', 0, 3, `chapter.${extension}`));
    nativeInvoke.mockClear();
    writeFile.mockClear();
    client = new MediaOverlayClient(undefined, { isLinuxApp: true } as AppService);
    await client.init();
    const href = `OEBPS/chapter.${extension}`;
    const loadBlob = vi.fn(async () => new Blob([new Uint8Array(8)]));
    client.attachSource({
      loadBlob,
      getMediaSource: async () => ({ path: '/books/narrated.epub', entry: href }),
    });
    client.setSection(section);
    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);

    expect((await iter.next()).value?.code).toBe('boundary');
    expect(audio()?.src).toBe('blob:audio');
    expect(createObjectURL.mock.lastCall?.[0].type).toBe(
      extension === 'mp3' ? 'audio/mpeg' : extension === 'webm' ? 'audio/webm' : 'audio/ogg',
    );
    expect(loadBlob).toHaveBeenCalledWith(href);
    expect(
      nativeInvoke.mock.calls.some((call) => call[0] === 'plugin:native-tts|playout_control'),
    ).toBe(false);
    expect(writeFile).not.toHaveBeenCalled();
    await client.shutdown();
  });

  test.each([
    'opus',
    'webm',
    'ogg',
    'oga',
    'mp3',
  ])('keeps a paired local Linux %s file on its HTML streaming URL', async (extension) => {
    [section] = await makeSection(par('p1', 0, 3, `chapter.${extension}`));
    nativeInvoke.mockClear();
    writeFile.mockClear();
    client = new MediaOverlayClient(undefined, { isLinuxApp: true } as AppService);
    await client.init();
    const loadBlob = vi.fn(async () => new Blob([new Uint8Array(8)]));
    client.attachSource({
      loadBlob,
      resolvePath: async () => `/books/chapter.${extension}`,
      resolveUrl: async () => `http://127.0.0.1:9/audio.${extension}`,
    });
    client.setSection(section);
    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);

    expect((await iter.next()).value?.code).toBe('boundary');
    expect(audio()?.src).toBe(`http://127.0.0.1:9/audio.${extension}`);
    expect(loadBlob).not.toHaveBeenCalled();
    expect(createObjectURL).not.toHaveBeenCalled();
    expect(
      nativeInvoke.mock.calls.some((call) => call[0] === 'plugin:native-tts|playout_control'),
    ).toBe(false);
    expect(writeFile).not.toHaveBeenCalled();
    await client.shutdown();
  });

  test('keeps Linux remote paired tracks on their HTML audio clock', async () => {
    await setup();
    await client.shutdown();
    client = new MediaOverlayClient(
      controller as unknown as TTSController,
      { isLinuxApp: true } as AppService,
    );
    await client.init();
    client.attachSource({
      loadBlob: async () => {
        throw new Error('No local audio');
      },
      resolveTracks: async () => [{ url: 'https://abs/audio.mp3', startOffset: 0, duration: 6 }],
    });
    client.setSection(section);
    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);

    expect((await iter.next()).value?.code).toBe('boundary');
    expect(audio().src).toBe('https://abs/audio.mp3');
    await client.shutdown();
  });

  test('keeps a remote Linux single-file source on HTMLAudio', async () => {
    await setup();
    await client.shutdown();
    client = new MediaOverlayClient(
      controller as unknown as TTSController,
      { isLinuxApp: true } as AppService,
    );
    await client.init();
    client.attachSource({
      loadBlob: async () => {
        throw new Error('No local audio');
      },
      resolvePath: async () => 'https://server/audio.mp3',
      resolveUrl: async () => 'https://server/audio.mp3',
    });
    client.setSection(section);
    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);

    expect((await iter.next()).value?.code).toBe('boundary');
    expect(audio().src).toBe('https://server/audio.mp3');
    // The page plays this file, so only the page can pause and resume it.
    expect(client.getCapabilities().nativePlayout).toBeUndefined();
    await client.shutdown();
  });

  test('falls back to the blob when the media proxy cannot serve the book', async () => {
    await setup();
    (book as { getMediaSource?: unknown }).getMediaSource = vi.fn(async () => ({
      path: '/books/narrated.epub',
      start: 120,
      end: 4216,
    }));
    client.attachBook(book);
    mediaFileUrl.mockResolvedValueOnce(null);

    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();

    expect(book.loadBlob).toHaveBeenCalledWith('OEBPS/ch1.mp3');
    expect(audio().src).toBe('blob:audio');
  });

  // A recording split across files (an Audiobookshelf item) is one timeline
  // to the client: the clip's global time picks the file and in-file offset.
  test('plays a multi-track source from the file holding the clip', async () => {
    [section] = await makeSection(WORD_SMIL);
    const loadBlob = vi.fn(async () => new Blob([new Uint8Array(8)]));
    client = new MediaOverlayClient({ dispatchSpeakMark: vi.fn() } as unknown as TTSController);
    await client.init();
    client.attachSource({
      loadBlob,
      resolveTracks: vi.fn(async () => [
        { url: 'http://abs/t1', startOffset: 0, duration: 2 },
        { url: 'http://abs/t2', startOffset: 2, duration: 10 },
      ]),
    });
    client.setSection(section);

    // Block 1 is the whole-paragraph par at 3s..6s: 1s into the second file.
    const iter = client.speak(section.ssmlForBlock(1)!, new AbortController().signal);
    const first = await iter.next();

    expect(first.value).toMatchObject({ code: 'boundary' });
    expect(audio().src).toBe('http://abs/t2');
    expect(audio().seeks).toEqual([1]);
    expect(audio().playCalls).toBe(1);
    expect(loadBlob).not.toHaveBeenCalled();

    // The clock the client watches is global: 4s into t2 is 6s, the clip end.
    const pending = iter.next();
    audio().advanceTo(4);
    expect((await pending).value).toMatchObject({ code: 'end' });
  });

  // BookOrbit's audio cannot be given to a media element as a URL at all
  // (`Cross-Origin-Resource-Policy: same-origin`), so its track list carries
  // server paths and the bytes arrive as blobs -- only the track being played,
  // and seekable, which resuming inside a chapter needs.
  test('plays a multi-track source whose tracks load as blobs', async () => {
    [section] = await makeSection(WORD_SMIL);
    const loadTrack = vi.fn(async () => new Blob([new Uint8Array(8)]));
    client = new MediaOverlayClient({ dispatchSpeakMark: vi.fn() } as unknown as TTSController);
    await client.init();
    client.attachSource({
      loadBlob: vi.fn(async () => new Blob([new Uint8Array(8)])),
      loadTrack,
      resolveTracks: vi.fn(async () => [
        { url: '/api/v1/audiobooks/8/assets/a1/content', startOffset: 0, duration: 2 },
        { url: '/api/v1/audiobooks/8/assets/a2/content', startOffset: 2, duration: 10 },
      ]),
    });
    client.setSection(section);

    const iter = client.speak(section.ssmlForBlock(1)!, new AbortController().signal);
    expect((await iter.next()).value).toMatchObject({ code: 'boundary' });

    // Only the track holding the clip is fetched, and the element plays the
    // blob rather than the path.
    expect(loadTrack).toHaveBeenCalledExactlyOnceWith('/api/v1/audiobooks/8/assets/a2/content');
    expect(audio().src).toBe('blob:audio');
    expect(audio().seeks).toEqual([1]);
  });

  // The same source resolves real URLs once the loopback media proxy is up.
  // Those stream and seek, so they must go to the element directly rather than
  // being downloaded whole through the blob loader.
  test('plays a blob-capable source from URLs when it resolves them', async () => {
    [section] = await makeSection(WORD_SMIL);
    const loadTrack = vi.fn(async () => new Blob([new Uint8Array(8)]));
    client = new MediaOverlayClient({ dispatchSpeakMark: vi.fn() } as unknown as TTSController);
    await client.init();
    client.attachSource({
      loadBlob: vi.fn(async () => new Blob([new Uint8Array(8)])),
      loadTrack,
      resolveTracks: vi.fn(async () => [
        { url: 'http://127.0.0.1:9/s/media?u=a1', startOffset: 0, duration: 2 },
        { url: 'http://127.0.0.1:9/s/media?u=a2', startOffset: 2, duration: 10 },
      ]),
    });
    client.setSection(section);

    const iter = client.speak(section.ssmlForBlock(1)!, new AbortController().signal);
    expect((await iter.next()).value).toMatchObject({ code: 'boundary' });

    expect(loadTrack).not.toHaveBeenCalled();
    expect(audio().src).toBe('http://127.0.0.1:9/s/media?u=a2');
    expect(audio().seeks).toEqual([1]);
  });
});

describe('MediaOverlayClient playback', () => {
  test('emits a boundary per par and ends after the last one in the block', async () => {
    await setup();
    const ssml = section.ssmlForBlock(0)!;
    const iter = client.speak(ssml, new AbortController().signal);

    const events: (string | undefined)[] = [];
    let step = await iter.next();
    events.push(step.value?.code === 'boundary' ? `boundary:${step.value.mark}` : step.value?.code);

    for (const [time, _] of [
      [1, '1'],
      [2, '2'],
      [3, 'end'],
    ] as const) {
      const pending = iter.next();
      audio().advanceTo(time);
      step = await pending;
      events.push(
        step.value?.code === 'boundary' ? `boundary:${step.value.mark}` : step.value?.code,
      );
    }

    expect(events).toEqual(['boundary:0', 'boundary:1', 'boundary:2', 'end']);
    expect(controller.dispatchSpeakMark.mock.calls.map((c) => c[0].name)).toEqual(['0', '1', '2']);
  });

  // The utterance covers exactly the block's clips: 'end' arrives when its last
  // clipEnd is reached, which is what makes the controller advance a paragraph.
  test('ends the utterance at the last clip of the block', async () => {
    await setup();
    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();
    let step;
    for (const time of [1, 2, 3]) {
      const pending = iter.next();
      audio().advanceTo(time);
      step = await pending;
    }

    expect(step!.value).toMatchObject({ code: 'end' });
  });

  test('stops when the audio file itself runs out', async () => {
    await setup();
    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();
    const pending = iter.next();
    audio().fireEnded();
    const step = await pending;

    expect(step.value).toMatchObject({ code: 'end' });
    expect(audio().paused).toBe(true);
  });

  test('plays the block as one continuous span with no seeking at all', async () => {
    await setup();
    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();
    for (const time of [1, 2, 3]) {
      const pending = iter.next();
      audio().advanceTo(time);
      await pending;
    }

    // Block 0 starts at 0s and a fresh element is already there, so not one
    // seek is needed: the pars inside a block are contiguous audio.
    expect(audio().seeks).toEqual([]);
    expect(audio().playCalls).toBe(1);
  });

  // The listener's complaint that started this: a gap at every paragraph. The
  // recording runs on into the next paragraph, so a block ending must leave the
  // element playing, and the controller's pre-speak stop() is a handover.
  test('leaves the element playing when a block ends', async () => {
    await setup();
    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();
    for (const time of [1, 2, 3.04]) {
      const pending = iter.next();
      audio().advanceTo(time);
      await pending;
    }

    expect(audio().paused).toBe(false);
  });

  test('a handover stop keeps playing; a real stop silences', async () => {
    await setup();
    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();

    await client.stop(true);
    expect(audio().paused).toBe(false);

    await client.stop();
    expect(audio().paused).toBe(true);
  });

  test('a block that nothing takes over is silenced rather than left running', async () => {
    vi.useFakeTimers();
    try {
      await setup();
      const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
      await iter.next();
      for (const time of [1, 2, 3.04]) {
        const pending = iter.next();
        audio().advanceTo(time);
        await pending;
      }
      expect(audio().paused).toBe(false);

      await vi.advanceTimersByTimeAsync(1500);
      expect(audio().paused).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  test('seeks in when the block does not start at the top of the file', async () => {
    await setup();
    const iter = client.speak(section.ssmlForBlock(1)!, new AbortController().signal);
    await iter.next();

    expect(audio().seeks).toEqual([3]);
    expect(audio().currentTime).toBe(3);
  });

  test('starts at a requested position inside the first narration clip', async () => {
    await setup();
    client.setNextChunkPosition(1.5);
    const iter = client.speak(section.ssmlForBlock(1)!, new AbortController().signal);
    await iter.next();

    expect(audio().seeks).toEqual([4.5]);
    expect(audio().currentTime).toBe(4.5);
  });

  test('Play leaves a requested position to the next block instead of playing where it was', async () => {
    await setup();
    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();
    // A line picked while playing, then paused while it loads.
    await client.stop(true);
    client.setNextChunkPosition(1.5);
    await client.pause();
    await client.resume();
    expect(audio().paused).toBe(true);

    const next = client.speak(section.ssmlForBlock(1)!, new AbortController().signal);
    await next.next();
    expect(audio().currentTime).toBe(4.5);
    expect(audio().paused).toBe(false);
  });

  test('resumes mid-block from the requested mark', async () => {
    await setup();
    const iter = client.speak(section.ssmlForBlock(0, '1')!, new AbortController().signal);
    const first = await iter.next();

    expect(first.value).toMatchObject({ code: 'boundary', mark: '1' });
    expect(audio().seeks).toEqual([1]);
  });

  test('re-seeks when a block spans more than one audio file', async () => {
    await setup(
      par('w1', 0, 1) + par('w2', 5, 6, 'ch2.mp3') + par('w3', 6, 7, 'ch2.mp3') + par('p2', 0, 2),
    );
    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();

    const firstFile = audio();
    const pending = iter.next();
    firstFile.advanceTo(1);
    await pending;

    expect(FakeAudio.instances).toHaveLength(2);
    expect(audio().seeks).toEqual([5]);
  });

  test('treats the audio file ending as the end of the block', async () => {
    await setup();
    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();

    const pending = iter.next();
    audio().fireEnded();
    const step = await pending;

    expect(step.value).toMatchObject({ code: 'end' });
  });

  test('reports an error when the element fails mid-clip', async () => {
    await setup();
    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();

    const pending = iter.next();
    audio().fireError();
    const step = await pending;

    expect(step.value).toMatchObject({ code: 'error' });
  });

  test('stops without ending when aborted mid-clip', async () => {
    await setup();
    const abort = new AbortController();
    const iter = client.speak(section.ssmlForBlock(0)!, abort.signal);
    await iter.next();

    const pending = iter.next();
    abort.abort();
    const step = await pending;

    expect(step.value?.code).not.toBe('end');
    expect(audio().paused).toBe(true);
  });

  test('skips marks with no par, so a filtered SSML cannot wedge playback', async () => {
    await setup();
    const ssml =
      '<speak xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en">' +
      '<mark name="99"/>ghost<mark name="2"/>gamma</speak>';
    const iter = client.speak(ssml, new AbortController().signal);
    const first = await iter.next();

    expect(first.value).toMatchObject({ code: 'boundary', mark: '2' });
  });

  test('ends immediately when the SSML resolves to no pars at all', async () => {
    await setup();
    const ssml =
      '<speak xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en"><mark name="99"/>x</speak>';
    const iter = client.speak(ssml, new AbortController().signal);

    expect((await iter.next()).value).toMatchObject({ code: 'end' });
  });

  test('fetches each audio file once and reuses it across blocks', async () => {
    await setup();
    const play = async (blockIndex: number, upTo: number) => {
      const iter = client.speak(section.ssmlForBlock(blockIndex)!, new AbortController().signal);
      await iter.next();
      const pending = iter.next();
      audio().advanceTo(upTo);
      await pending;
      await client.stop();
    };
    await play(0, 1);
    await play(1, 6);

    expect(book.loadBlob).toHaveBeenCalledTimes(1);
  });

  // Media Overlay clips are contiguous, so sequential playback needs no seeking.
  // Detecting clipEnd by polling always lands a few ms PAST it, so the opening
  // milliseconds of the NEXT clip have already been heard. Seeking back to that
  // clip's clipBegin replays them, which is audible as a stutter on the first
  // word of every paragraph ("me me"). The client must keep rolling instead.
  test('does not seek when the playhead is already rolling into the clip', async () => {
    await setup();
    const signal = new AbortController().signal;

    // Play block 0 to its end; the clock overshoots past par w3's clipEnd of 3s.
    const first = client.speak(section.ssmlForBlock(0)!, signal);
    await first.next();
    for (const t of [1, 2, 3.04]) {
      const pending = first.next();
      audio().advanceTo(t);
      await pending;
    }
    const el = audio();
    const seeksAfterBlock0 = [...el.seeks];

    // Block 1 begins at 3s — behind where we stopped (3.04s).
    const second = client.speak(section.ssmlForBlock(1)!, signal);
    await second.next();

    expect(el.seeks).toEqual(seeksAfterBlock0);
    expect(el.currentTime).toBeCloseTo(3.04, 5);
  });

  test('still seeks when the playhead is somewhere unrelated', async () => {
    await setup();
    const signal = new AbortController().signal;

    const first = client.speak(section.ssmlForBlock(0)!, signal);
    await first.next();
    for (const t of [1, 2, 3.04]) {
      const pending = first.next();
      audio().advanceTo(t);
      await pending;
    }
    const el = audio();
    // The reader scrubs back before the start of the block about to play.
    el.advanceTo(0.2);

    const second = client.speak(section.ssmlForBlock(1)!, signal);
    await second.next();

    expect(el.seeks.at(-1)).toBe(3);
    expect(el.currentTime).toBe(3);
  });

  // A backward navigation (scrub back, previous-paragraph) targets a clip the
  // recording has already passed, and there the seek IS the point: without it
  // the button does nothing audible.
  test('seeks back when the block itself is behind the playhead', async () => {
    await setup();
    const signal = new AbortController().signal;

    const first = client.speak(section.ssmlForBlock(0)!, signal);
    await first.next();
    for (const t of [1, 2, 3.04]) {
      const pending = first.next();
      audio().advanceTo(t);
      await pending;
    }
    const el = audio();
    el.advanceTo(4.5);

    // Back to block 0, whose clips (0s-3s) are all behind the playhead.
    const again = client.speak(section.ssmlForBlock(0)!, signal);
    await again.next();

    expect(el.seeks.at(-1)).toBe(0);
    expect(el.currentTime).toBe(0);
  });

  // The native mobile player runs in-process, not in the WebView, so it keeps
  // playing while the WebView's main thread is stalled or its timers throttled
  // (a page-turn relayout, a section preload, the screen off). The block cursor
  // — advanced by a JS poll of the clock — then falls behind the recording, and
  // the next block's clip is already in the past. Seeking back to its clipBegin
  // replays paragraphs the listener has already heard, which is what a reader
  // hears as the narration jumping back every few paragraphs. The recording is
  // the master clock: let the marks catch up to it instead.
  test('does not rewind when the recording ran past the block during a stall', async () => {
    await setup();
    const signal = new AbortController().signal;

    const first = client.speak(section.ssmlForBlock(0)!, signal);
    await first.next();
    for (const t of [1, 2, 3.04]) {
      const pending = first.next();
      audio().advanceTo(t);
      await pending;
    }
    const el = audio();
    const seeksAfterBlock0 = [...el.seeks];
    // The stall: the recording rolled through block 1 (3s-6s) and beyond before
    // the client was asked to speak it.
    el.advanceTo(7.5);

    const second = client.speak(section.ssmlForBlock(1)!, signal);
    await second.next();

    expect(el.seeks).toEqual(seeksAfterBlock0);
    expect(el.currentTime).toBeCloseTo(7.5, 5);
  });

  test('locates the current native clip after the recording passes several paragraphs', async () => {
    const html = [1, 2, 3, 4, 5].map((n) => `<p id="p${n}">Paragraph ${n}.</p>`).join('');
    const smil = [1, 2, 3, 4, 5].map((n) => par(`p${n}`, n === 3 ? 2.5 : n - 1, n)).join('');
    [section, book] = await makeSection(smil, html);
    let positionMs = 0;
    let index = 0;
    let playing = false;
    const controlActions: string[] = [];
    nativeInvoke.mockImplementation(async (command, args) => {
      const action = (args as { payload?: { action?: string } } | undefined)?.payload?.action;
      if (action) controlActions.push(action);
      if (action === 'resume') playing = true;
      return command === 'plugin:native-tts|playout_position'
        ? { session: 7, positionMs, index, playing }
        : { session: 7 };
    });
    client = new MediaOverlayClient(
      { dispatchSpeakMark: vi.fn() } as unknown as TTSController,
      { isAndroidApp: true } as AppService,
    );
    const signal = new AbortController();
    try {
      await client.init();
      client.attachSource({
        loadBlob: book.loadBlob!,
        resolvePath: async () => '/books/narration.mp3',
      });
      client.setSection(section);
      const start = client.speak(section.ssmlForBlock(0)!, signal.signal);
      expect((await start.next()).value).toMatchObject({ code: 'boundary', mark: '0' });
      await start.return(undefined);
      controlActions.length = 0;
      const nextBlock = section.ssmlForBlock(1)!;
      positionMs = 1100;
      expect(await client.getPlaybackCatchUp(nextBlock, signal.signal)).toBeNull();
      positionMs = 2200;
      const afterGap = await client.getPlaybackCatchUp(nextBlock, signal.signal);
      expect(afterGap?.toString()).toBe('Paragraph 3.');

      const oldPosition = { session: 7, positionMs: 1100, index: 0, playing: true };
      let respond!: (sample: typeof oldPosition) => void;
      nativeInvoke.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            respond = resolve;
          }),
      );
      const delayedCatchUp = client.getPlaybackCatchUp(nextBlock, signal.signal);
      positionMs = 3200;
      const range = await client.getPlaybackCatchUp(nextBlock, signal.signal);
      expect(range?.toString()).toBe('Paragraph 4.');
      respond(oldPosition);
      expect((await delayedCatchUp)?.toString()).toBe('Paragraph 4.');

      positionMs = 5100;
      expect(await client.getPlaybackCatchUp(nextBlock, signal.signal)).toBe('past-section');

      const [nextSection] = await makeSection(par('p1', 0, 10, 'ch2.mp3'), html);
      await client.preloadSection(nextSection);
      positionMs = 2000;
      index = 1;
      expect(await client.getPlaybackCatchUp(nextBlock, signal.signal)).toBe('past-section');
      expect(controlActions).not.toContain('seek');
    } finally {
      signal.abort();
      await client.shutdown();
      nativeInvoke.mockImplementation(async () => ({ session: 7 }));
    }
  });

  test('preloading warms the audio file without starting playback', async () => {
    await setup();
    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal, true);
    for await (const _ of iter);

    expect(book.loadBlob).toHaveBeenCalledTimes(1);
    expect(FakeAudio.instances.at(-1)?.playCalls ?? 0).toBe(0);
  });

  // Found by end-to-end playback of the W3C Moby-Dick MO sample: zip blobs come
  // out typeless and Chromium then refuses the blob URL with
  // MEDIA_ELEMENT_ERROR code 4 ("Format error").
  test('gives the blob URL an audio MIME type, since container blobs have none', async () => {
    await setup(par('w1', 0, 1, 'ch1.m4b'));
    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(createObjectURL.mock.calls[0]![0].type).toBe('audio/mp4');
  });

  test('keeps a type the container did supply', async () => {
    [section, book] = await makeSection(WORD_SMIL);
    (book.loadBlob as ReturnType<typeof vi.fn>).mockResolvedValue(
      new Blob([new Uint8Array(8)], { type: 'audio/flac' }),
    );
    client = new MediaOverlayClient({ dispatchSpeakMark: vi.fn() } as unknown as TTSController);
    await client.init();
    client.attachBook(book);
    client.setSection(section);

    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();

    expect(createObjectURL.mock.calls[0]![0].type).toBe('audio/flac');
  });

  // Also from end-to-end playback: preloadNextSSML(4) and playback all asked for
  // the same chapter file before any load finished, so five elements were built
  // and each one's release revoked the previous URL mid-load.
  test('concurrent requests for the same file share a single load', async () => {
    await setup();
    const signal = new AbortController().signal;
    const ssml = section.ssmlForBlock(0)!;

    await Promise.all([
      (async () => {
        for await (const _ of client.speak(ssml, signal, true));
      })(),
      (async () => {
        for await (const _ of client.speak(ssml, signal, true));
      })(),
      (async () => {
        for await (const _ of client.speak(ssml, signal, true));
      })(),
    ]);

    expect(book.loadBlob).toHaveBeenCalledTimes(1);
    expect(FakeAudio.instances).toHaveLength(1);
    expect(revokeObjectURL).not.toHaveBeenCalled();
  });

  test('preloading never swaps the element out from under live playback', async () => {
    // Block 0 plays ch1.mp3; block 1 is a different file. Preload of block 1
    // runs concurrently with playback and must not touch the playing element.
    await setup(par('w1', 0, 1) + par('w2', 1, 2) + par('w3', 2, 3) + par('p2', 0, 4, 'ch2.mp3'));
    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();
    const playing = audio();

    const preload = client.speak(section.ssmlForBlock(1)!, new AbortController().signal, true);
    for await (const _ of preload);

    expect(audio()).toBe(playing);
    expect(playing.paused).toBe(false);
    expect(revokeObjectURL).not.toHaveBeenCalled();
  });
});

// #7621: narration moved from ch1 to ch2 (a skip, a chapter change) while ch1
// was still loading, and ch2's load finished first.
describe('MediaOverlayClient superseded loads', () => {
  const TWO_FILE_SMIL =
    par('w1', 0, 1) + par('w2', 1, 2) + par('w3', 2, 3) + par('p2', 0, 4, 'ch2.mp3');

  const held = <T>() => {
    let release!: (value: T) => void;
    const promise = new Promise<T>((resolve) => {
      release = resolve;
    });
    return { promise, release };
  };

  // What the controller does on a skip: abort the block, stop for the
  // handover, speak the next block.
  const skipToBlock1 = async (skipped: AbortController) => {
    skipped.abort();
    await client.stop(true);
    const next = client.speak(section.ssmlForBlock(1)!, new AbortController().signal);
    expect((await next.next()).value).toMatchObject({ code: 'boundary', mark: '3' });
    return audio();
  };

  test('a slower blob of the file narration left does not take over the clock', async () => {
    await setup(TWO_FILE_SMIL);
    const ch1 = held<Blob>();
    (book.loadBlob as ReturnType<typeof vi.fn>).mockImplementationOnce(() => ch1.promise);

    const skipped = new AbortController();
    const left = client.speak(section.ssmlForBlock(0)!, skipped.signal).next();
    await vi.waitFor(() => expect(book.loadBlob).toHaveBeenCalledTimes(1));
    const playing = await skipToBlock1(skipped);

    ch1.release(new Blob([new Uint8Array(8)]));
    await left;

    await client.pause();
    expect(playing.paused).toBe(true);
    expect(FakeAudio.instances).toHaveLength(1);
  });

  test('a slower resolve of the file narration left does not release the clock', async () => {
    await setup(TWO_FILE_SMIL);
    const ch1 = held<string | null>();
    const resolveUrl = vi.fn((href: string) =>
      href.endsWith('ch1.mp3') ? ch1.promise : Promise.resolve(null),
    );
    client.attachSource({ loadBlob: book.loadBlob!, resolveUrl });

    const skipped = new AbortController();
    const left = client.speak(section.ssmlForBlock(0)!, skipped.signal).next();
    await vi.waitFor(() => expect(resolveUrl).toHaveBeenCalledTimes(1));
    const playing = await skipToBlock1(skipped);

    ch1.release(null);
    await left;

    expect(playing.paused).toBe(false);
    expect(revokeObjectURL).not.toHaveBeenCalled();
    expect(FakeAudio.instances).toHaveLength(1);
  });

  // The controller preloads the next blocks once the current one is slow to
  // become audible; in a book with a file per page they name another file.
  test('a preload of another file never replaces the clock playback is loading', async () => {
    await setup(TWO_FILE_SMIL);
    const ch1 = held<Blob>();
    const ch2 = held<Blob>();
    (book.loadBlob as ReturnType<typeof vi.fn>).mockImplementation((href: string) =>
      href.endsWith('ch1.mp3') ? ch1.promise : ch2.promise,
    );

    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    const first = iter.next();
    await vi.waitFor(() => expect(book.loadBlob).toHaveBeenCalledTimes(1));
    const preload = (async () => {
      for await (const _ of client.speak(
        section.ssmlForBlock(1)!,
        new AbortController().signal,
        true,
      ));
    })();

    ch1.release(new Blob([new Uint8Array(8)]));
    expect((await first).value).toMatchObject({ code: 'boundary', mark: '0' });
    const playing = audio();
    ch2.release(new Blob([new Uint8Array(8)]));
    await preload;

    expect(playing.paused).toBe(false);
    await client.pause();
    expect(playing.paused).toBe(true);
  });

  test('a load of the file narration skipped past does not release the clock it came back to', async () => {
    await setup(TWO_FILE_SMIL);
    const ch2 = held<string | null>();
    const resolveUrl = vi.fn((href: string) =>
      href.endsWith('ch2.mp3') ? ch2.promise : Promise.resolve(null),
    );
    client.attachSource({ loadBlob: book.loadBlob!, resolveUrl });

    const first = new AbortController();
    expect((await client.speak(section.ssmlForBlock(0)!, first.signal).next()).value).toMatchObject(
      { code: 'boundary', mark: '0' },
    );
    const playing = audio();
    // Forward to block 1 (ch2 still resolving), then straight back to block 0.
    first.abort();
    await client.stop(true);
    const skipped = new AbortController();
    const left = client.speak(section.ssmlForBlock(1)!, skipped.signal).next();
    await vi.waitFor(() => expect(resolveUrl).toHaveBeenCalledTimes(2));
    skipped.abort();
    await client.stop(true);
    const back = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    expect((await back.next()).value).toMatchObject({ code: 'boundary', mark: '0' });

    ch2.release(null);
    await left;

    expect(playing.paused).toBe(false);
    expect(FakeAudio.instances).toHaveLength(1);
  });

  test('a load still running when playback is reset does not restore a clock', async () => {
    await setup(TWO_FILE_SMIL);
    const ch1 = held<Blob>();
    (book.loadBlob as ReturnType<typeof vi.fn>).mockImplementationOnce(() => ch1.promise);

    const left = client.speak(section.ssmlForBlock(0)!, new AbortController().signal).next();
    await vi.waitFor(() => expect(book.loadBlob).toHaveBeenCalledTimes(1));
    client.invalidatePlayback();
    ch1.release(new Blob([new Uint8Array(8)]));
    await left;

    expect(createObjectURL).not.toHaveBeenCalled();
    expect(FakeAudio.instances).toHaveLength(0);
  });

  // Linux decodes an .m4a natively but plays an .mp3 in the web view.
  test('a Linux decoder still opening the file narration left does not take over', async () => {
    [section, book] = await makeSection(
      par('w1', 0, 1, 'ch1.m4a') + par('w2', 1, 2, 'ch1.m4a') + par('p2', 0, 4, 'ch2.mp3'),
    );
    nativeInvoke.mockClear();
    client = new MediaOverlayClient(
      { dispatchSpeakMark: vi.fn() } as unknown as TTSController,
      { isLinuxApp: true } as AppService,
    );
    await client.init();
    const ch1 = held<string>();
    client.attachSource({
      loadBlob: async () => new Blob([new Uint8Array(8)]),
      resolvePath: (href) => (href.endsWith('ch1.m4a') ? ch1.promise : Promise.resolve(null)),
    });
    client.setSection(section);

    const skipped = new AbortController();
    const left = client.speak(section.ssmlForBlock(0)!, skipped.signal).next();
    skipped.abort();
    await client.stop(true);
    const next = client.speak(section.ssmlForBlock(1)!, new AbortController().signal);
    expect((await next.next()).value).toMatchObject({ code: 'boundary', mark: '2' });
    const playing = audio();

    ch1.release('/books/ch1.m4a');
    await left;

    expect(playing.paused).toBe(false);
    const nativeLoads = nativeInvoke.mock.calls.filter(
      ([, args]) => (args as { payload?: { action?: string } })?.payload?.action === 'load',
    );
    expect(nativeLoads).toEqual([]);
    await client.shutdown();
  });

  test('a Linux decoder that already opened the file narration left is silenced', async () => {
    [section, book] = await makeSection(
      par('w1', 0, 1, 'ch1.m4a') + par('w2', 1, 2, 'ch1.m4a') + par('p2', 0, 4, 'ch2.mp3'),
    );
    const opened = held<{ session: number }>();
    const actions: string[] = [];
    nativeInvoke.mockImplementation(async (_cmd: unknown, args: unknown) => {
      const action = (args as { payload?: { action?: string } })?.payload?.action;
      if (action) actions.push(action);
      return action === 'load' ? opened.promise : { session: 7 };
    });
    client = new MediaOverlayClient(
      { dispatchSpeakMark: vi.fn() } as unknown as TTSController,
      { isLinuxApp: true } as AppService,
    );
    await client.init();
    client.attachSource({
      loadBlob: async () => new Blob([new Uint8Array(8)]),
      resolvePath: async (href) => (href.endsWith('ch1.m4a') ? '/books/ch1.m4a' : null),
    });
    client.setSection(section);

    try {
      const skipped = new AbortController();
      const left = client.speak(section.ssmlForBlock(0)!, skipped.signal).next();
      await vi.waitFor(() => expect(actions).toContain('load'));
      skipped.abort();
      await client.stop(true);
      const next = client.speak(section.ssmlForBlock(1)!, new AbortController().signal);
      expect((await next.next()).value).toMatchObject({ code: 'boundary', mark: '2' });
      const playing = audio();

      actions.length = 0;
      opened.release({ session: 7 });
      await left;

      expect(playing.paused).toBe(false);
      expect(actions).toContain('pause');
      await client.shutdown();
    } finally {
      nativeInvoke.mockImplementation(async () => ({ session: 7 }));
    }
  });
});

describe('MediaOverlayClient transport', () => {
  test('reports the position inside the audible par, clamped to its length', async () => {
    await setup();
    const iter = client.speak(section.ssmlForBlock(0, '1')!, new AbortController().signal);
    await iter.next();

    audio().advanceTo(1.4);
    expect(client.getChunkPosition()).toBeCloseTo(0.4, 6);

    audio().advanceTo(9);
    expect(client.getChunkPosition()).toBeCloseTo(1, 6);
  });

  test('has no position before playback starts', async () => {
    await setup();
    expect(client.getChunkPosition()).toBeNull();
  });

  test('applies a rate change to audio already in flight', async () => {
    await setup();
    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();

    await client.setRate(1.5);
    expect(audio().playbackRate).toBe(1.5);
  });

  test('pause and resume drive the element and report success', async () => {
    await setup();
    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();

    await expect(client.pause()).resolves.toBe(true);
    expect(audio().paused).toBe(true);
    await expect(client.resume()).resolves.toBe(true);
    expect(audio().paused).toBe(false);
  });

  test('shutdown releases the blob URL it created', async () => {
    await setup();
    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();
    await client.shutdown();

    expect(revokeObjectURL).toHaveBeenCalledWith('blob:audio');
  });

  // invalidatePlayback drops the cached element AND cancels the handover timer
  // that would have silenced it. A voice switch landing inside the handover
  // grace would otherwise leave the recording playing with nothing holding it.
  test('invalidatePlayback silences an element still rolling under the handover', async () => {
    await setup();
    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();
    for (const time of [1, 2, 3]) {
      const pending = iter.next();
      audio().advanceTo(time);
      await pending;
    }
    // Handed over: the recording keeps rolling for the next block to join.
    expect(audio().paused).toBe(false);

    client.invalidatePlayback();
    expect(audio().paused).toBe(true);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:audio');
  });
});

describe('MediaOverlayClient paused position across handover', () => {
  test('reports the paused clock for the target mark after handover stop when within clip span', async () => {
    const [sec, bk] = await makeSection(par('w1', 0, 10) + par('w2', 10, 20));
    const cli = new MediaOverlayClient({ dispatchSpeakMark: vi.fn() } as unknown as TTSController);
    await cli.init();
    cli.attachBook(bk);
    cli.setSection(sec);

    const abort = new AbortController();
    const iter = cli.speak(sec.ssmlForBlock(0)!, abort.signal);
    await iter.next();
    const el = FakeAudio.instances.at(-1)!;
    el.currentTime = 4.5;

    // Simulate a handover stop followed by pause before the next speak() sets #currentPar.
    abort.abort();
    await cli.stop(true);
    await cli.pause();

    expect(cli.getChunkPosition('0')).toBeCloseTo(4.5, 5);
    // Out-of-span mark must not report a bogus offset.
    expect(cli.getChunkPosition('1')).toBeNull();
    await cli.shutdown();
  });
});

describe('MediaOverlayClient transient stream retry', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  // A streaming source that can go down, or fail its first few loads.
  const attachStream = ({ failures = 0 } = {}) => {
    const stream = {
      down: false,
      resolveUrl: vi.fn(async () => {
        if (stream.down || failures-- > 0) throw new Error('offline');
        return 'https://stream.example/ch1.m4b';
      }),
    };
    client.attachSource({
      streaming: true,
      loadBlob: async () => {
        throw new Error('offline');
      },
      resolveUrl: stream.resolveUrl,
    });
    return stream;
  };

  test('retries mid-stream errors on a streaming source and resumes at the interrupted position', async () => {
    vi.useFakeTimers();
    await setup();
    let generation = 0;
    const resolveUrl = vi.fn(async () => `https://stream.example/ch1.m4b?v=${++generation}`);
    client.attachSource({
      streaming: true,
      loadBlob: vi.fn(async () => new Blob([new Uint8Array(8)])),
      resolveUrl,
    });

    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    const first = await iter.next();
    expect(first.value).toMatchObject({ code: 'boundary', mark: '0' });

    const waiting = iter.next();
    audio().advanceTo(0.6);
    audio().fireError();

    await vi.advanceTimersByTimeAsync(1_500);
    expect(resolveUrl).toHaveBeenCalledTimes(2);
    expect(audio().src).toBe('https://stream.example/ch1.m4b?v=2');
    expect(audio().seeks.at(-1)).toBeCloseTo(0.6, 5);
    expect(audio().paused).toBe(false);

    audio().advanceTo(1.0);
    expect((await waiting).value).toMatchObject({ code: 'boundary', mark: '1' });
  });

  test('wakes immediately on the online event during retry backoff', async () => {
    vi.useFakeTimers();
    await setup();
    const resolveUrl = vi.fn(async () => 'https://stream.example/ch1.m4b');
    client.attachSource({
      streaming: true,
      loadBlob: vi.fn(async () => new Blob([new Uint8Array(8)])),
      resolveUrl,
    });

    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();
    const waiting = iter.next();
    audio().advanceTo(0.4);
    audio().fireError();

    // Let #resetAudioForRetry() settle so #waitForRetry() registers its 'online' listener.
    await vi.advanceTimersByTimeAsync(0);
    globalThis.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);
    expect(resolveUrl).toHaveBeenCalledTimes(2);

    audio().advanceTo(1.0);
    expect((await waiting).value).toMatchObject({ code: 'boundary', mark: '1' });
  });

  test('yields error after exhausting bounded retries on a persistent outage', async () => {
    vi.useFakeTimers();
    await setup();
    let calls = 0;
    const resolveUrl = vi.fn(async () => {
      calls += 1;
      if (calls === 1) return 'https://stream.example/ch1.m4b';
      throw new Error('offline');
    });
    client.attachSource({
      streaming: true,
      loadBlob: vi.fn(async () => {
        throw new Error('offline');
      }),
      resolveUrl,
    });

    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();
    const failed = iter.next();
    audio().fireError();

    await vi.advanceTimersByTimeAsync(1_500);
    await vi.advanceTimersByTimeAsync(3_000);
    await vi.advanceTimersByTimeAsync(5_000);

    expect((await failed).value).toMatchObject({ code: 'error' });
    expect(resolveUrl).toHaveBeenCalledTimes(4); // 1 initial + 3 retries
  });

  test('stops cleanly without retrying when aborted during backoff', async () => {
    vi.useFakeTimers();
    await setup();
    const resolveUrl = vi.fn(async () => 'https://stream.example/ch1.m4b');
    client.attachSource({
      streaming: true,
      loadBlob: vi.fn(async () => new Blob([new Uint8Array(8)])),
      resolveUrl,
    });

    const ac = new AbortController();
    const iter = client.speak(section.ssmlForBlock(0)!, ac.signal);
    await iter.next();
    const pending = iter.next();
    audio().fireError();

    ac.abort();
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await pending).done).toBe(true);
    expect(resolveUrl).toHaveBeenCalledTimes(1);
  });

  test('does not retry local non-streaming sources on playback error', async () => {
    await setup();
    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();
    const failed = iter.next();
    audio().fireError();
    expect((await failed).value).toMatchObject({ code: 'error' });
    expect(book.loadBlob).toHaveBeenCalledTimes(1);
  });

  test('preserves pause intent during retry backoff and waits for resume before playing', async () => {
    vi.useFakeTimers();
    await setup();
    const resolveUrl = vi.fn(async () => 'https://stream.example/ch1.m4b');
    client.attachSource({
      streaming: true,
      loadBlob: vi.fn(async () => new Blob([new Uint8Array(8)])),
      resolveUrl,
    });

    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();
    const waiting = iter.next();
    audio().advanceTo(0.5);
    audio().fireError();

    await vi.advanceTimersByTimeAsync(0);
    await client.pause();
    await vi.advanceTimersByTimeAsync(1_500);

    // The reload is held for resume() too: the outage may outlast the pause.
    expect(resolveUrl).toHaveBeenCalledTimes(1);
    expect(audio().paused).toBe(true);

    await client.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(resolveUrl).toHaveBeenCalledTimes(2);
    expect(audio().paused).toBe(false);
    expect(audio().playCalls).toBe(1);

    audio().advanceTo(1.0);
    expect((await waiting).value).toMatchObject({ code: 'boundary', mark: '1' });
  });

  test('resumes at the failed track transition offset instead of adding the prior track time', async () => {
    vi.useFakeTimers();
    await setup(par('p2', 0, 30));
    let track2Loads = 0;
    const loadTrack = vi.fn(async (path: string) => {
      if (path === '/tracks/t2' && ++track2Loads === 1) {
        throw new Error('transient network error');
      }
      return new Blob([new Uint8Array(8)], { type: 'audio/mpeg' });
    });
    const resolveTracks = vi.fn(async () => [
      { url: '/tracks/t1', startOffset: 0, duration: 10 },
      { url: '/tracks/t2', startOffset: 10, duration: 20 },
    ]);
    client.attachSource({
      streaming: true,
      loadBlob: vi.fn(async () => {
        throw new Error('unused');
      }),
      resolveTracks,
      loadTrack,
    });

    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();
    const waiting = iter.next();

    // Track 1 ends at 10s, triggering transition to track 2 (which fails once).
    audio().advanceTo(10);
    audio().fireEnded();

    await vi.advanceTimersByTimeAsync(1_500);
    expect(resolveTracks).toHaveBeenCalledTimes(2);
    expect(loadTrack).toHaveBeenLastCalledWith('/tracks/t2');
    // Seek target on track 2 must be offset 0 (global 10s), not offset 10 (global 20s).
    expect(audio().currentTime).toBe(0);
    expect(audio().paused).toBe(false);

    audio().advanceTo(20);
    expect((await waiting).value).toMatchObject({ code: 'end' });
  });

  test('retries a stream that is down when playback starts, from the requested position', async () => {
    vi.useFakeTimers();
    await setup();
    const { resolveUrl } = attachStream({ failures: 1 });

    client.setNextChunkPosition(0.4);
    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    const first = iter.next();
    await vi.advanceTimersByTimeAsync(1_500);

    expect((await first).value).toMatchObject({ code: 'boundary', mark: '0' });
    expect(resolveUrl).toHaveBeenCalledTimes(2);
    expect(audio().seeks).toEqual([0.4]);
  });

  test('a pause that outlasts the outage leaves Play able to go on', async () => {
    vi.useFakeTimers();
    await setup();
    const stream = attachStream();

    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();
    const waiting = iter.next();
    stream.down = true;
    audio().advanceTo(0.5);
    audio().fireError();
    await vi.advanceTimersByTimeAsync(0);
    await client.pause();
    await vi.advanceTimersByTimeAsync(60_000);

    stream.down = false;
    await client.resume();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(audio().paused).toBe(false);
    expect(audio().currentTime).toBe(0.5);
    audio().advanceTo(1.0);
    expect((await waiting).value).toMatchObject({ code: 'boundary', mark: '1' });
  });

  test('reports the interrupted position while the stream is down', async () => {
    vi.useFakeTimers();
    await setup(par('p2', 100, 700));
    attachStream();

    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();
    const waiting = iter.next();
    audio().advanceTo(400);
    audio().fireError();
    await vi.advanceTimersByTimeAsync(0);

    expect(client.getChunkPosition()).toBe(300);
    expect(client.getChunkProgress()).toBe(0.5);

    await vi.advanceTimersByTimeAsync(1_500);
    audio().advanceTo(460);
    expect(client.getChunkPosition()).toBe(360);
    audio().advanceTo(700);
    expect((await waiting).value).toMatchObject({ code: 'end' });
  });

  test('each drop in a long clip gets its own retries once playback has moved on', async () => {
    vi.useFakeTimers();
    await setup(par('p2', 0, 3600));
    attachStream();

    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();
    const waiting = iter.next();
    for (let drop = 1; drop <= 6; drop++) {
      audio().advanceTo(drop * 300);
      audio().fireError();
      await vi.advanceTimersByTimeAsync(1_500);
      expect(audio().currentTime).toBe(drop * 300);
      expect(audio().paused).toBe(false);
    }
    audio().advanceTo(3600);
    expect((await waiting).value).toMatchObject({ code: 'end' });
  });

  test('stops retrying a stream that fails at the same spot each time', async () => {
    vi.useFakeTimers();
    await setup(par('p2', 0, 3600));
    const { resolveUrl } = attachStream();

    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();
    const failed = iter.next();
    for (const delay of [1_500, 3_000, 5_000, 0]) {
      audio().advanceTo(300);
      audio().fireError();
      await vi.advanceTimersByTimeAsync(delay);
    }
    expect((await failed).value).toMatchObject({ code: 'error' });
    expect(resolveUrl).toHaveBeenCalledTimes(4);
  });

  // iOS reports no error when the connection drops: its player waits for data
  // that never comes, also once the server is back.
  test('reloads a stream that stands still', async () => {
    vi.useFakeTimers();
    await setup();
    const { resolveUrl } = attachStream();

    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();
    const waiting = iter.next();
    audio().advanceTo(0.5);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(resolveUrl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3_000);

    expect(resolveUrl).toHaveBeenCalledTimes(2);
    expect(audio().currentTime).toBe(0.5);
    expect(audio().paused).toBe(false);
    audio().advanceTo(1.0);
    expect((await waiting).value).toMatchObject({ code: 'boundary', mark: '1' });
  });

  test('reloads a stream that stands still where the next line starts', async () => {
    vi.useFakeTimers();
    await setup();
    const { resolveUrl } = attachStream();

    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();
    const next = iter.next();
    audio().advanceTo(0.5);
    await vi.advanceTimersByTimeAsync(100);
    audio().advanceTo(1.0);
    expect((await next).value).toMatchObject({ code: 'boundary', mark: '1' });
    void iter.next();
    await vi.advanceTimersByTimeAsync(12_000);

    expect(resolveUrl).toHaveBeenCalledTimes(2);
    expect(audio().currentTime).toBe(1.0);
  });

  test('a reset while play() starts keeps the recording silent', async () => {
    vi.useFakeTimers();
    await setup();
    attachStream();
    const play = vi.spyOn(FakeAudio.prototype, 'play').mockImplementationOnce(async function (
      this: FakeAudio,
    ) {
      client.invalidatePlayback();
      this.paused = false;
    });

    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    const element = iter.next().then(() => audio());
    await vi.advanceTimersByTimeAsync(0);
    expect((await element).paused).toBe(true);
    play.mockRestore();
  });

  // The controller speaks again from the target when the client can't seek.
  test('leaves a scrub while the stream reloads to the controller', async () => {
    vi.useFakeTimers();
    await setup();
    attachStream();
    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();
    void iter.next();
    audio().advanceTo(0.5);
    audio().fireError();

    const seeked: boolean[] = [];
    const proto = FakeAudio.prototype as FakeAudio & { setRate?: () => Promise<void> };
    proto.setRate = async () => {
      seeked.push(await client.seekToChunkPosition(0.2));
    };
    await vi.advanceTimersByTimeAsync(1_500);
    delete proto.setRate;
    expect(seeked).toEqual([false]);
  });

  test('leaves a paused, a starting and a local recording that stand still alone', async () => {
    vi.useFakeTimers();
    await setup();
    const { resolveUrl } = attachStream();

    const starting = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await starting.next();
    void starting.next();
    await vi.advanceTimersByTimeAsync(60_000);
    audio().advanceTo(0.5);
    await client.pause();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(resolveUrl).toHaveBeenCalledTimes(1);

    await setup();
    const local = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await local.next();
    const settled = vi.fn();
    void local.next().then(settled);
    audio().advanceTo(0.5);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).not.toHaveBeenCalled();
  });

  // The native clock estimates the time between reads: it runs ahead on Play and
  // falls back once a read says nothing plays yet.
  test('waits for a slow stream whose clock ran ahead', async () => {
    vi.useFakeTimers();
    await setup();
    const { resolveUrl } = attachStream();

    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();
    void iter.next();
    audio().currentTime = 0.2;
    await vi.advanceTimersByTimeAsync(100);
    audio().currentTime = 0;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(resolveUrl).toHaveBeenCalledTimes(1);
  });

  test('waits for a stream that is slow to play on from a scrub', async () => {
    vi.useFakeTimers();
    await setup();
    const { resolveUrl } = attachStream();

    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();
    void iter.next();
    audio().advanceTo(0.2);
    await vi.advanceTimersByTimeAsync(100);
    await client.seekToChunkPosition(0.8);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(resolveUrl).toHaveBeenCalledTimes(1);
  });

  test('reloads a stream that stops right after it started', async () => {
    vi.useFakeTimers();
    await setup();
    const { resolveUrl } = attachStream();

    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();
    void iter.next();
    audio().advanceTo(0.2);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(resolveUrl).toHaveBeenCalledTimes(2);
  });

  test('waits for the next file when it is slow to start', async () => {
    vi.useFakeTimers();
    await setup(par('w1', 5, 6) + par('w2', 6, 7) + par('w3', 7, 8) + par('p2', 0, 4, 'ch2.mp3'));
    const { resolveUrl } = attachStream();

    const stop = new AbortController();
    await client.speak(section.ssmlForBlock(0)!, stop.signal).next();
    stop.abort();
    const iter = client.speak(section.ssmlForBlock(1)!, new AbortController().signal);
    await iter.next();
    void iter.next();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(resolveUrl.mock.calls).toEqual([['OEBPS/ch1.mp3'], ['OEBPS/ch2.mp3']]);
  });

  test('waits for the next track while it downloads', async () => {
    vi.useFakeTimers();
    await setup(par('p2', 0, 30));
    const loadTrack = vi.fn((path: string) =>
      path === '/tracks/t2'
        ? new Promise<Blob>(() => {})
        : Promise.resolve(new Blob([new Uint8Array(8)], { type: 'audio/mpeg' })),
    );
    client.attachSource({
      streaming: true,
      loadBlob: vi.fn(),
      resolveTracks: async () => [
        { url: '/tracks/t1', startOffset: 0, duration: 10 },
        { url: '/tracks/t2', startOffset: 10, duration: 20 },
      ],
      loadTrack,
    });

    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();
    void iter.next();
    audio().advanceTo(10);
    audio().fireEnded();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(loadTrack.mock.calls).toEqual([['/tracks/t1'], ['/tracks/t2']]);
  });

  // The iOS player takes the track before any of it has arrived.
  test('waits for the next track when it is slow to start', async () => {
    vi.useFakeTimers();
    await setup(par('p2', 0, 30));
    const resolveTracks = vi.fn(async () => [
      { url: 'https://stream.example/t1.m4a', startOffset: 0, duration: 10 },
      { url: 'https://stream.example/t2.m4a', startOffset: 10, duration: 20 },
    ]);
    client.attachSource({ streaming: true, loadBlob: vi.fn(), resolveTracks });

    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();
    void iter.next();
    audio().advanceTo(10);
    audio().fireEnded();
    audio().currentTime = 0;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(audio().src).toBe('https://stream.example/t2.m4a');
    expect(resolveTracks).toHaveBeenCalledTimes(1);

    audio().advanceTo(1);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(resolveTracks).toHaveBeenCalledTimes(2);
  });

  test('a stream that starts on its last try gets no new ones at the same spot', async () => {
    vi.useFakeTimers();
    await setup();
    const { resolveUrl } = attachStream({ failures: 3 });

    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    const first = iter.next();
    await vi.advanceTimersByTimeAsync(9_500);
    expect((await first).value).toMatchObject({ code: 'boundary', mark: '0' });

    const failed = iter.next();
    audio().fireError();
    await vi.advanceTimersByTimeAsync(9_500);
    expect(resolveUrl).toHaveBeenCalledTimes(4);
    expect((await failed).value).toMatchObject({ code: 'error' });
  });

  // The native player sends its resume once its session is up, which can be
  // after the pause.
  test('a pause while play() starts holds once it has started', async () => {
    vi.useFakeTimers();
    await setup();
    attachStream();
    const play = vi.spyOn(FakeAudio.prototype, 'play').mockImplementationOnce(async function (
      this: FakeAudio,
    ) {
      await client.pause();
      this.paused = false;
    });

    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    const first = iter.next();
    await vi.advanceTimersByTimeAsync(0);
    expect(audio().paused).toBe(true);

    await client.resume();
    expect((await first).value).toMatchObject({ code: 'boundary', mark: '0' });
    expect(audio().paused).toBe(false);
    play.mockRestore();
  });

  test('reports a local play() aborted by anything but a pause', async () => {
    await setup();
    const play = vi
      .spyOn(FakeAudio.prototype, 'play')
      .mockRejectedValueOnce(new DOMException('interrupted by a new load request', 'AbortError'));

    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    const first = await iter.next();
    play.mockRestore();
    expect(first.value).toMatchObject({ code: 'error' });
  });

  test('a pause while the reloaded stream buffers waits for Play', async () => {
    vi.useFakeTimers();
    await setup();
    attachStream();

    const iter = client.speak(section.ssmlForBlock(0)!, new AbortController().signal);
    await iter.next();
    const waiting = iter.next();
    audio().advanceTo(0.5);
    audio().fireError();

    // A browser rejects a play() still buffering with AbortError on pause().
    const play = vi.spyOn(FakeAudio.prototype, 'play').mockImplementationOnce(async () => {
      await client.pause();
      throw new DOMException('interrupted by a call to pause()', 'AbortError');
    });
    await vi.advanceTimersByTimeAsync(1_500);
    expect(play).toHaveBeenCalledTimes(1);
    expect(audio().paused).toBe(true);

    await client.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(play).toHaveBeenCalledTimes(2);
    play.mockRestore();
    audio().advanceTo(1.0);
    expect((await waiting).value).toMatchObject({ code: 'boundary', mark: '1' });
  });
});
