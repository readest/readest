// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  WebAudioPlayer,
  setKeepAliveNativePlayout,
  startAudioKeepAlive,
  stopAudioKeepAlive,
  type WebAudioPlayerEvent,
} from '@/services/tts/WebAudioPlayer';
import { FakeAudioContext, FakeToneContext, makeBuffer } from './tts-fake-audio';

const SAFETY = 0.03;

const setVisibility = (value: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => value,
  });
};

afterEach(() => {
  setVisibility('visible');
});

const setup = () => {
  const ctx = new FakeAudioContext();
  const player = new WebAudioPlayer(() => ctx);
  const events: WebAudioPlayerEvent[] = [];
  return { ctx, player, events, onEvent: (e: WebAudioPlayerEvent) => events.push(e) };
};

describe('WebAudioPlayer scheduling', () => {
  test('chunks are scheduled contiguously with the requested gap', async () => {
    const { ctx, player, onEvent } = setup();
    await player.ensureContext();
    const gen = player.startSession(onEvent);
    player.scheduleChunk(gen, makeBuffer(2), { trimStartSec: 0, mediaScale: 1, gapSec: 0.5 });
    player.scheduleChunk(gen, makeBuffer(3), { trimStartSec: 0, mediaScale: 1, gapSec: 0.5 });
    expect(ctx.sources[0]!.startedAt).toBeCloseTo(SAFETY, 5);
    expect(ctx.sources[1]!.startedAt).toBeCloseTo(SAFETY + 2 + 0.5, 5);
  });

  test('chunk-start fires at schedule for index 0 and on prior onended after', async () => {
    const { ctx, player, events, onEvent } = setup();
    await player.ensureContext();
    const gen = player.startSession(onEvent);
    player.scheduleChunk(gen, makeBuffer(2), { trimStartSec: 0, mediaScale: 1, gapSec: 0.2 });
    expect(events).toEqual([{ type: 'chunk-start', chunkIndex: 0 }]);
    player.scheduleChunk(gen, makeBuffer(1), { trimStartSec: 0, mediaScale: 1, gapSec: 0.2 });
    expect(events).toHaveLength(1);
    await ctx.advanceTo(SAFETY + 2);
    expect(events).toEqual([
      { type: 'chunk-start', chunkIndex: 0 },
      { type: 'chunk-start', chunkIndex: 1 },
    ]);
  });

  test('a chunk scheduled after its predecessor ended fires its chunk-start then', async () => {
    // Its audio arrived late (synthesis still pending when the previous
    // sentence finished): nothing announces it at the prior onended, so the
    // schedule must, or the sentence plays with no mark and no word highlight.
    const { ctx, player, events, onEvent } = setup();
    await player.ensureContext();
    const gen = player.startSession(onEvent);
    player.scheduleChunk(gen, makeBuffer(2), { trimStartSec: 0, mediaScale: 1, gapSec: 0.2 });
    await ctx.advanceTo(SAFETY + 3);
    expect(events).toEqual([{ type: 'chunk-start', chunkIndex: 0 }]);
    player.scheduleChunk(gen, makeBuffer(1), { trimStartSec: 0, mediaScale: 1, gapSec: 0.2 });
    expect(events).toEqual([
      { type: 'chunk-start', chunkIndex: 0 },
      { type: 'chunk-start', chunkIndex: 1 },
    ]);
  });

  test('stale-generation scheduleChunk is a no-op', async () => {
    const { ctx, player, events, onEvent } = setup();
    await player.ensureContext();
    const gen = player.startSession(onEvent);
    player.startSession(() => {});
    player.scheduleChunk(gen, makeBuffer(1), { trimStartSec: 0, mediaScale: 1, gapSec: 0 });
    expect(ctx.sources).toHaveLength(0);
    expect(events).toHaveLength(0);
  });
});

describe('WebAudioPlayer backpressure', () => {
  test('third chunk waits until the first finishes while visible', async () => {
    const { ctx, player, onEvent } = setup();
    await player.ensureContext();
    const gen = player.startSession(onEvent);
    player.scheduleChunk(gen, makeBuffer(2), { trimStartSec: 0, mediaScale: 1, gapSec: 0 });
    player.scheduleChunk(gen, makeBuffer(2), { trimStartSec: 0, mediaScale: 1, gapSec: 0 });
    let resolved: boolean | null = null;
    const wait = player.waitUntilReady(gen).then((r) => {
      resolved = r;
      return r;
    });
    await Promise.resolve();
    expect(resolved).toBeNull();
    await ctx.advanceTo(SAFETY + 2);
    expect(await wait).toBe(true);
  });

  test('hidden visibility deepens the pending-chunk budget to 5', async () => {
    setVisibility('hidden');
    const { player, onEvent } = setup();
    await player.ensureContext();
    const gen = player.startSession(onEvent);
    for (let i = 0; i < 4; i++) {
      player.scheduleChunk(gen, makeBuffer(1), { trimStartSec: 0, mediaScale: 1, gapSec: 0 });
    }
    expect(await player.waitUntilReady(gen)).toBe(true);
  });

  test('seconds cap blocks scheduling far ahead even under the chunk budget', async () => {
    setVisibility('hidden');
    const { ctx, player, onEvent } = setup();
    await player.ensureContext();
    const gen = player.startSession(onEvent);
    player.scheduleChunk(gen, makeBuffer(30), { trimStartSec: 0, mediaScale: 1, gapSec: 0 });
    player.scheduleChunk(gen, makeBuffer(31), { trimStartSec: 0, mediaScale: 1, gapSec: 0 });
    let resolved: boolean | null = null;
    const wait = player.waitUntilReady(gen).then((r) => {
      resolved = r;
      return r;
    });
    await Promise.resolve();
    expect(resolved).toBeNull(); // 61s ahead > 60s cap, though only 2 < 5 chunks
    await ctx.advanceTo(SAFETY + 30);
    expect(await wait).toBe(true);
  });

  test('waitUntilReady returns false for a stale generation', async () => {
    const { player, onEvent } = setup();
    await player.ensureContext();
    const gen = player.startSession(onEvent);
    player.startSession(() => {});
    expect(await player.waitUntilReady(gen)).toBe(false);
  });
});

describe('WebAudioPlayer session end', () => {
  test('session-end fires after endSession + last onended', async () => {
    const { ctx, player, events, onEvent } = setup();
    await player.ensureContext();
    const gen = player.startSession(onEvent);
    player.scheduleChunk(gen, makeBuffer(1), { trimStartSec: 0, mediaScale: 1, gapSec: 0 });
    player.endSession(gen);
    expect(events.filter((e) => e.type === 'session-end')).toHaveLength(0);
    await ctx.advanceTo(SAFETY + 1);
    expect(events.filter((e) => e.type === 'session-end')).toHaveLength(1);
  });

  test('endSession with zero scheduled chunks fires session-end synchronously', async () => {
    const { player, events, onEvent } = setup();
    await player.ensureContext();
    const gen = player.startSession(onEvent);
    player.endSession(gen);
    expect(events).toEqual([{ type: 'session-end' }]);
  });

  test('endSession after the last onended already fired still ends the session', async () => {
    const { ctx, player, events, onEvent } = setup();
    await player.ensureContext();
    const gen = player.startSession(onEvent);
    player.scheduleChunk(gen, makeBuffer(1), { trimStartSec: 0, mediaScale: 1, gapSec: 0 });
    await ctx.advanceTo(SAFETY + 1);
    expect(events.filter((e) => e.type === 'session-end')).toHaveLength(0);
    player.endSession(gen);
    expect(events.filter((e) => e.type === 'session-end')).toHaveLength(1);
  });

  test('session-end is emitted exactly once', async () => {
    const { ctx, player, events, onEvent } = setup();
    await player.ensureContext();
    const gen = player.startSession(onEvent);
    player.scheduleChunk(gen, makeBuffer(1), { trimStartSec: 0, mediaScale: 1, gapSec: 0 });
    player.endSession(gen);
    player.endSession(gen);
    await ctx.advanceTo(SAFETY + 1);
    await ctx.advanceTo(SAFETY + 2);
    expect(events.filter((e) => e.type === 'session-end')).toHaveLength(1);
  });
});

describe('WebAudioPlayer paragraph handover', () => {
  // One paragraph per session: the pause between them is silence on the audio
  // clock, not a JS sleep, so synthesis and decode of the next paragraph hide
  // inside it instead of adding to it (#5750).
  const endParagraph = async (
    ctx: FakeAudioContext,
    player: WebAudioPlayer,
    onEvent: (e: WebAudioPlayerEvent) => void,
    seconds: number,
  ) => {
    const gen = player.startSession(onEvent);
    player.scheduleChunk(gen, makeBuffer(seconds), {
      trimStartSec: 0,
      mediaScale: 1,
      gapSec: 0.15,
    });
    player.endSession(gen);
    await ctx.advanceTo(SAFETY + seconds);
    // The controller's handover stop, after the session ended on its own.
    player.abortSession();
  };

  test('the next paragraph is scheduled a gap after the previous one ended', async () => {
    const { ctx, player, onEvent } = setup();
    await player.ensureContext();
    await endParagraph(ctx, player, onEvent, 2);

    const next = player.startSession(onEvent, { startAfterPreviousSec: 0.3 });
    player.scheduleChunk(next, makeBuffer(1), { trimStartSec: 0, mediaScale: 1, gapSec: 0.15 });

    expect(ctx.sources[1]!.startedAt).toBeCloseTo(SAFETY + 2 + 0.3, 5);
  });

  test('a pipeline that missed the deadline starts as soon as it can', async () => {
    const { ctx, player, onEvent } = setup();
    await player.ensureContext();
    await endParagraph(ctx, player, onEvent, 2);
    await ctx.advanceTo(SAFETY + 2 + 1); // synthesis took a second

    const next = player.startSession(onEvent, { startAfterPreviousSec: 0.3 });
    player.scheduleChunk(next, makeBuffer(1), { trimStartSec: 0, mediaScale: 1, gapSec: 0.15 });

    expect(ctx.sources[1]!.startedAt).toBeCloseTo(SAFETY + 2 + 1 + SAFETY, 5);
  });

  test('a session aborted mid-playback carries nothing over', async () => {
    const { ctx, player, onEvent } = setup();
    await player.ensureContext();
    const gen = player.startSession(onEvent);
    player.scheduleChunk(gen, makeBuffer(2), { trimStartSec: 0, mediaScale: 1, gapSec: 0.15 });
    await ctx.advanceTo(1);
    player.abortSession(); // a stop or a skip, not the end of a paragraph

    const next = player.startSession(onEvent, { startAfterPreviousSec: 0.3 });
    player.scheduleChunk(next, makeBuffer(1), { trimStartSec: 0, mediaScale: 1, gapSec: 0.15 });

    expect(ctx.sources[1]!.startedAt).toBeCloseTo(1 + SAFETY, 5);
  });

  test('the carry-over is consumed once, not by every later session', async () => {
    const { ctx, player, onEvent } = setup();
    await player.ensureContext();
    await endParagraph(ctx, player, onEvent, 2);
    const next = player.startSession(onEvent, { startAfterPreviousSec: 0.3 });
    player.scheduleChunk(next, makeBuffer(1), { trimStartSec: 0, mediaScale: 1, gapSec: 0.15 });
    player.abortSession(); // stopped before it ever ended

    const third = player.startSession(onEvent, { startAfterPreviousSec: 0.3 });
    player.scheduleChunk(third, makeBuffer(1), { trimStartSec: 0, mediaScale: 1, gapSec: 0.15 });

    expect(ctx.sources[2]!.startedAt).toBeCloseTo(ctx.currentTime + SAFETY, 5);
  });
});

describe('WebAudioPlayer abort', () => {
  test('abort stops pending sources, resolves waiters false, silences events', async () => {
    const { ctx, player, events, onEvent } = setup();
    await player.ensureContext();
    const gen = player.startSession(onEvent);
    for (let i = 0; i < 3; i++) {
      player.scheduleChunk(gen, makeBuffer(2), { trimStartSec: 0, mediaScale: 1, gapSec: 0 });
    }
    const wait = player.waitUntilReady(gen);
    player.abortSession();
    expect(await wait).toBe(false);
    expect(ctx.sources.every((s) => s.stopped)).toBe(true);
    const countBefore = events.length;
    await ctx.advanceTo(100);
    expect(events).toHaveLength(countBefore);
  });

  test('double abortSession is idempotent', async () => {
    const { player, onEvent } = setup();
    await player.ensureContext();
    const gen = player.startSession(onEvent);
    player.scheduleChunk(gen, makeBuffer(1), { trimStartSec: 0, mediaScale: 1, gapSec: 0 });
    player.abortSession();
    expect(() => player.abortSession()).not.toThrow();
  });

  test('abort storm: 10 rapid startSession calls leave one live session, no stale events', async () => {
    const { ctx, player, onEvent } = setup();
    await player.ensureContext();
    const gens: number[] = [];
    const staleEvents: WebAudioPlayerEvent[] = [];
    for (let i = 0; i < 10; i++) {
      const gen = player.startSession(i === 9 ? onEvent : (e) => staleEvents.push(e));
      player.scheduleChunk(gen, makeBuffer(1), { trimStartSec: 0, mediaScale: 1, gapSec: 0 });
      gens.push(gen);
    }
    for (const gen of gens.slice(0, 9)) {
      player.scheduleChunk(gen, makeBuffer(1), { trimStartSec: 0, mediaScale: 1, gapSec: 0 });
      expect(await player.waitUntilReady(gen)).toBe(false);
    }
    // Stale sessions emitted only their own synchronous chunk-start 0 before
    // being aborted; nothing new after the storm.
    const staleCount = staleEvents.length;
    await ctx.advanceTo(50);
    expect(staleEvents).toHaveLength(staleCount);
    expect(await player.waitUntilReady(gens[9]!)).toBe(true);
  });
});

describe('WebAudioPlayer pause/resume and interruption', () => {
  test('pauseContext suspends; resumeContext resumes', async () => {
    const { ctx, player } = setup();
    await player.ensureContext();
    player.startSession(() => {});
    await player.pauseContext();
    expect(ctx.state).toBe('suspended');
    await player.resumeContext();
    expect(ctx.state).toBe('running');
  });

  test('auto-resumes on unexpected suspension while a session is live', async () => {
    const { ctx, player, onEvent } = setup();
    await player.ensureContext();
    const gen = player.startSession(onEvent);
    player.scheduleChunk(gen, makeBuffer(2), { trimStartSec: 0, mediaScale: 1, gapSec: 0 });
    const before = ctx.resumeCalls;
    ctx.setState('interrupted');
    await Promise.resolve();
    expect(ctx.resumeCalls).toBeGreaterThan(before);
  });

  test('user pause suppresses auto-resume', async () => {
    const { ctx, player, onEvent } = setup();
    await player.ensureContext();
    const gen = player.startSession(onEvent);
    player.scheduleChunk(gen, makeBuffer(2), { trimStartSec: 0, mediaScale: 1, gapSec: 0 });
    await player.pauseContext();
    const before = ctx.resumeCalls;
    ctx.setState('interrupted');
    await Promise.resolve();
    expect(ctx.resumeCalls).toBe(before);
  });

  test('a new session after a pause plays', async () => {
    const { ctx, player } = setup();
    await player.ensureContext();
    player.startSession(() => {});
    await player.pauseContext();
    // Speaking again while paused, e.g. from a line of the lyrics view.
    player.startSession(() => {});
    await player.ensureContext();
    expect(player.isUserPaused()).toBe(false);
    expect(ctx.state).toBe('running');
  });

  test('a pause while the context resumes keeps it suspended', async () => {
    const { ctx, player } = setup();
    await player.ensureContext();
    player.startSession(() => {});
    await player.pauseContext();
    let resumed!: () => void;
    ctx.resumeGate = new Promise<void>((resolve) => {
      resumed = resolve;
    });
    player.startSession(() => {});
    const starting = player.ensureContext();
    // Pause lands before the context is running again.
    await player.pauseContext();
    resumed();
    await starting;
    expect(ctx.state).toBe('suspended');
  });

  test('a pause while Play resumes the context keeps it suspended', async () => {
    const { ctx, player } = setup();
    await player.ensureContext();
    player.startSession(() => {});
    await player.pauseContext();
    let resumed!: () => void;
    ctx.resumeGate = new Promise<void>((resolve) => {
      resumed = resolve;
    });
    const playing = player.resumeContext();
    await player.pauseContext();
    resumed();
    await playing;
    expect(ctx.state).toBe('suspended');
  });

  test('a pause while the context auto-resumes keeps it suspended', async () => {
    const { ctx, player, onEvent } = setup();
    await player.ensureContext();
    const gen = player.startSession(onEvent);
    player.scheduleChunk(gen, makeBuffer(2), { trimStartSec: 0, mediaScale: 1, gapSec: 0 });
    let resumed!: () => void;
    ctx.resumeGate = new Promise<void>((resolve) => {
      resumed = resolve;
    });
    ctx.setState('interrupted');
    await player.pauseContext();
    resumed();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ctx.state).toBe('suspended');
  });

  test('resumeContext throws when the context refuses to run again', async () => {
    const { ctx, player } = setup();
    await player.ensureContext();
    await player.pauseContext();
    ctx.resumeImpl = () => {
      ctx.state = 'interrupted';
    };
    await expect(player.resumeContext()).rejects.toThrow();
  });
});

describe('WebAudioPlayer fades', () => {
  const FADE = 0.01;
  const timing = { trimStartSec: 0, mediaScale: 1, gapSec: 0.5 };

  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  // Two 2s sentences 0.5s apart, one second into the first.
  const playing = async () => {
    const { ctx, player, events, onEvent } = setup();
    await player.ensureContext();
    const gen = player.startSession(onEvent);
    player.scheduleChunk(gen, makeBuffer(2), timing);
    player.scheduleChunk(gen, makeBuffer(2), timing);
    await ctx.advanceTo(SAFETY + 1);
    return { ctx, player, events, gen };
  };
  // The context runs on until the fade has been heard.
  const pause = async (ctx: FakeAudioContext, player: WebAudioPlayer) => {
    const paused = player.pauseContext();
    ctx.currentTime += 0.5;
    await vi.advanceTimersByTimeAsync(500);
    await paused;
  };

  test('Pause fades the speech out, then suspends the context', async () => {
    const { ctx, player } = await playing();
    const now = ctx.currentTime;
    const paused = player.pauseContext();
    expect(ctx.gains[0]?.changes).toEqual([
      [1, now],
      [0, now + FADE],
    ]);
    expect(ctx.sources[0]!.stoppedAt).toBeCloseTo(now + FADE, 5);
    await vi.advanceTimersByTimeAsync(450);
    expect(ctx.state).toBe('running');
    await vi.advanceTimersByTimeAsync(50);
    await paused;
    expect(ctx.state).toBe('suspended');
  });

  test('Play goes on from where Pause came, faded in', async () => {
    const { ctx, player, events } = await playing();
    await pause(ctx, player);
    const start = ctx.currentTime + SAFETY;
    await player.resumeContext();
    const [first, second] = ctx.sources.slice(2);
    expect(first?.startedAt).toBeCloseTo(start, 5);
    expect(first!.offset).toBeCloseTo(1, 5);
    expect(ctx.gains[2]?.changes).toEqual([
      [0, ctx.currentTime],
      [0, start],
      [1, start + FADE],
    ]);
    // The next sentence keeps its distance, from its start.
    expect(second!.startedAt! - first!.endTime).toBeCloseTo(0.5, 5);
    expect(second!.offset).toBe(0);
    expect(ctx.gains[3]!.changes).toEqual([]);
    await ctx.advanceTo(first!.endTime);
    expect(events.at(-1)).toEqual({ type: 'chunk-start', chunkIndex: 1 });
  });

  test('holds the playback position while paused', async () => {
    const { ctx, player, gen } = await playing();
    await pause(ctx, player);
    expect(player.getPlaybackPosition(gen)?.mediaTimeSec).toBeCloseTo(1, 5);
    await player.resumeContext();
    // Nor does it step back on Play, when the latency is known again.
    ctx.outputLatency = 0.05;
    expect(player.getPlaybackPosition(gen)?.mediaTimeSec).toBeCloseTo(1, 5);
    await ctx.advanceTo(ctx.currentTime + SAFETY + 0.5);
    expect(player.getPlaybackPosition(gen)?.mediaTimeSec).toBeCloseTo(1.45, 5);
  });

  test('a sentence that arrives while paused waits for Play, and the next follows it', async () => {
    const { ctx, player, gen } = await playing();
    const paused = player.pauseContext();
    player.scheduleChunk(gen, makeBuffer(1), timing);
    expect(ctx.sources).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(500);
    await paused;
    await player.resumeContext();
    player.scheduleChunk(gen, makeBuffer(1), timing);
    const [, second, third, fourth] = ctx.sources.slice(2);
    expect(third!.startedAt! - second!.endTime).toBeCloseTo(0.5, 5);
    expect(fourth!.startedAt! - third!.endTime).toBeCloseTo(0.5, 5);
  });

  test('Play or Stop before the context suspends keeps it running', async () => {
    for (const press of ['play', 'stop']) {
      const { ctx, player } = await playing();
      // The browser can take a moment to answer.
      ctx.resume = () => new Promise((resolve) => setTimeout(resolve, 50));
      const paused = player.pauseContext();
      await vi.advanceTimersByTimeAsync(480);
      if (press === 'play') void player.resumeContext();
      else player.abortSession();
      await vi.advanceTimersByTimeAsync(500);
      await paused;
      expect(ctx.suspendCalls).toBe(0);
    }
  });

  test('a second Pause gets its whole fade', async () => {
    const { ctx, player } = await playing();
    void player.pauseContext();
    ctx.currentTime += 0.1;
    await vi.advanceTimersByTimeAsync(100);
    await player.resumeContext();
    void player.pauseContext();
    await vi.advanceTimersByTimeAsync(450);
    expect(ctx.state).toBe('running');
    await vi.advanceTimersByTimeAsync(50);
    expect(ctx.state).toBe('suspended');
  });

  test('a Pause during the fade-in fades out from there', async () => {
    const { ctx, player } = await playing();
    await pause(ctx, player);
    await player.resumeContext();
    ctx.currentTime += SAFETY + FADE / 2;
    const now = ctx.currentTime;
    const { gain } = ctx.gains[2]!;
    gain.value = 0.5;
    void player.pauseContext();
    expect(ctx.gains[2]!.changes.slice(-2)).toEqual([
      [0.5, now],
      [0, now + FADE],
    ]);
    expect(ctx.gains[2]!.changes).toHaveLength(4);
  });

  test('a skip fades the speech out, and the next session starts at full volume', async () => {
    const { ctx, player } = await playing();
    const now = ctx.currentTime;
    const next = player.startSession(() => {});
    player.scheduleChunk(next, makeBuffer(1), timing);
    expect(ctx.gains[0]?.changes).toEqual([
      [1, now],
      [0, now + FADE],
    ]);
    expect(ctx.sources[0]!.stoppedAt).toBeCloseTo(now + FADE, 5);
    expect(ctx.sources[2]!.startedAt).toBeCloseTo(now + SAFETY, 5);
    // On a gain of its own: the faded one can stay silent.
    expect(ctx.gains[2]!.changes).toEqual([]);
  });
});

describe('WebAudioPlayer playback position', () => {
  test('maps playback time through trim offset and media scale', async () => {
    const { ctx, player, onEvent } = setup();
    await player.ensureContext();
    const gen = player.startSession(onEvent);
    // 2s output chunk covering original media [0.3, 3.3) stretched 1.5x.
    player.scheduleChunk(gen, makeBuffer(2), { trimStartSec: 0.3, mediaScale: 1.5, gapSec: 0.2 });
    await ctx.advanceTo(SAFETY + 1);
    const pos = player.getPlaybackPosition(gen);
    expect(pos?.chunkIndex).toBe(0);
    expect(pos?.mediaTimeSec).toBeCloseTo(0.3 + 1 * 1.5, 3);
  });

  test('runs before the first chunk starts and clamps in the inter-chunk gap', async () => {
    const { ctx, player, onEvent } = setup();
    await player.ensureContext();
    const gen = player.startSession(onEvent);
    player.scheduleChunk(gen, makeBuffer(1), { trimStartSec: 0.2, mediaScale: 1, gapSec: 1 });
    player.scheduleChunk(gen, makeBuffer(1), { trimStartSec: 0.1, mediaScale: 1, gapSec: 1 });
    // Before the first chunk starts: still short of its first word, which
    // must not light during the pause before the audio.
    expect(player.getPlaybackPosition(gen)?.mediaTimeSec).toBeCloseTo(0.2 - SAFETY, 5);
    // Inside the gap after chunk 0 (ends at SAFETY+1; next starts SAFETY+2).
    ctx.currentTime = SAFETY + 1.5;
    const pos = player.getPlaybackPosition(gen);
    expect(pos?.chunkIndex).toBe(0);
    expect(pos?.mediaTimeSec).toBeCloseTo(0.2 + 1, 5);
  });

  test('trails the context clock by the output latency', async () => {
    const { ctx, player, onEvent } = setup();
    await player.ensureContext();
    const gen = player.startSession(onEvent);
    player.scheduleChunk(gen, makeBuffer(2), { trimStartSec: 0, mediaScale: 1, gapSec: 0 });
    // The speakers play what the clock rendered 50 ms ago.
    ctx.outputLatency = 0.05;
    await ctx.advanceTo(SAFETY + 1);
    expect(player.getPlaybackPosition(gen)?.mediaTimeSec).toBeCloseTo(0.95, 5);
  });

  test('returns null for a stale generation or empty session', async () => {
    const { player, onEvent } = setup();
    await player.ensureContext();
    const gen = player.startSession(onEvent);
    expect(player.getPlaybackPosition(gen)).toBeNull();
    player.startSession(() => {});
    expect(player.getPlaybackPosition(gen)).toBeNull();
  });
});

describe('WebAudioPlayer buffers', () => {
  test('createMonoBuffer preserves samples and sample rate', async () => {
    const { player } = setup();
    const samples = new Float32Array([0.1, -0.2, 0.3, -0.4]);
    const buffer = await player.createMonoBuffer(samples, 48000);
    expect(buffer.sampleRate).toBe(48000);
    expect(buffer.length).toBe(4);
    expect(Array.from(buffer.getChannelData(0))).toEqual(Array.from(samples));
  });

  test('decode resolves through the context decoder at its sample rate', async () => {
    const ctx = new FakeAudioContext(48000);
    const player = new WebAudioPlayer(() => ctx);
    const buffer = await player.decode(new ArrayBuffer(96000));
    expect(buffer.sampleRate).toBe(48000);
    expect(buffer.duration).toBeCloseTo(2, 5);
  });
});

// Some Bluetooth headphones whine at any non-zero signal, however quiet, so the
// tone plays only when a frozen page would miss a headset Play (#8708).
describe('audio keep-alive tone', () => {
  const show = (value: 'visible' | 'hidden') => {
    setVisibility(value);
    document.dispatchEvent(new Event('visibilitychange'));
  };

  beforeEach(() => {
    FakeToneContext.oscillators = [];
    vi.stubGlobal('AudioContext', FakeToneContext);
  });

  afterEach(() => {
    stopAudioKeepAlive();
    setKeepAliveNativePlayout(false);
    vi.unstubAllGlobals();
  });

  test('plays only while the page is hidden', () => {
    startAudioKeepAlive();
    expect(FakeToneContext.sounding).toBe(false);
    show('hidden');
    expect(FakeToneContext.sounding).toBe(true);
    show('visible');
    expect(FakeToneContext.sounding).toBe(false);
    show('hidden');
    expect(FakeToneContext.sounding).toBe(true);
    stopAudioKeepAlive();
    expect(FakeToneContext.sounding).toBe(false);
    show('visible');
    show('hidden');
    expect(FakeToneContext.sounding).toBe(false);
  });

  test('starts at once when asked for while the page is hidden', () => {
    show('hidden');
    startAudioKeepAlive();
    expect(FakeToneContext.sounding).toBe(true);
  });

  test('stays off while the media service resumes the native player itself', () => {
    show('hidden');
    startAudioKeepAlive();
    setKeepAliveNativePlayout(true);
    expect(FakeToneContext.sounding).toBe(false);
    setKeepAliveNativePlayout(false);
    expect(FakeToneContext.sounding).toBe(true);
  });
});

// A default AudioContext asks Android for a low-latency stream. A device with
// an MMAP output path plays that stream past the mixer, and a BOOX Palma 3
// (Android 16) never applied the system volume to it: Read Aloud played at
// full volume with every volume muted.
describe('AudioContext output stream', () => {
  const ANDROID_UA =
    'Mozilla/5.0 (Linux; Android 16; Palma3 Build/BP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/146.0.7680.178 Mobile Safari/537.36';
  const OTHER_UAS = [
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36 Edg/146.0.0.0',
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36',
  ];
  const created: Array<AudioContextOptions | undefined> = [];
  class SpyContext extends FakeToneContext {
    constructor(options?: AudioContextOptions) {
      super();
      created.push(options);
    }
  }
  const setUserAgent = (ua: string) =>
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => ua });

  // The shared context is a module singleton: each run loads a fresh module.
  const openReadAloudContexts = async (ua: string) => {
    setUserAgent(ua);
    vi.resetModules();
    const audio = await import('@/services/tts/WebAudioPlayer');
    await audio.ensureSharedAudioContext();
    setVisibility('hidden');
    audio.startAudioKeepAlive();
    audio.stopAudioKeepAlive();
    setVisibility('visible');
  };

  beforeEach(() => {
    created.length = 0;
    vi.stubGlobal('AudioContext', SpyContext);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete (navigator as { userAgent?: string }).userAgent;
  });

  test('speech and the keep-alive tone ask Android for a playback stream', async () => {
    await openReadAloudContexts(ANDROID_UA);
    expect(created).toEqual([{ latencyHint: 'playback' }, { latencyHint: 'playback' }]);
  });

  test('other platforms keep the default context', async () => {
    for (const ua of OTHER_UAS) await openReadAloudContexts(ua);
    expect(created).toEqual(OTHER_UAS.flatMap(() => [undefined, undefined]));
  });
});
