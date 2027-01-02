// @vitest-environment node
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import type { TTSMessageEvent } from '@/services/tts/TTSClient';
import type { TTSController } from '@/services/tts/TTSController';
import { FakeAudioContext } from './tts-fake-audio';

// Mock control shared with the hoisted module mock.
type MockAudioData = {
  data: ArrayBuffer;
  boundaries: Array<{ offset: number; duration: number; text: string }>;
};
let createAudioDataBehavior: (payloadText: string) => Promise<MockAudioData>;
let parsedMarks: Array<{ name: string; text: string; language: string }> = [];

vi.mock('@/libs/edgeTTS', () => {
  const voices = [{ id: 'en-US-AriaNeural', name: 'Aria', lang: 'en-US' }];
  return {
    EdgeSpeechTTS: class MockEdgeSpeechTTS {
      static voices = voices;
      create = vi.fn().mockResolvedValue(undefined);
      createAudioData = vi
        .fn()
        .mockImplementation((payload: { text: string }) => createAudioDataBehavior(payload.text));
    },
    EDGE_TTS_PROTOCOL: 'wss',
  };
});

vi.mock('@/utils/ssml', () => ({
  parseSSMLMarks: vi.fn(() => ({ marks: parsedMarks })),
}));

vi.mock('@/utils/misc', () => ({
  getUserLocale: vi.fn((lang: string) => (lang === 'en' ? 'en-US' : lang)),
  // Pins the WebAudioPlayer path: iOS Tauri selects the native playout.
  getOSPlatform: vi.fn(() => 'macos'),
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

const consoleSpy = {
  warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
  log: vi.spyOn(console, 'log').mockImplementation(() => {}),
};
void consoleSpy;

// One second of fake audio bytes: the fake decoder maps 1 byte -> 1 sample at
// 24kHz, and all-zero samples make findSpeechBounds keep the full range.
const audioOf = (seconds: number): MockAudioData => ({
  data: new ArrayBuffer(Math.round(seconds * 24000)),
  boundaries: [],
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

let rafCallbacks: Map<number, FrameRequestCallback>;
let rafId = 0;
const runRaf = () => {
  const cbs = [...rafCallbacks.values()];
  rafCallbacks.clear();
  for (const cb of cbs) cb(0);
};

interface MockController {
  dispatchSpeakMark: ReturnType<typeof vi.fn>;
  prepareSpeakWords: ReturnType<typeof vi.fn>;
  dispatchSpeakWord: ReturnType<typeof vi.fn>;
  stopsAfterSentence?: ReturnType<typeof vi.fn>;
}

type EdgeClientClass = typeof import('@/services/tts/EdgeTTSClient').EdgeTTSClient;

describe('EdgeTTSClient Web Audio playback', () => {
  let EdgeTTSClient: EdgeClientClass;
  let controller: MockController;

  beforeEach(async () => {
    vi.resetModules();
    FakeAudioContext.instances = [];
    rafCallbacks = new Map();
    vi.stubGlobal('AudioContext', FakeAudioContext);
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafCallbacks.set(++rafId, cb);
      return rafId;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => {
      rafCallbacks.delete(id);
    });
    createAudioDataBehavior = async () => audioOf(1);
    parsedMarks = [
      { name: '0', text: 'First sentence.', language: 'en' },
      { name: '1', text: 'Second sentence.', language: 'en' },
    ];
    controller = {
      dispatchSpeakMark: vi.fn(),
      prepareSpeakWords: vi.fn(),
      dispatchSpeakWord: vi.fn(),
    };
    ({ EdgeTTSClient } = await import('@/services/tts/EdgeTTSClient'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const startClient = async () => {
    const client = new EdgeTTSClient(controller as unknown as TTSController);
    await client.init();
    return client;
  };

  const collectSpeak = (client: InstanceType<EdgeClientClass>, signal: AbortSignal) => {
    const events: TTSMessageEvent[] = [];
    const done = (async () => {
      for await (const event of client.speak('<ssml/>', signal)) {
        events.push(event);
      }
    })();
    return { events, done };
  };

  const ctx = () => FakeAudioContext.instances[0]!;

  test('plays marks gaplessly: boundary per audible chunk, one final end', async () => {
    const client = await startClient();
    const { events, done } = collectSpeak(client, new AbortController().signal);
    await flush();
    await flush();

    // Both chunks scheduled ahead, but only chunk 0 is audible: exactly one
    // mark dispatched so foliate's cursor tracks the voice, not the fetcher.
    expect(ctx().sources.length).toBe(2);
    expect(controller.dispatchSpeakMark).toHaveBeenCalledTimes(1);
    expect(events.filter((e) => e.code === 'boundary')).toHaveLength(1);

    await ctx().advanceTo(1.1); // chunk 0 ends (starts at 0.03, 1s long)
    await flush();
    expect(controller.dispatchSpeakMark).toHaveBeenCalledTimes(2);

    await ctx().advanceTo(3); // chunk 1 ends
    await done;
    expect(events.map((e) => e.code)).toEqual(['boundary', 'boundary', 'end']);
    expect(events[0]!.mark).toBe('0');
    expect(events[1]!.mark).toBe('1');
  });

  test('chunks are scheduled with a rate-scaled gap and no element restarts', async () => {
    const client = await startClient();
    await client.setRate(1); // default gap, unscaled at 1.0x
    const { done } = collectSpeak(client, new AbortController().signal);
    await flush();
    await flush();
    const [first, second] = ctx().sources;
    expect(second!.startedAt! - first!.endTime).toBeCloseTo(0.15, 5);
    await ctx().advanceTo(5);
    await done;
  });

  test('a question is followed by a longer pause than a period', async () => {
    parsedMarks = [
      { name: '0', text: 'Who is there?', language: 'en' },
      { name: '1', text: 'Nobody answered.', language: 'en' },
    ];
    const client = await startClient();
    await client.setRate(1); // default gap 0.15s, doubled after the question
    const { done } = collectSpeak(client, new AbortController().signal);
    await flush();
    await flush();
    const [first, second] = ctx().sources;
    expect(second!.startedAt! - first!.endTime).toBeCloseTo(0.3, 5);
    await ctx().advanceTo(5);
    await done;
  });

  test('the gap it is given is scheduled as-is at a faster rate', async () => {
    const client = await startClient();
    await client.setRate(2);
    // The gap arrives already scaled for 2x (see scaleGapForRate). Scaling it
    // again here left 0.05s between sentences and ran them together (#5750).
    client.setSentenceGap(0.1);
    const { done } = collectSpeak(client, new AbortController().signal);
    await flush();
    await flush();
    const [first, second] = ctx().sources;
    expect(second!.startedAt! - first!.endTime).toBeCloseTo(0.1, 5);
    await ctx().advanceTo(5);
    await done;
  });

  test('the next paragraph starts a pause after the last one, not after its synthesis', async () => {
    // One speak() is one paragraph. The pause between them belongs on the
    // audio clock, so a slow synthesis eats into it instead of adding to it —
    // that is what made paragraph pauses swing with the network (#5750).
    parsedMarks = [{ name: '0', text: 'Only sentence.', language: 'en' }];
    const client = await startClient();
    await client.setRate(1);
    client.setParagraphGap(0.3);

    const { done } = collectSpeak(client, new AbortController().signal);
    await flush();
    await flush();
    const first = ctx().sources[0]!;
    await ctx().advanceTo(1.03); // starts at 0.03, 1s long
    await done;

    const { done: nextDone } = collectSpeak(client, new AbortController().signal);
    await flush();
    await flush();
    const second = ctx().sources[1]!;
    expect(second.startedAt! - first.endTime).toBeCloseTo(0.3, 5);

    await ctx().advanceTo(5);
    await nextDone;
  });

  test('setSentenceGap before speaking changes the observed gap', async () => {
    const client = await startClient();
    await client.setRate(1);
    client.setSentenceGap(0.4); // gap = 0.4 / 1
    const { done } = collectSpeak(client, new AbortController().signal);
    await flush();
    await flush();
    const [first, second] = ctx().sources;
    expect(second!.startedAt! - first!.endTime).toBeCloseTo(0.4, 5);
    await ctx().advanceTo(5);
    await done;
  });

  test('setSentenceGap mid-session affects the next scheduled gap', async () => {
    parsedMarks = [
      { name: '0', text: 'First sentence.', language: 'en' },
      { name: '1', text: 'Second sentence.', language: 'en' },
      { name: '2', text: 'Third sentence.', language: 'en' },
      { name: '3', text: 'Fourth sentence.', language: 'en' },
    ];
    const client = await startClient();
    await client.setRate(1);
    const { done } = collectSpeak(client, new AbortController().signal);
    // Initial scheduling of chunks
    await flush();
    await flush();
    let sources = ctx().sources;
    const [first, second] = sources;
    expect(second!.startedAt! - first!.endTime).toBeCloseTo(0.15, 5);

    // Change gap mid-session
    client.setSentenceGap(0.3);

    // Advance playback to trigger chunk 0's onended and free scheduling capacity
    // for chunk 2 to be scheduled. Then advance more to free chunk 1 so chunk 3 is scheduled.
    await ctx().advanceTo(1.1);
    await flush();

    // Chunk 2 should now be scheduled with the old gap (from chunk 1's timing)
    sources = ctx().sources;
    expect(sources.length).toBeGreaterThanOrEqual(3);

    // Advance further to free chunk 2, allowing chunk 3 to be scheduled with the new gap
    await ctx().advanceTo(3.4);
    await flush();

    sources = ctx().sources;
    expect(sources.length).toBeGreaterThanOrEqual(4);

    // Chunk 2 is the first chunk scheduled after setSentenceGap, so the gap
    // preceding chunk 3 (chunk 2's schedule-time gap) reflects the new value.
    const [, , thirdChunk, fourthChunk] = sources;
    expect(fourthChunk!.startedAt! - thirdChunk!.endTime).toBeCloseTo(0.3, 5);

    await ctx().advanceTo(5);
    await done;
  });

  test('word tracking follows the audio clock and survives pause/resume', async () => {
    createAudioDataBehavior = async () => ({
      data: new ArrayBuffer(48000), // 2s
      boundaries: [
        { offset: 1_000_000, duration: 4_000_000, text: 'Hello' }, // 0.1s
        { offset: 6_000_000, duration: 4_000_000, text: 'brave' }, // 0.6s
        { offset: 11_000_000, duration: 4_000_000, text: 'world' }, // 1.1s
      ],
    });
    parsedMarks = [{ name: '0', text: 'Hello brave world', language: 'en' }];
    const client = await startClient();
    const { done } = collectSpeak(client, new AbortController().signal);
    await flush();
    await flush();

    expect(controller.prepareSpeakWords).toHaveBeenCalledWith(['Hello', 'brave', 'world']);
    ctx().currentTime = 0.03 + 0.15;
    runRaf();
    expect(controller.dispatchSpeakWord).toHaveBeenLastCalledWith(0);

    await client.pause();
    expect(ctx().state).toBe('suspended');
    await client.resume();
    expect(ctx().state).toBe('running');

    ctx().currentTime = 0.03 + 0.7;
    runRaf();
    expect(controller.dispatchSpeakWord).toHaveBeenLastCalledWith(1);

    // Same index is not re-dispatched.
    const calls = controller.dispatchSpeakWord.mock.calls.length;
    runRaf();
    expect(controller.dispatchSpeakWord.mock.calls.length).toBe(calls);
    // Nor is the word before, when the clock dips.
    ctx().currentTime -= 0.2;
    runRaf();
    expect(controller.dispatchSpeakWord.mock.calls.length).toBe(calls);

    await ctx().advanceTo(5);
    await done;
  });

  // Android's speakers can trail the audio clock by 0.3 s.
  describe('while the speakers trail the audio clock', () => {
    const LATENCY = 0.3;
    const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
    const lastMark = () => controller.dispatchSpeakMark.mock.lastCall?.[0].name;
    const start = async (client: InstanceType<EdgeClientClass>) => {
      const spoken = collectSpeak(client, new AbortController().signal);
      await wait();
      ctx().outputLatency = LATENCY;
      return spoken;
    };

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
      controller.stopsAfterSentence = vi.fn(() => false);
    });

    test('the highlight moves on once the sentence has been heard', async () => {
      const client = await startClient();
      await start(client);
      const [first, second] = ctx().sources;
      await ctx().advanceTo(first!.endTime);
      await wait(LATENCY * 1000 - 10);
      expect(lastMark()).toBe('0');
      await wait(10);
      expect(lastMark()).toBe('1');
      expect(second!.startedAt! - first!.endTime).toBeCloseTo(0.15, 5);
    });

    test('playback that stops after the sentence hears of its end at once', async () => {
      controller.stopsAfterSentence!.mockReturnValue(true);
      const { events } = await start(await startClient());
      await ctx().advanceTo(ctx().sources[0]!.endTime);
      await wait();
      expect(events.at(-1)).toMatchObject({ code: 'boundary', mark: '1' });
    });

    test('the last words of a paragraph light while the next one is scheduled', async () => {
      createAudioDataBehavior = async () => ({
        ...audioOf(1),
        boundaries: [
          { offset: 0, duration: 7_000_000, text: 'by' },
          { offset: 8_000_000, duration: 2_000_000, text: 'her' },
        ],
      });
      parsedMarks = [{ name: 'a', text: 'by her', language: 'en' }];
      const client = await startClient();
      const { done } = await start(client);
      const end = ctx().sources[0]!.endTime;
      await ctx().advanceTo(end);
      runRaf();
      await done;
      expect(controller.dispatchSpeakWord).toHaveBeenLastCalledWith(0);
      expect(client.getUnheardMs()).toBeCloseTo(LATENCY * 1000, 0);
      expect(client.getChunkPosition()).toBeCloseTo(1 - LATENCY, 5);

      parsedMarks = [{ name: 'b', text: 'by her', language: 'en' }];
      await client.stop(true);
      await start(client);
      expect(ctx().sources[1]!.startedAt! - end).toBeCloseTo(0.3, 5);
      expect(lastMark()).toBe('a');
      ctx().currentTime = end + 0.2;
      runRaf();
      expect(controller.dispatchSpeakWord).toHaveBeenLastCalledWith(1);
      expect(client.getChunkPosition()).toBeCloseTo(1 - LATENCY + 0.2, 5);
      await wait(LATENCY * 1000);
      expect(lastMark()).toBe('b');
    });

    test('a sentence shorter than the delay is still marked before the paragraph ends', async () => {
      createAudioDataBehavior = async (text) => audioOf(text.startsWith('Second') ? 0.1 : 1);
      const { events, done } = await start(await startClient());
      await ctx().advanceTo(ctx().sources[1]!.endTime);
      await done;
      expect(events.map((e) => e.mark ?? e.code)).toEqual(['0', '1', 'end']);
    });

    test('a sentence shorter than the delay is marked no sooner than the others', async () => {
      parsedMarks = ['One.', 'Yes.', 'Three.'].map((text, i) => ({
        name: String(i),
        text,
        language: 'en',
      }));
      createAudioDataBehavior = async (text) => audioOf(text === 'Yes.' ? 0.1 : 1);
      await start(await startClient());
      const [one, yes] = ctx().sources;
      await ctx().advanceTo(one!.endTime);
      // The clock is at the end of "Yes." while the speakers still play "One.".
      await wait(250);
      await ctx().advanceTo(yes!.endTime);
      await wait();
      expect(lastMark()).toBe('0');
      await wait(50);
      expect(lastMark()).toBe('1');
      await wait(249);
      expect(lastMark()).toBe('1');
      await wait(1);
      expect(lastMark()).toBe('2');
    });

    test('the place in a short paragraph is its own, not the last one', async () => {
      parsedMarks = [{ name: 'a', text: 'Long.', language: 'en' }];
      createAudioDataBehavior = async (text) => audioOf(text === 'Yes.' ? 0.1 : 1);
      const client = await startClient();
      const first = await start(client);
      ctx().outputLatency = 0.5;
      await ctx().advanceTo(ctx().sources[0]!.endTime);
      await first.done;
      expect(client.getChunkPosition()).toBeCloseTo(0.5, 5);

      parsedMarks = [{ name: 'b', text: 'Yes.', language: 'en' }];
      await client.stop(true);
      const second = collectSpeak(client, new AbortController().signal);
      await wait(400);
      await ctx().advanceTo(ctx().sources[1]!.endTime);
      await second.done;
      expect(client.getChunkPosition()).toBeLessThanOrEqual(0.1);
    });

    test('a paragraph without audio does not end the last words of the one before', async () => {
      createAudioDataBehavior = async (text) => {
        if (text === 'Silent.') throw new Error('No audio data received.');
        return {
          ...audioOf(1),
          boundaries: [
            { offset: 0, duration: 7_000_000, text: 'by' },
            { offset: 8_000_000, duration: 2_000_000, text: 'her' },
          ],
        };
      };
      parsedMarks = [{ name: 'a', text: 'by her', language: 'en' }];
      const client = await startClient();
      const first = await start(client);
      const end = ctx().sources[0]!.endTime;
      await ctx().advanceTo(end);
      await first.done;

      parsedMarks = [{ name: 'b', text: 'Silent.', language: 'en' }];
      await client.stop(true);
      await (await start(client)).done;
      ctx().currentTime = end + 0.2;
      runRaf();
      expect(controller.dispatchSpeakWord).toHaveBeenLastCalledWith(1);
    });

    test('a paragraph without audio leaves nothing to be heard', async () => {
      const client = await startClient();
      const first = await start(client);
      await ctx().advanceTo(ctx().sources[1]!.endTime);
      await first.done;
      await wait(LATENCY * 1000);
      expect(client.getUnheardMs()).toBe(0);

      createAudioDataBehavior = async () => {
        throw new Error('No audio data received.');
      };
      parsedMarks = [{ name: 'c', text: 'Silent.', language: 'en' }];
      await client.stop(true);
      await (await start(client)).done;
      expect(client.getUnheardMs()).toBe(0);
    });

    test('Stop ends the word highlight at once', async () => {
      const client = await startClient();
      const { done } = await start(client);
      await ctx().advanceTo(ctx().sources[1]!.endTime);
      await done;
      await client.stop();
      expect(client.getUnheardMs()).toBe(0);
      expect(rafCallbacks.size).toBe(0);
    });
  });

  test('tells the controller whether the audio of a sentence has words', async () => {
    createAudioDataBehavior = async (text) => ({
      ...audioOf(1),
      boundaries: text.startsWith('First')
        ? [{ offset: 1_000_000, duration: 4_000_000, text: 'First' }]
        : [],
    });
    const client = await startClient();
    const { done } = collectSpeak(client, new AbortController().signal);
    await flush();
    await flush();
    await ctx().advanceTo(5);
    await done;

    const calls = controller.dispatchSpeakMark.mock.calls;
    expect(calls.map(([mark, , hasWords]) => [mark.name, hasWords])).toEqual([
      ['0', true],
      ['1', false],
    ]);
  });

  test('abort mid-stream yields Aborted and stops all sources', async () => {
    const client = await startClient();
    const abortController = new AbortController();
    const { events, done } = collectSpeak(client, abortController.signal);
    await flush();
    await flush();
    abortController.abort();
    await done;
    expect(events.at(-1)).toMatchObject({ code: 'error', message: 'Aborted' });
    expect(ctx().sources.every((s) => s.stopped)).toBe(true);
  });

  test('a no-audio mark is skipped and the session continues', async () => {
    createAudioDataBehavior = async (text: string) => {
      if (text === 'First sentence.') throw new Error('No audio data received.');
      return audioOf(1);
    };
    const client = await startClient();
    const { events, done } = collectSpeak(client, new AbortController().signal);
    await flush();
    await flush();
    await ctx().advanceTo(5);
    await done;
    const codes = events.map((e) => e.code);
    expect(codes.filter((c) => c === 'boundary')).toHaveLength(1);
    expect(codes.at(-1)).toBe('end');
  });

  test('a decode failure is treated like no-audio: warn, skip, continue', async () => {
    // The context exists once the scheduler's first fetch runs (ensureContext
    // precedes it), so the first fetch installs a decoder that fails exactly
    // once — the first mark's decode dies, the second succeeds.
    let installed = false;
    createAudioDataBehavior = async () => {
      if (!installed) {
        installed = true;
        const context = FakeAudioContext.instances[0]!;
        const original = context.decodeImpl;
        let failed = false;
        context.decodeImpl = async (data) => {
          if (!failed) {
            failed = true;
            throw new Error('bad mp3');
          }
          return original(data);
        };
      }
      return audioOf(1);
    };
    const client = await startClient();
    const { events, done } = collectSpeak(client, new AbortController().signal);
    await flush();
    await flush();
    await ctx().advanceTo(10);
    await done;
    const codes = events.map((e) => e.code);
    expect(codes.filter((c) => c === 'boundary')).toHaveLength(1); // only mark 1 played
    expect(codes.at(-1)).toBe('end');
  });

  test('all marks failing still ends the session with end (no wedge)', async () => {
    createAudioDataBehavior = async () => {
      throw new Error('No audio data received.');
    };
    const client = await startClient();
    const { events, done } = collectSpeak(client, new AbortController().signal);
    await done; // zero chunks scheduled; session-end fires synchronously
    const codes = events.map((e) => e.code);
    expect(codes.at(-1)).toBe('end');
    expect(codes).not.toContain('boundary');
  });

  test('reads on past any number of sentences Edge has no audio for', async () => {
    parsedMarks = Array.from({ length: 6 }, (_, i) => ({
      name: String(i),
      text: `Sentence ${i}.`,
      language: 'en',
    }));
    createAudioDataBehavior = async () => {
      throw new Error('No audio data received.');
    };
    const client = await startClient();
    const { events, done } = collectSpeak(client, new AbortController().signal);
    await done;
    expect(events.map(({ mark }) => mark)).toEqual(['0', '1', '2', '3', '4', '5', undefined]);
    expect(events.at(-1)!.code).toBe('end');
  });

  test('a sustained run of hard fetch errors terminates the session (bounded skip)', async () => {
    // A non-permanent (network) error skips the sentence so cached neighbours
    // can still play — a cached chapter whose heading is uncached must not stop
    // on the heading. But a RUN of consecutive unreachable sentences, with no
    // cached hit to reset the budget, stops instead of skipping to the end of
    // the book. Enough failing marks to exceed the budget, so the session ends
    // with 'error' rather than wedging in 'playing'.
    parsedMarks = Array.from({ length: 6 }, (_, i) => ({
      name: String(i),
      text: `Sentence ${i}.`,
      language: 'en',
    }));
    createAudioDataBehavior = async () => {
      throw new Error('network exploded');
    };
    const client = await startClient();
    vi.useFakeTimers();
    const { events, done } = collectSpeak(client, new AbortController().signal);
    await vi.runAllTimersAsync();
    await done;
    expect(events.at(-1)).toMatchObject({ code: 'error', message: 'network exploded' });
  }, 10000);

  test('marks as skipped only a sentence whose voice could not be reached', async () => {
    createAudioDataBehavior = async (text) => {
      const hasNoAudio = text === 'First sentence.';
      throw new Error(hasNoAudio ? 'No audio data received.' : 'network exploded');
    };
    const client = await startClient();
    vi.useFakeTimers();
    const { events, done } = collectSpeak(client, new AbortController().signal);
    await vi.runAllTimersAsync();
    await done;
    expect(events.map(({ mark }) => mark)).toEqual(['0', '1', undefined]);
    expect(events.filter(({ skipped }) => skipped).map(({ mark }) => mark)).toEqual(['1']);
  });

  test('pause without a session is a no-op returning true', async () => {
    const client = await startClient();
    expect(await client.pause()).toBe(true);
    expect(await client.resume()).toBe(true);
  });

  test('getChunkPosition reports trim-relative clamped seconds', async () => {
    const client = await startClient();
    parsedMarks = [{ name: '0', text: 'Only sentence.', language: 'en' }];
    const { done } = collectSpeak(client, new AbortController().signal);
    await flush();
    await flush();
    ctx().currentTime = 0.03 + 0.4;
    const pos = client.getChunkPosition();
    expect(pos).not.toBeNull();
    expect(pos!).toBeGreaterThan(0.3);
    expect(pos!).toBeLessThanOrEqual(1);
    await ctx().advanceTo(5);
    await done;
    expect(client.getChunkPosition()).toBeNull();
  });
});
