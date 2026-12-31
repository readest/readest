import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TTSClient } from '@/services/tts/TTSClient';
import type { FoliateView } from '@/types/view';
import type { CustomTTSService } from '@/types/customTTS';
import { FakeAudioContext } from './tts-fake-audio';
import { fakeSpeech } from './tts-fake-mp3';

// #10196: read aloud by a custom service that is sent a paragraph per request.
// Real controller, custom client, provider and foliate text; only the other
// engines, the network and the sound are fake.

const { fetchMock, cache } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  cache: new Map<string, unknown>(),
}));
vi.mock('@/services/ai/utils/httpFetch', () => ({ getAIFetch: () => fetchMock }));
vi.mock('@/utils/access', () => ({
  getSignedInToken: () => 'token',
  isCustomTTSAllowed: () => true,
}));
vi.mock('@/services/tts/providers/bookCacheStore', () => ({
  createBookTTSCacheStore: () => ({
    get: async (key: string) => cache.get(key) ?? null,
    put: async (key: string, audio: unknown) => void cache.set(key, audio),
    cachedKeys: async (keys: string[]) => new Set(keys.filter((key) => cache.has(key))),
    recordMarkKey: async () => {},
    recordMarkKeys: async () => {},
    registerSection: async () => {},
    onImported: () => {},
  }),
}));

const otherEngine = (name: string) =>
  ({
    name,
    initialized: false,
    init: async () => name === 'edge-tts',
    shutdown: async () => {},
    stop: async () => {},
    setPrimaryLang: () => {},
    setRate: async () => {},
    getAllVoices: async () => [],
    getVoices: async () => [],
    getGranularities: () => ['sentence'],
    getCapabilities: () => ({ mediaClock: true }),
    getVoiceId: () => '',
    getSpeakingLang: () => 'en',
  }) as unknown as TTSClient;

vi.mock('@/services/tts/WebSpeechClient', () => ({
  WebSpeechClient: vi.fn(function (this: object) {
    Object.assign(this, otherEngine('web-speech'));
  }),
}));
vi.mock('@/services/tts/EdgeTTSClient', () => ({
  DEFAULT_SENTENCE_GAP_SEC: 0.15,
  EdgeTTSClient: vi.fn(function (this: object) {
    Object.assign(this, otherEngine('edge-tts'));
  }),
}));
vi.mock('@/services/tts/NativeTTSClient', () => ({ NativeTTSClient: vi.fn() }));
vi.mock('foliate-js/overlayer.js', () => ({ Overlayer: { highlight: 'highlightFn' } }));

import { TTSController } from '@/services/tts/TTSController';

const FIRST = ['It rained all day. ', 'We stayed in. ', 'Then it stopped.'];
const SECOND = ['The road was wet. ', 'Nobody came.'];
const BODY = `<p>It <em>rained</em> all day. We stayed in. Then it stopped.</p><p>${SECOND.join('')}</p>`;

let body = BODY;
const parse = () =>
  new DOMParser().parseFromString(`<html lang="en"><body>${body}</body></html>`, 'text/html');

let service: CustomTTSService;
let controller: TTSController;
let view: FoliateView;

const requested = () =>
  fetchMock.mock.calls
    .filter(([, init]) => init?.body)
    .map(([, init]) => JSON.parse(init.body))
    .map(({ input, text }) => (input ?? text) as string);
const highlighted = () => view.tts!.getLastRange()?.toString();
// Requests for the paragraphs after the one being read go out as well.
const settled = async (text: string) => {
  await vi.waitFor(() => expect(highlighted()).toBe(text));
  await vi.waitFor(() => expect(requested().join('')).toContain(SECOND.at(-1)));
};

const openBook = async () => {
  const page = { doc: parse(), index: 0, overlayer: { add: vi.fn(), remove: vi.fn() } };
  view = {
    book: { sections: [{ createDocument: async () => parse() }] },
    renderer: { getContents: () => [page], primaryIndex: 0 },
    language: { isCJK: false, canonical: 'en' },
    getCFI: () => 'epubcfi(/6/2!/4/2)',
    resolveCFI: () => ({ anchor: (doc: Document) => doc.createRange() }),
    tts: null,
  } as unknown as FoliateView;
  controller = new TTSController(null, view, true);
  controller.setCustomTTSServices(() => [service]);
  await controller.init();
  await controller.initViewTTS(0);
  await controller.setLang('en');
  await controller.setVoice('svc:alloy', 'mul');
};

beforeEach(async () => {
  localStorage.clear();
  cache.clear();
  body = BODY;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.stubGlobal('AudioContext', FakeAudioContext);
  fetchMock.mockReset();
  // One second of sound each.
  fetchMock.mockImplementation(async () => new Response(new ArrayBuffer(24000)));
  service = {
    id: 'svc',
    name: 'Local voices',
    baseUrl: 'http://localhost:8880/v1',
    model: 'tts-1',
    voices: 'alloy',
    requestText: 'paragraph',
    addedAt: 1,
    updatedAt: 1,
  };
  await openBook();
});

afterEach(async () => {
  await controller.shutdown();
  vi.unstubAllGlobals();
});

const play = (from = view.tts!.start()!) => void controller.speak(from);

describe('a custom voice that is sent a paragraph per request and times no words', () => {
  it('requests, highlights and skips a paragraph at a time', async () => {
    play();
    await settled(FIRST.join(''));
    expect(requested()).toEqual([FIRST.join(''), SECOND.join('')]);

    await controller.forward(true);
    await vi.waitFor(() => expect(highlighted()).toBe(SECOND.join('')));
    await controller.backward(true);
    await vi.waitFor(() => expect(highlighted()).toBe(FIRST.join('')));
  });

  it('keeps a word whole that a change of language splits, and words apart', async () => {
    body = `<p>It <i lang="en-GB">rain</i>ed <i lang="en-GB">all</i> day. We stayed.</p><p>${SECOND.join('')}</p>`;
    await controller.shutdown();
    await openBook();
    play();
    await vi.waitFor(() => expect(requested()).toContain(SECOND.join('')));
    expect(requested()[0]).toBe('It rained all day. We stayed.');
  });

  it('names a new lyric sheet when its lines become paragraphs', async () => {
    const bySentence = (await controller.getLyrics())!;
    expect(bySentence.lines).toHaveLength(5);
    play();
    await settled(FIRST.join(''));
    const byParagraph = (await controller.getLyrics())!;
    expect(byParagraph.lines).toHaveLength(2);
    expect(byParagraph.sheet).not.toBe(bySentence.sheet);
  });

  it('tells how far into the paragraph it is, so that the page can follow', async () => {
    play();
    await settled(FIRST.join(''));
    const { sources } = FakeAudioContext.instances.at(-1)!;
    const context = FakeAudioContext.instances.at(-1)!;
    context.currentTime = sources.at(-1)!.startedAt! + 0.25;
    expect(controller.getSentenceProgress()).toBeCloseTo(0.25);
  });

  it('reads on from the paragraph a reader starts in the middle of', async () => {
    const text = view.renderer.getContents()[0]!.doc!.querySelector('p')!.lastChild!;
    const at = text.textContent!.indexOf('Then');
    const start = text.ownerDocument!.createRange();
    start.setStart(text, at);
    start.setEnd(text, at + 4);
    play(controller.startFromRange(start)!);
    await settled(FIRST.join(''));
    expect(requested()[0]).toBe(FIRST.join(''));
  });

  it('lists the paragraphs of a chapter for the timeline and for a download', async () => {
    play();
    await settled(FIRST.join(''));
    expect((await controller.ensureTimeline())!.length).toBe(2);
    await controller.stop();
    fetchMock.mockClear();
    cache.clear();

    const warm = vi.spyOn(controller.ttsCustomClient, 'warmSentence').mockResolvedValue(true);
    await controller.getTTSDownloader()!.download([0]);
    expect(
      warm.mock.calls.map(([, ordinal, parts]) => [ordinal, parts.map((p) => p.text)]),
    ).toEqual([
      [0, [FIRST.join('')]],
      [1, [SECOND.join('')]],
    ]);
  });

  it('goes by sentence once a paragraph is refused whose sentences can’t be joined', async () => {
    // Neither WAV nor MP3, from a service that takes 20 characters.
    service = { ...service, updatedAt: 2 };
    fetchMock.mockImplementation(async (_url: string, init: { body: string }) =>
      JSON.parse(init.body).input.length > 20
        ? new Response('too long', { status: 400 })
        : new Response(new ArrayBuffer(24000)),
    );
    play();
    await settled(FIRST[0]!);
    // The first sentence shows the format. No other paragraph goes out.
    expect(requested().slice(0, 2)).toEqual([FIRST.join(''), FIRST[0]]);
    expect(requested().slice(2).sort()).toEqual([...FIRST, ...SECOND].sort());
    expect((await controller.ensureTimeline())!.length).toBe(5);
  });

  it('goes by sentence again once the service is set back, and plays no paragraph for one', async () => {
    play();
    await settled(FIRST.join(''));
    await controller.stop();
    fetchMock.mockClear();

    service = { ...service, requestText: 'sentence' };
    play(view.tts!.resume()!);
    await settled(FIRST[0]!);
    expect(requested()).toEqual([...FIRST, ...SECOND]);
  });
});

describe('a custom voice that is sent a paragraph per request and times its words', () => {
  beforeEach(() => {
    service = { ...service, baseUrl: 'https://api.fish.audio/v1' };
    fetchMock.mockImplementation(async (_url: string, init: { body: string }) => {
      const { audio, words } = fakeSpeech(JSON.parse(init.body).text);
      const audio_base64 = btoa(String.fromCharCode(...audio));
      return new Response(
        `data: ${JSON.stringify({ audio_base64, alignment: { segments: words } })}\n\n`,
      );
    });
  });

  it('requests a paragraph at a time, and highlights and skips by sentence', async () => {
    play();
    await settled(FIRST[0]!);
    expect(requested()).toEqual([FIRST.join(''), SECOND.join('')]);
    expect((await controller.ensureTimeline())!.length).toBe(5);

    await controller.forward(true);
    await vi.waitFor(() => expect(highlighted()).toBe(FIRST[1]));
    await controller.forward(true);
    await vi.waitFor(() => expect(highlighted()).toBe(FIRST[2]));
    await controller.forward(true);
    await vi.waitFor(() => expect(highlighted()).toBe(SECOND[0]));
    expect(requested()).toEqual([FIRST.join(''), SECOND.join('')]);
  });

  it('keeps the audio of both apart when the service is set back while it reads', async () => {
    const answer = fetchMock.getMockImplementation()!;
    let arrive = () => {};
    const arrived = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    fetchMock.mockImplementation(async (url: string, init: { body: string }) => {
      if (init.body.includes(SECOND[0]!)) await arrived;
      return answer(url, init);
    });
    play();
    await settled(FIRST[0]!);
    // The second paragraph is on its way, all of its sentences wanted.
    service = { ...service, requestText: 'sentence' };
    arrive();
    await vi.waitFor(() => expect(cache.size).toBe(5));
    expect(requested()).toEqual([FIRST.join(''), SECOND.join('')]);
    await controller.stop();
    fetchMock.mockClear();

    // None of them is taken for a sentence read alone.
    play();
    await vi.waitFor(() => expect(requested()).toEqual([...FIRST, ...SECOND]));
  });

  it('plays the sentence read alone once set back, not the one prepared before', async () => {
    play();
    await settled(FIRST[0]!);
    await vi.waitFor(() => expect(cache.size).toBe(5));
    const { sources } = FakeAudioContext.instances.at(-1)!;
    const played = sources.length;
    service = { ...service, requestText: 'sentence' };
    await controller.forward();
    await vi.waitFor(() => expect(sources.length).toBeGreaterThan(played));
    // Cut from its paragraph, it is a little shorter.
    expect(sources[played]!.buffer!.length).toBe(fakeSpeech(SECOND[0]!).audio.length);
  });

  it('downloads a chapter with a request per paragraph', async () => {
    await controller.getTTSDownloader()!.download([0]);
    expect(requested()).toEqual([FIRST.join(''), SECOND.join('')]);
    // Each sentence is kept by itself.
    expect(cache.size).toBe(5);
  });

  it('downloads by paragraph a chapter that is there by sentence, and only once', async () => {
    service = { ...service, requestText: 'sentence' };
    await controller.getTTSDownloader()!.download([0]);
    expect(requested()).toEqual([...FIRST, ...SECOND]);

    service = { ...service, requestText: 'paragraph' };
    fetchMock.mockClear();
    const { completed } = await controller.getTTSDownloader()!.download([0]);
    expect(requested()).toEqual([FIRST.join(''), SECOND.join('')]);
    expect(completed).toEqual([0]);

    fetchMock.mockClear();
    await controller.getTTSDownloader()!.download([0]);
    expect(requested()).toEqual([]);
  });
});

describe('custom inter-paragraph pause on a custom TTS service', () => {
  const finishParagraph = async (ctx: FakeAudioContext, expectedSources: number) => {
    for (let i = 0; i < 30; i++) {
      if (ctx.sources.length >= expectedSources) break;
      const pending = ctx.sources.filter((s) => !s.endedFired && !s.stopped);
      if (pending.length) {
        await ctx.advanceTo(Math.max(ctx.currentTime, ...pending.map((s) => s.endTime)));
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    await vi.waitFor(() => expect(ctx.sources.length).toBeGreaterThanOrEqual(expectedSources));
  };

  it('schedules the service pause between paragraphs, both by paragraph and by sentence', async () => {
    service = { ...service, requestText: 'paragraph', paragraphPauseMs: 900 };
    const before = FakeAudioContext.instances.at(-1)?.sources.length ?? 0;
    play();
    await settled(FIRST.join(''));
    const ctx = FakeAudioContext.instances.at(-1)!;
    const firstEnd = ctx.sources[before]!.endTime;
    await finishParagraph(ctx, before + 2);
    expect(ctx.sources[before + 1]!.startedAt! - firstEnd).toBeCloseTo(0.9, 2);
    await controller.stop();

    service = { ...service, requestText: 'sentence', paragraphPauseMs: 750 };
    const startCount = ctx.sources.length;
    play(view.tts!.start()!);
    await settled(FIRST[0]!);
    // All 3 sentences of the first paragraph, then the first sentence of the second.
    await finishParagraph(ctx, startCount + 4);
    const para1End = ctx.sources[startCount + 2]!.endTime;
    const para2Start = ctx.sources[startCount + 3]!.startedAt!;
    expect(para2Start - para1End).toBeCloseTo(0.75, 2);
  });

  it('supports an explicit 0 ms pause and falls back to the default when unset', async () => {
    service = { ...service, paragraphPauseMs: 0 };
    const before = FakeAudioContext.instances.at(-1)?.sources.length ?? 0;
    play();
    await settled(FIRST.join(''));
    const ctx = FakeAudioContext.instances.at(-1)!;
    const firstEnd = ctx.sources[before]!.endTime;
    await finishParagraph(ctx, before + 2);
    // Scheduled at carryOver + 0 (at most SCHEDULE_SAFETY_SEC = 0.03s ahead of now).
    expect(ctx.sources[before + 1]!.startedAt! - firstEnd).toBeGreaterThanOrEqual(0);
    expect(ctx.sources[before + 1]!.startedAt! - firstEnd).toBeLessThanOrEqual(0.05);
    expect(controller.ttsCustomClient.getParagraphGapSec()).toBe(0);
    await controller.stop();

    service = { ...service, paragraphPauseMs: undefined };
    const startCount = ctx.sources.length;
    play(view.tts!.start()!);
    await settled(FIRST.join(''));
    const p1End = ctx.sources[startCount]!.endTime;
    await finishParagraph(ctx, startCount + 2);
    expect(ctx.sources[startCount + 1]!.startedAt! - p1End).toBeCloseTo(0.3, 2);
    expect(controller.ttsCustomClient.getParagraphGapSec()).toBe(0.3);
  });

  it('scales the custom pause with playback rate and applies edits live without refetching', async () => {
    body = `<p>First paragraph.</p><p>Second paragraph.</p><p>Third paragraph.</p>`;
    await controller.shutdown();
    service = { ...service, paragraphPauseMs: 900 };
    await openBook();
    await controller.setRate(1.5);
    const before = FakeAudioContext.instances.at(-1)?.sources.length ?? 0;
    // Warm all three paragraphs into cache.
    play();
    await vi.waitFor(() => expect(cache.size).toBe(3));
    const ctx = FakeAudioContext.instances.at(-1)!;
    const requestsBeforeEdit = fetchMock.mock.calls.length;

    // 900ms at 1.5x -> scaleGapForRate(0.9, 1.5) = 0.71s.
    const firstEnd = ctx.sources[before]!.endTime;
    await finishParagraph(ctx, before + 2);
    expect(ctx.sources[before + 1]!.startedAt! - firstEnd).toBeCloseTo(0.71, 2);
    expect(controller.ttsCustomClient.getParagraphGapSec()).toBe(0.71);

    // Edit the pause live before paragraph 2 finishes: paragraph 3 uses it immediately
    // with zero additional synthesis requests.
    service = { ...service, paragraphPauseMs: 1000 };
    const secondEnd = ctx.sources[before + 1]!.endTime;
    await finishParagraph(ctx, before + 3);
    // 1000ms at 1.5x -> scaleGapForRate(1.0, 1.5) = 0.78s.
    expect(ctx.sources[before + 2]!.startedAt! - secondEnd).toBeCloseTo(0.78, 2);
    expect(controller.ttsCustomClient.getParagraphGapSec()).toBe(0.78);
    expect(fetchMock.mock.calls.length).toBe(requestsBeforeEdit);
  });

  it('honors the service pause across a chapter/section boundary', async () => {
    const sections = [
      {
        createDocument: async () =>
          new DOMParser().parseFromString(
            '<html lang="en"><body><p>End of chapter one.</p></body></html>',
            'text/html',
          ),
      },
      {
        createDocument: async () =>
          new DOMParser().parseFromString(
            '<html lang="en"><body><p>Start of chapter two.</p></body></html>',
            'text/html',
          ),
      },
    ];
    await controller.shutdown();
    service = { ...service, paragraphPauseMs: 1000 };
    const page0 = {
      doc: await sections[0]!.createDocument(),
      index: 0,
      overlayer: { add: vi.fn(), remove: vi.fn() },
    };
    view = {
      book: { sections },
      renderer: { getContents: () => [page0], primaryIndex: 0 },
      language: { isCJK: false, canonical: 'en' },
      getCFI: () => 'epubcfi(/6/2!/4/2)',
      resolveCFI: () => ({ anchor: (doc: Document) => doc.createRange() }),
      tts: null,
    } as unknown as FoliateView;
    controller = new TTSController(null, view, true);
    controller.setCustomTTSServices(() => [service]);
    await controller.init();
    await controller.initViewTTS(0);
    await controller.setLang('en');
    await controller.setVoice('svc:alloy', 'mul');

    const before = FakeAudioContext.instances.at(-1)?.sources.length ?? 0;
    play();
    await vi.waitFor(() => expect(highlighted()).toBe('End of chapter one.'));
    const ctx = FakeAudioContext.instances.at(-1)!;
    const ch1End = ctx.sources[before]!.endTime;
    await finishParagraph(ctx, before + 2);
    expect(ctx.sources[before + 1]!.startedAt! - ch1End).toBeCloseTo(1.0, 2);
  });
});
