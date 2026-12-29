// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest';
import {
  NativePageTurn,
  type NativePaperCommand,
  type NativePaperResult,
} from '@/app/reader/utils/nativePageTurn';
import type { CapturedTurnHost } from '@/app/reader/utils/capturedTurn';
import type { Renderer } from '@/types/view';
import { getSpreadTurn } from '@/utils/pageSpread';

const fixture = (columns?: number, flip?: () => boolean) => {
  let page = 1;
  let allowed = true;
  let previewAllowed = true;
  const events: string[] = [];
  const renderer = {
    setAttribute: vi.fn(),
    removeAttribute: vi.fn(),
    getPageTurnKey: (delta = 0) => String(page + delta),
    previewPage: async <T>(forward: boolean, read: () => Promise<T>, signal?: AbortSignal) => {
      const original = page;
      page += forward ? 1 : -1;
      const key = String(page);
      // Like the paginator, an abort returns to the live page at once.
      const restore = () => {
        page = original;
      };
      signal?.addEventListener('abort', restore, { once: true });
      try {
        return { key, value: await read() };
      } finally {
        signal?.removeEventListener('abort', restore);
        restore();
      }
    },
  } as unknown as Renderer;
  const capture = vi.fn<CapturedTurnHost['capture']>(async () => {
    throw new Error('JPEG path must not run');
  });
  const navigate = vi.fn(async (forward: boolean) => {
    events.push('navigate');
    page += forward ? 1 : -1;
  });
  const call = vi.fn(async (args: NativePaperCommand): Promise<NativePaperResult> => {
    events.push(args.op);
    return {
      touchTracked: true,
      ...(args.op === 'start' ? { canPipelineCapture: true } : {}),
      ...(args.op === 'finish' && args.keepCover ? { coverHeld: true } : {}),
    };
  });
  const controller = new NativePageTurn(
    {
      getHostElement: () => document.body,
      getContentRect: () => new DOMRect(0, 0, 360, 780),
      ...(columns ? { getColumnCount: () => columns } : {}),
      ...(flip ? { isPageFlip: flip } : {}),
      isCaptureAllowed: () => allowed,
      isPreviewAllowed: () => previewAllowed,
      capture,
      navigate,
    },
    { renderer, enabled: () => true, call },
  );
  const block = () => {
    allowed = false;
  };
  const blockPreview = () => {
    previewAllowed = false;
  };
  return { controller, call, capture, navigate, events, renderer, block, blockPreview };
};

describe('Android native page-turn pipeline', () => {
  // The native scene outlives a page reload (WebContent crash, reopen). A
  // reloaded reader must not reuse the previous page's owner, or the native
  // side keeps that page's generation and rejects every capture.
  it('gives a reader on a reloaded page a new native owner', async () => {
    const owners = new Set<number>();
    for (let load = 0; load < 2; load++) {
      vi.resetModules();
      const { NativePageTurn: Fresh } = await import('@/app/reader/utils/nativePageTurn');
      const call = vi.fn(async (_args: NativePaperCommand): Promise<NativePaperResult> => ({}));
      const controller = new Fresh(
        {
          getHostElement: () => document.body,
          getContentRect: () => new DOMRect(0, 0, 360, 780),
          capture: vi.fn(),
          navigate: vi.fn(),
        },
        { renderer: fixture().renderer, enabled: () => true, call },
      );
      controller.dispose();
      owners.add(call.mock.calls[0]![0].owner);
    }
    expect(owners.size).toBe(2);
  });

  it('tells the native scene how many columns the spread shows', async () => {
    for (const columns of [1, 2]) {
      const f = fixture(columns);
      try {
        expect(await f.controller.turn(true, false)).toBe(true);
        expect(f.call.mock.calls.find(([args]) => args.op === 'start')?.[0]).toMatchObject({
          columns,
        });
      } finally {
        f.controller.dispose();
      }
    }
  });

  // Android picks its paper surface (RuntimeShader for one column, GL for a
  // spread) when the first page of a layout is captured, before any start.
  it('tells every capture how many columns the spread shows', async () => {
    for (const columns of [1, 2]) {
      const f = fixture(columns);
      try {
        expect(await f.controller.turn(true, false)).toBe(true);
        const captures = f.call.mock.calls.filter(([args]) => args.op === 'capture');
        expect(captures.length).toBeGreaterThan(0);
        for (const [args] of captures) expect(args).toMatchObject({ columns });
      } finally {
        f.controller.dispose();
      }
    }
  });

  it('asks the native scene for Page Flip only while it is the chosen style', async () => {
    for (const [flip, expected] of [
      [undefined, false],
      [() => false, false],
      [() => true, true],
    ] as const) {
      const f = fixture(1, flip);
      try {
        expect(await f.controller.turn(true, false)).toBe(true);
        expect(f.call.mock.calls.find(([args]) => args.op === 'start')?.[0].flip ?? false).toBe(
          expected,
        );
      } finally {
        f.controller.dispose();
      }
    }
  });

  // `capture` throws in this fixture: a page image crossing into JS fails the turn.
  it('slides through the native scene, taps and drags alike, without a page image in JS', async () => {
    for (const forward of [true, false]) {
      const f = fixture();
      const host = (f.controller as unknown as { host: CapturedTurnHost }).host;
      const styles: string[] = [];
      host.onBeforeCapture = (style) => void styles.push(style);
      host.onCovered = (style) => void styles.push(style);
      host.onCancelled = (style) => void styles.push(style);
      try {
        expect(await f.controller.turn(forward, false, 'slide')).toBe(true);
        expect(await f.controller.beginDrag(forward, false, 'slide')).toBe(true);
        await f.controller.endDrag(false);
        expect(f.capture).not.toHaveBeenCalled();
        expect(f.navigate.mock.calls).toEqual([[forward]]);
        const starts = f.call.mock.calls.filter(([args]) => args.op === 'start');
        expect(starts.length).toBe(2);
        for (const [args] of starts) expect(args).toMatchObject({ forward, slide: true });
        expect(new Set(styles)).toEqual(new Set(['slide']));
      } finally {
        f.controller.dispose();
      }
    }
  });

  describe('the two-sided curl', () => {
    // A chapter of `pages` pages, which pair up from its first one.
    const chapter = (start: number, pages: number) => {
      const f = fixture(1);
      let page = start;
      const { renderer } = f;
      renderer.getPageTurnKey = (delta = 0) => {
        const at = page + delta;
        return at < 0 ? null : at < pages ? `1:${at}` : `2:${at - pages}`;
      };
      const previews: number[] = [];
      renderer.previewPage = async (forward, read, _signal, distance = 1) => {
        const original = page;
        page += forward ? distance : -distance;
        previews.push(page - original);
        try {
          return { key: renderer.getPageTurnKey!()!, value: await read() };
        } finally {
          page = original;
        }
      };
      f.navigate.mockImplementation(async (forward) => {
        page += forward ? 1 : -1;
      });
      let twoSided = true;
      const host = (f.controller as unknown as { host: CapturedTurnHost }).host;
      host.isTwoSided = () => twoSided;
      host.getSpreadTurn = (forward) => (twoSided ? getSpreadTurn(renderer, forward) : null);
      const captured = () =>
        f.call.mock.calls.filter(([args]) => args.op === 'capture').map(([args]) => args.key);
      const started = () => f.call.mock.calls.filter(([args]) => args.op === 'start').at(-1)?.[0];
      return { ...f, previews, captured, started, turnOff: () => (twoSided = false) };
    };

    it('names each turn and the page its leaf uncovers', async () => {
      for (const [start, forward, expected] of [
        [0, true, { spread: 'pan' }],
        [1, false, { spread: 'pan' }],
        [1, true, { spread: 'leaf', facing: '1:3' }],
        [2, false, { spread: 'leaf', facing: '1:0' }],
        // The chapter's last page faces blank paper.
        [3, true, { spread: 'leaf' }],
        [4, true, { spread: 'stop' }],
        [5, false, { spread: 'stop' }],
      ] as const) {
        const f = chapter(start, 5);
        try {
          expect(await f.controller.turn(forward, false)).toBe(true);
          const { spread, facing } = f.started()!;
          expect({ spread, facing }, `from page ${start}`).toEqual(expected);
          expect(f.navigate.mock.calls).toEqual([[forward]]);
        } finally {
          f.controller.dispose();
        }
      }
    });

    it('warms the facing page too, so that the leaf starts without a capture', async () => {
      const f = chapter(1, 6);
      try {
        expect(await f.controller.prepareCapture('curl')).toBe(true);
        expect(f.captured()).toEqual(['1:1', '1:2', '1:3', '1:0']);
        expect(f.previews).toEqual([1, 2, -1]);
        f.call.mockClear();
        expect(await f.controller.turn(true, false)).toBe(true);
        expect(f.captured()).toEqual([]);
        expect(f.started()).toMatchObject({ spread: 'leaf', facing: '1:3' });
      } finally {
        f.controller.dispose();
      }
    });

    it('lets a turn that interrupts the warm-up have its facing page', async () => {
      const f = chapter(1, 6);
      const reply = f.call.getMockImplementation()!;
      let release: (() => void) | undefined;
      f.call.mockImplementation(async (args) => {
        const result = await reply(args);
        if (args.op === 'capture' && args.key === '1:2')
          await new Promise<void>((resolve) => (release = resolve));
        return result;
      });
      try {
        void f.controller.prepareCapture('curl');
        await vi.waitFor(() => expect(release).toBeDefined());
        const turned = f.controller.turn(true, false);
        release!();
        expect(await turned).toBe(true);
        expect(f.captured()).toEqual(['1:1', '1:2', '1:3']);
        expect(f.started()).toMatchObject({ spread: 'leaf', facing: '1:3' });
        expect(f.events.filter((op) => op === 'cover')).toHaveLength(1);
      } finally {
        f.controller.dispose();
      }
    });

    it('curls one-sided when the facing page cannot be captured', async () => {
      const f = chapter(1, 6);
      const preview = f.renderer.previewPage!;
      f.renderer.previewPage = async (forward, read, signal, distance = 1) =>
        distance === 2 || f.navigate.mock.calls.length
          ? null
          : preview(forward, read, signal, distance);
      try {
        expect(await f.controller.turn(true, false)).toBe(true);
        expect(f.captured()).not.toContain('1:3');
        const { spread, facing } = f.started()!;
        expect({ spread, facing }).toEqual({});
      } finally {
        f.controller.dispose();
      }
    });

    it('tells every capture that three pages will show at once', async () => {
      const f = chapter(1, 6);
      try {
        await f.controller.prepareCapture('curl');
        for (const [args] of f.call.mock.calls.filter(([args]) => args.op === 'capture'))
          expect(args).toMatchObject({ twoSided: true });
      } finally {
        f.controller.dispose();
      }
    });

    // Android draws it on another surface, which starts without the pages.
    it('takes the pages again once it is switched off', async () => {
      const f = chapter(1, 6);
      try {
        await f.controller.prepareCapture('curl');
        f.turnOff();
        f.call.mockClear();
        expect(await f.controller.turn(true, false)).toBe(true);
        expect(f.captured()).toEqual(['1:1', '1:2']);
        expect(f.started()?.spread).toBeUndefined();
      } finally {
        f.controller.dispose();
      }
    });
  });

  // The finger has moved on by the time native hears of the drag, so native
  // cannot tell by itself where the page was taken.
  it('tells the native scene how far the finger had gone when it took the page', async () => {
    const f = fixture();
    try {
      expect(await f.controller.beginDrag(true, false, 'slide', 0.07)).toBe(true);
      const start = f.call.mock.calls.find(([args]) => args.op === 'start')?.[0];
      expect(start).toMatchObject({ slide: true, origin: 0.07 });
      await f.controller.endDrag(false);
    } finally {
      f.controller.dispose();
    }
  });

  // A comic pinched to 70% names its pages as it did at 100%.
  it('does not turn pages captured at another zoom', async () => {
    const f = fixture();
    const captured = () =>
      f.call.mock.calls.filter(([args]) => args.op === 'capture').map(([args]) => args.key);
    try {
      Object.assign(f.renderer, { scaleFactor: 100 });
      expect(await f.controller.prepareCapture('slide')).toBe(true);
      const before = captured();
      expect(before.length).toBe(3);
      Object.assign(f.renderer, { scaleFactor: 70 });
      expect(await f.controller.prepareCapture('slide')).toBe(true);
      const after = captured().slice(before.length);
      expect(after.length).toBe(3);
      expect(after.filter((key) => before.includes(key))).toEqual([]);
    } finally {
      f.controller.dispose();
    }
  });

  it('does not ask the native scene to slide a curl', async () => {
    const f = fixture();
    try {
      expect(await f.controller.turn(true, false)).toBe(true);
      const start = f.call.mock.calls.find(([args]) => args.op === 'start')?.[0];
      expect(start?.slide ?? false).toBe(false);
    } finally {
      f.controller.dispose();
    }
  });

  // Hiding the toolbars as a turn starts changes the system UI, which invalidates
  // the native pages while the live page is parked on a neighbour for its capture.
  it('keeps the cover and its sheet through an invalidation during a cold turn', async () => {
    const f = fixture();
    const { controller } = f;
    const host = (controller as unknown as { host: CapturedTurnHost }).host;
    host.onCovered = async () => controller.invalidateNativePages();
    try {
      expect(await controller.turn(true, false)).toBe(true);
      expect(f.events).toEqual([
        'capture',
        'cover',
        'capture',
        'start',
        'animate',
        'navigate',
        'finish',
        'invalidate',
      ]);
    } finally {
      controller.dispose();
    }
  });

  // A warmed turn hides the toolbars only after its scene has started.
  it('finishes a started turn when an invalidation follows it', async () => {
    const f = fixture();
    const { controller } = f;
    const host = (controller as unknown as { host: CapturedTurnHost }).host;
    try {
      await controller.prepareCapture('curl');
      host.onCovered = async () => controller.invalidateNativePages();
      f.events.length = 0;
      expect(await controller.turn(true, false)).toBe(true);
      expect(f.events).toEqual(['start', 'animate', 'navigate', 'finish', 'invalidate']);
    } finally {
      controller.dispose();
    }
  });

  it('keeps the cover through an invalidation during a rollback', async () => {
    const f = fixture();
    const { controller } = f;
    const host = (controller as unknown as { host: CapturedTurnHost }).host;
    host.onCancelled = async () => controller.invalidateNativePages();
    const call = f.call.getMockImplementation()!;
    f.call.mockImplementation(async (args) => {
      if (args.op === 'start') throw new Error('start failed');
      return call(args);
    });
    try {
      await expect(controller.beginDrag(true, false)).rejects.toThrow('start failed');
      expect(f.events.indexOf('finish')).toBeGreaterThan(-1);
      expect(f.events.indexOf('finish')).toBeLessThan(f.events.indexOf('invalidate'));
    } finally {
      controller.dispose();
    }
  });

  // A PDF page draws its sharp layer only once on screen. Its sheet was taken
  // while it was the neighbour being turned to, so the next touch would show
  // that softer copy over the live page.
  it('retakes the current page once its pixels change after a turn', async () => {
    const f = fixture();
    const { controller } = f;
    // The native bank keeps three sheets, never evicting the one on screen.
    const bank: string[] = [];
    let shown = '';
    const call = f.call.getMockImplementation()!;
    f.call.mockImplementation(async (args) => {
      const result = await call(args);
      if (args.op === 'cover') shown = args.key!;
      if (args.op === 'start') shown = args.destination!;
      if (args.op !== 'capture') return result;
      if (bank.includes(args.key!)) bank.splice(bank.indexOf(args.key!), 1);
      bank.push(args.key!);
      while (bank.length > 3)
        bank.splice(
          bank.findIndex((key) => key !== shown),
          1,
        );
      return { ...result, keys: [...bank] };
    });
    try {
      await controller.prepareCapture('curl');
      expect(await controller.turn(true, false)).toBe(true);
      await controller.prepareCapture('curl');
      f.call.mockClear();
      (controller as unknown as { refreshCurrentPage?: () => void }).refreshCurrentPage?.();
      await controller.prepareCapture('curl');
      const captured = f.call.mock.calls.filter(([args]) => args.op === 'capture');
      expect(
        captured.map(([args]) => args.key),
        'the page now on screen is captured again',
      ).toContain('2');
    } finally {
      controller.dispose();
    }
  });

  describe('resident pages reported during a held invalidation', () => {
    // The native bank lists every resident page, including those the held
    // invalidation is about to delete.
    const withNativeBank = () => {
      const f = fixture();
      const resident = new Set<string>();
      const call = f.call.getMockImplementation()!;
      f.call.mockImplementation(async (args) => {
        const result = await call(args);
        if (args.op === 'invalidate') resident.clear();
        if (args.op !== 'capture') return result;
        resident.add(args.key!);
        return { ...result, keys: [...resident] };
      });
      const host = (f.controller as unknown as { host: CapturedTurnHost }).host;
      return { ...f, host };
    };

    it('recaptures a destination that was resident before the invalidation', async () => {
      const f = withNativeBank();
      try {
        await f.controller.prepareCapture('curl');
        f.host.onBeforeCapture = () => f.controller.invalidateNativePages();
        f.call.mockClear();
        expect(await f.controller.turn(true, false)).toBe(true);
        const captured = f.call.mock.calls.filter(([args]) => args.op === 'capture');
        expect(captured.map(([args]) => args.key)).toEqual(['1', '2']);
      } finally {
        f.controller.dispose();
      }
    });

    it('forgets every page once the held invalidation reaches native', async () => {
      const f = withNativeBank();
      f.host.onCovered = async () => f.controller.invalidateNativePages();
      try {
        expect(await f.controller.turn(true, false)).toBe(true);
        f.host.onCovered = undefined;
        f.events.length = 0;
        await f.controller.prepareCapture('curl');
        expect(f.events.slice(0, 2)).toEqual(['capture', 'cover']);
      } finally {
        f.controller.dispose();
      }
    });
  });

  it('keeps the cover through an invalidation while warming the neighbouring pages', async () => {
    const f = fixture();
    const preview = f.renderer.previewPage!;
    let invalidated = false;
    f.renderer.previewPage = async (forward, read, signal) => {
      if (!invalidated) {
        invalidated = true;
        f.controller.invalidateNativePages();
      }
      return preview(forward, read, signal);
    };
    try {
      await f.controller.prepareCapture('curl');
      expect(f.events.indexOf('cover')).toBeLessThan(f.events.indexOf('idle'));
      expect(f.events.indexOf('idle')).toBeLessThan(f.events.indexOf('invalidate'));
      expect(f.events.filter((op) => op === 'invalidate')).toHaveLength(1);
    } finally {
      f.controller.dispose();
    }
  });

  describe('an invalidation that lands as a warm-up ends', () => {
    // The next section loads under the last preview and the paginator
    // stabilizes while the warm-up lowers its cover. The returned settle
    // lets the warm-up end and lists the commands from the invalidation on.
    const invalidateAsWarmUpEnds = async (f: ReturnType<typeof fixture>) => {
      const reply = f.call.getMockImplementation()!;
      let endIdle: (() => void) | undefined;
      f.call.mockImplementation(async (args) => {
        const result = reply(args);
        if (args.op === 'idle' && !endIdle)
          await new Promise<void>((resolve) => (endIdle = resolve));
        return result;
      });
      const warming = f.controller.prepareCapture('curl');
      await vi.waitFor(() => expect(endIdle).toBeDefined());
      f.controller.invalidateNativePages();
      f.controller.invalidatePreparedCapture();
      const again = f.controller.prepareCapture('curl');
      return async () => {
        endIdle!();
        await warming;
        await again;
        return sinceInvalidation(f);
      };
    };
    const sinceInvalidation = (f: ReturnType<typeof fixture>) => {
      const ops = f.call.mock.calls.map(([args]) => args);
      return ops.slice(ops.findIndex((args) => args.op === 'invalidate'));
    };

    it('warms the pages again', async () => {
      const f = fixture();
      try {
        const settle = await invalidateAsWarmUpEnds(f);
        const captured = (await settle()).filter((args) => args.op === 'capture');
        expect(captured.map((args) => args.key)).toEqual(['1', '2', '0']);
      } finally {
        f.controller.dispose();
      }
    });

    it('leaves the next reader its pages when its own reader has closed', async () => {
      const closed = fixture();
      const next = fixture();
      try {
        const settle = await invalidateAsWarmUpEnds(closed);
        closed.controller.dispose();
        expect(await next.controller.prepareCapture('curl')).toBe(true);
        await settle();
        expect(next.events).not.toContain('invalidate');
      } finally {
        closed.controller.dispose();
        next.controller.dispose();
      }
    });

    it('leaves a tap that follows it to take its own pages', async () => {
      const f = fixture();
      try {
        const settle = await invalidateAsWarmUpEnds(f);
        const tapped = f.controller.turn(true, false);
        await settle();
        expect(await tapped).toBe(true);
        // A warm-up beside the turn would take the current page a second time.
        const captured = sinceInvalidation(f).filter((args) => args.op === 'capture');
        expect(captured.filter((args) => args.key === '1')).toHaveLength(1);
      } finally {
        f.controller.dispose();
      }
    });

    it('previews no page once Read Aloud or Auto Scroll has started', async () => {
      const f = fixture();
      try {
        const settle = await invalidateAsWarmUpEnds(f);
        f.blockPreview();
        expect((await settle()).map((args) => args.op)).toEqual(['invalidate']);
      } finally {
        f.controller.dispose();
      }
    });
  });

  it('invalidates the native pages at once when nothing holds the cover', async () => {
    const f = fixture();
    f.controller.invalidateNativePages();
    expect(f.events).toEqual(['invalidate']);
    f.controller.dispose();
  });

  it('turns a renderer without page previews by navigating under the cover', async () => {
    const f = fixture();
    delete (f.renderer as { previewPage?: unknown }).previewPage;
    try {
      await f.controller.prepareCapture('curl');
      expect(await f.controller.turn(true, false)).toBe(true);
      expect(f.events.indexOf('cover')).toBeLessThan(f.events.indexOf('navigate'));
      expect(f.call.mock.calls.find(([args]) => args.op === 'start')?.[0]).toMatchObject({
        key: '1',
        destination: '2',
      });
      // The page left behind stays resident, so turning back starts at once.
      f.events.length = 0;
      expect(await f.controller.turn(false, false)).toBe(true);
      expect(f.events[0]).toBe('start');
      expect(f.capture).not.toHaveBeenCalled();
    } finally {
      f.controller.dispose();
    }
  });

  // A horizontal page between vertical sections (#7829). A vertical layout
  // names no pages, so the page a cold turn lands on there has no key.
  it('turns into a section in the other writing mode instead of rolling back', async () => {
    for (const forward of [true, false]) {
      const f = fixture();
      const key = f.renderer.getPageTurnKey!;
      f.renderer.getPageTurnKey = (delta = 0) => (key(delta) === '1' ? '1' : null);
      try {
        const started = await f.controller.turn(forward, true);
        // Not navigated back to the horizontal page.
        expect(f.navigate.mock.calls).toEqual([[forward]]);
        expect(started).toBe(true);
        const start = f.call.mock.calls.find(([args]) => args.op === 'start')?.[0];
        expect(start).toMatchObject({ key: '1', forward });
        const captured = f.call.mock.calls.map(([args]) => args.op === 'capture' && args.key);
        expect(captured).toContain(start?.destination);
        expect(start?.destination).not.toBe('1');
      } finally {
        f.controller.dispose();
      }
    }
  });

  it('does not roll a cancelled boundary clamp forwards and keeps the next turn usable', async () => {
    const f = fixture();
    const key = f.renderer.getPageTurnKey!;
    const navigate = f.navigate.getMockImplementation()!;
    f.renderer.getPageTurnKey = (delta = 0) => (delta < 0 ? null : key(delta));
    f.navigate.mockImplementation(async (forward) => {
      if (forward) await navigate(forward);
    });
    try {
      const beginning = f.controller.beginDrag(false, false);
      const ending = f.controller.endDrag(false);
      expect(await beginning).toBe(false);
      await ending;
      expect(f.navigate.mock.calls).toEqual([[false]]);
      expect(await f.controller.turn(true, false)).toBe(true);
      expect(f.renderer.getPageTurnKey?.()).toBe('2');
    } finally {
      f.controller.dispose();
    }
  });

  it('does not create a previous sheet when the reader clamps navigation at the first page', async () => {
    const f = fixture();
    const key = f.renderer.getPageTurnKey!;
    const navigate = f.navigate.getMockImplementation()!;
    f.renderer.getPageTurnKey = (delta = 0) => (delta < 0 ? null : key(delta));
    f.navigate.mockImplementation(async (forward) => {
      if (forward) await navigate(forward);
    });
    try {
      expect(await f.controller.turn(false, false)).toBe(false);
      expect(f.call.mock.calls.filter(([args]) => args.op === 'start')).toHaveLength(0);
      expect(await f.controller.turn(true, false)).toBe(true);
      expect(
        f.call.mock.calls.filter(([args]) => args.op === 'start').map(([args]) => args.key),
      ).toEqual(['1']);
      expect(f.navigate.mock.calls).toEqual([[false], [true]]);
    } finally {
      f.controller.dispose();
    }
  });

  it('rechecks the book boundary when a queued tap reaches the reader', async () => {
    const f = fixture();
    const key = f.renderer.getPageTurnKey!;
    Object.defineProperty(f.renderer, 'atEnd', { get: () => key() === '2' });
    try {
      const results = await Promise.all([
        f.controller.turn(true, false),
        f.controller.turn(true, false),
        f.controller.turn(true, false),
      ]);
      expect(results).toEqual([true, false, false]);
      expect(f.navigate.mock.calls).toEqual([[true]]);
    } finally {
      f.controller.dispose();
    }
  });

  it('animates every tap in a burst without dropping turns during preparation', async () => {
    const f = fixture();
    try {
      await f.controller.prepareCapture('curl');
      const results = await Promise.all([
        f.controller.turn(true, false),
        f.controller.turn(true, false),
        f.controller.turn(false, false),
      ]);
      expect(results).toEqual([true, true, true]);
      expect(f.navigate.mock.calls).toEqual([[true], [true], [false]]);
      expect(f.call.mock.calls.filter(([args]) => args.op === 'animate')).toHaveLength(3);
      expect(
        f.call.mock.calls.filter(([args]) => args.op === 'start').map(([args]) => args.key),
      ).toEqual(['1', '2', '3']);
      const starts = f.call.mock.calls
        .filter(([args]) => args.op === 'start')
        .map(([args]) => args.turnId);
      const completed = f.call.mock.calls
        .filter(([args]) => args.op === 'complete')
        .map(([args]) => args.turnId);
      expect(completed).toEqual(starts.slice(0, 2));
    } finally {
      f.controller.dispose();
    }
  });

  it('marks a swipe released before start separately from missing native touch tracking', async () => {
    const f = fixture();
    try {
      await f.controller.prepareCapture('curl');
      const begun = f.controller.beginDrag(true, false);
      f.controller.moveDrag(1, 0.5);
      const ended = f.controller.endDrag(true);
      await begun;
      await ended;
      expect(f.call.mock.calls.find(([args]) => args.op === 'start')?.[0]).toMatchObject({
        released: true,
      });
    } finally {
      f.controller.dispose();
    }
  });
  it('keeps commands tied to their own turn when the next swipe interrupts a settling sheet', async () => {
    const f = fixture();
    let complete!: (result: NativePaperResult) => void;
    let settling = false;
    try {
      await f.controller.prepareCapture('curl');
      await f.controller.beginDrag(true, false);
      f.call.mockImplementation(async (args) => {
        if (args.op === 'animate' && !settling) {
          settling = true;
          return new Promise<NativePaperResult>((resolve) => {
            complete = resolve;
          });
        }
        if (args.op === 'complete') complete({});
        return {};
      });
      const first = f.controller.endDrag(true);
      await vi.waitFor(() => expect(settling).toBe(true));
      expect(await f.controller.beginDrag(false, false)).toBe(true);
      await first;
      await f.controller.endDrag(true);
      const commands = f.call.mock.calls.map(([args]) => args);
      const turns = commands.filter((args) => args.op === 'start').map((args) => args.turnId);
      expect(turns).toHaveLength(2);
      expect(turns[0]).not.toBe(turns[1]);
      expect(commands.find((args) => args.op === 'complete')?.turnId).toBe(turns[0]);
      expect(commands.filter((args) => args.op === 'finish').map((args) => args.turnId)).toEqual(
        turns,
      );
      expect(f.navigate.mock.calls).toEqual([[true], [false]]);
    } finally {
      f.controller.dispose();
    }
  });
  it('retries a programmatic turn after a failed start', async () => {
    const f = fixture();
    try {
      await f.controller.prepareCapture('curl');
      f.call.mockRejectedValueOnce(new Error('interrupted native frame'));
      await expect(f.controller.turn(true, false)).rejects.toThrow('interrupted native frame');
      expect(await f.controller.turn(true, false)).toBe(true);
      expect(f.navigate).toHaveBeenCalledExactlyOnceWith(true);
    } finally {
      f.controller.dispose();
    }
  });
  it('does not roll a cancelled cold section back twice when final presentation fails', async () => {
    const f = fixture();
    const key = f.renderer.getPageTurnKey!;
    f.renderer.getPageTurnKey = (delta = 0) => (delta ? null : key(0));
    try {
      await f.controller.beginDrag(true, false, 'curl');
      f.call.mockImplementation(async ({ op }) => {
        if (op === 'finish') throw new Error('presentation failed');
        return { touchTracked: true };
      });
      await expect(f.controller.endDrag(false)).rejects.toThrow('presentation failed');
      expect(f.navigate.mock.calls).toEqual([[true], [false]]);
      expect(f.controller.active).toBe(false);
    } finally {
      f.controller.dispose();
    }
  });
  it('releases a failed native scene and permits the next gesture', async () => {
    const f = fixture();
    try {
      await f.controller.prepareCapture('curl');
      f.call.mockImplementationOnce(async () => {
        throw new Error('native frame failed');
      });
      await expect(f.controller.beginDrag(true, false, 'curl')).rejects.toThrow(
        'native frame failed',
      );
      expect(f.controller.active).toBe(false);
      expect(f.navigate).not.toHaveBeenCalled();
      expect(await f.controller.beginDrag(true, false, 'curl')).toBe(true);
      await f.controller.endDrag(true);
      expect(f.navigate).toHaveBeenCalledExactlyOnceWith(true);
      expect(f.renderer.removeAttribute).toHaveBeenCalledWith('data-native-paper-commit');
    } finally {
      f.controller.dispose();
    }
  });

  it('restores a cold section when the gesture is cancelled', async () => {
    const f = fixture();
    const key = f.renderer.getPageTurnKey!;
    f.renderer.getPageTurnKey = (delta = 0) => (delta ? null : key(0));
    try {
      expect(await f.controller.beginDrag(true, false, 'curl')).toBe(true);
      expect(f.navigate).toHaveBeenNthCalledWith(1, true);
      await f.controller.endDrag(false);
      expect(f.navigate).toHaveBeenNthCalledWith(2, false);
      expect(f.controller.active).toBe(false);
      expect(f.events.at(-1)).toBe('finish');
      expect(f.capture).not.toHaveBeenCalled();
    } finally {
      f.controller.dispose();
    }
  });
  it('keeps page pixels native and commits only after native animation finishes', async () => {
    const f = fixture();
    try {
      expect(await f.controller.prepareCapture('curl')).toBe(true);
      const preparedCalls = f.call.mock.calls.length;
      expect(await f.controller.beginDrag(true, false, 'curl')).toBe(true);
      expect(f.call.mock.calls.slice(preparedCalls).map(([args]) => args.op)).not.toContain(
        'cover',
      );
      f.controller.moveDrag(0.4, 0.6);
      expect(f.navigate).not.toHaveBeenCalled();
      await f.controller.endDrag(true);
      expect(f.capture).not.toHaveBeenCalled();
      expect(f.navigate).toHaveBeenCalledExactlyOnceWith(true);
      expect(f.events.indexOf('animate')).toBeLessThan(f.events.indexOf('navigate'));
      expect(f.events.indexOf('navigate')).toBeLessThan(f.events.lastIndexOf('finish'));
    } finally {
      f.controller.dispose();
    }
  });

  it('cancels a resident sheet without navigating or transferring a screenshot', async () => {
    const f = fixture();
    try {
      await f.controller.prepareCapture('curl');
      await f.controller.beginDrag(false, false, 'curl');
      f.controller.moveDrag(0.3, 0.5);
      await f.controller.endDrag(false);
      expect(f.navigate).not.toHaveBeenCalled();
      expect(f.capture).not.toHaveBeenCalled();
      expect(f.events.at(-1)).toBe('finish');
    } finally {
      f.controller.dispose();
    }
  });

  it('reuses an in-flight matching warm-up capture and hands off the cover without idle/recapture', async () => {
    const f = fixture();
    let releaseSecondCapture!: (result: NativePaperResult) => void;
    let captureCount = 0;
    const baseCall = f.call.getMockImplementation()!;
    f.call.mockImplementation(async (args) => {
      if (args.op === 'capture' && ++captureCount === 2) {
        f.events.push('capture');
        return await new Promise<NativePaperResult>((resolve) => {
          releaseSecondCapture = resolve;
        });
      }
      return baseCall(args);
    });
    try {
      const warming = f.controller.prepareCapture('curl');
      await vi.waitFor(() => expect(captureCount).toBe(2));

      // Dragging toward page '2' while page '2' is mid-capture must NOT abort or wait for idle.
      const dragging = f.controller.beginDrag(true, false, 'curl');
      releaseSecondCapture({ ready: true });

      expect(await warming).toBe(true);
      expect(await dragging).toBe(true);

      const capturedKeys = f.call.mock.calls
        .filter(([args]) => args.op === 'capture')
        .map(([args]) => args.key);
      expect(capturedKeys).toEqual(['1', '2']);
      expect(f.call.mock.calls.some(([args]) => args.op === 'abortCapture')).toBe(false);
      expect(f.events).not.toContain('idle');
      expect(f.events.indexOf('cover')).toBeLessThan(f.events.indexOf('start'));
      expect(f.call.mock.calls.filter(([args]) => args.op === 'cover')).toHaveLength(1);

      await f.controller.endDrag(true);
    } finally {
      f.controller.dispose();
    }
  });

  // The touch starts the capture of the page on screen, and the turn needs that
  // page as well. Taking it again made the curl start late (#9718).
  describe('a turn that starts while the page on screen is captured', () => {
    const start = async (
      touch: boolean,
      forward: boolean,
      during: NativePaperCommand['op'] = 'capture',
    ) => {
      const f = fixture();
      let release!: (result: NativePaperResult) => void;
      const baseCall = f.call.getMockImplementation()!;
      f.call.mockImplementation(async (args) => {
        if (args.op === during && !release) {
          f.events.push(args.op);
          return await new Promise<NativePaperResult>((resolve) => {
            release = resolve;
          });
        }
        return baseCall(args);
      });
      try {
        if (touch) f.controller.retainPreparedCapture();
        const warming = f.controller.prepareCapture('curl');
        await vi.waitFor(() => expect(release).toBeTypeOf('function'));

        const dragging = f.controller.beginDrag(forward, false, 'curl');
        release({ ready: true });
        await warming;
        expect(await dragging).toBe(true);
        const captures = f.call.mock.calls.flatMap(([args]) =>
          args.op === 'capture' ? [args.key] : args.op === 'abortCapture' ? ['abort'] : [],
        );
        await f.controller.endDrag(true);
        return captures;
      } finally {
        f.controller.dispose();
      }
    };

    it('uses the capture that the touch started', async () => {
      expect(await start(true, true)).toEqual(['1', '2']);
    });

    it('uses the capture of an idle warm-up, which previews no page before the turn', async () => {
      expect(await start(false, false)).toEqual(['1', '0']);
    });

    it('still stops a warm-up that is past that page', async () => {
      expect(await start(false, false, 'cover')).toEqual(['1', '0']);
    });
  });

  it('binds data-native-turn-frozen strictly to the turning host cell during start..settling and thaws on navigate/error', async () => {
    const f = fixture();
    const frozenAtOp: Record<string, string | undefined> = {};
    let frozenAtNavigate: string | undefined;
    const baseCall = f.call.getMockImplementation()!;
    f.call.mockImplementation(async (args) => {
      const res = await baseCall(args);
      frozenAtOp[args.op] = document.body.dataset['nativeTurnFrozen'];
      return res;
    });
    const baseNavigate = f.navigate.getMockImplementation()!;
    f.navigate.mockImplementation(async (forward) => {
      frozenAtNavigate = document.body.dataset['nativeTurnFrozen'];
      await baseNavigate(forward);
    });
    try {
      await f.controller.prepareCapture('curl');
      expect(document.body.dataset['nativeTurnFrozen']).toBeUndefined();

      expect(await f.controller.beginDrag(true, false, 'curl')).toBe(true);
      expect(document.body.dataset['nativeTurnFrozen']).toBe('true');
      // Document root must stay untouched so sibling parallel-view readers are not hidden.
      expect(document.documentElement.dataset['nativeTurnFrozen']).toBeUndefined();

      await f.controller.endDrag(true);
      expect(frozenAtOp['capture']).toBeUndefined();
      expect(frozenAtOp['animate']).toBe('true');
      expect(frozenAtNavigate).toBeUndefined();
      expect(frozenAtOp['finish']).toBeUndefined();
      expect(document.body.dataset['nativeTurnFrozen']).toBeUndefined();

      // Also clears cleanly when animate itself fails (rejecting animate specifically, not cover).
      let frozenWhenAnimateRejected: string | undefined;
      f.call.mockImplementation(async (args) => {
        if (args.op === 'animate') {
          frozenWhenAnimateRejected = document.body.dataset['nativeTurnFrozen'];
          throw new Error('animate failed');
        }
        return baseCall(args);
      });
      await expect(f.controller.turn(true, false, 'curl')).rejects.toThrow('animate failed');
      expect(frozenWhenAnimateRejected).toBe('true');
      expect(document.body.dataset['nativeTurnFrozen']).toBeUndefined();
    } finally {
      delete document.body.dataset['nativeTurnFrozen'];
      f.controller.dispose();
    }
  });

  it('suppresses op: move IPC before start resolves and replays the buffered drag pose once start settles with touchTracked: false', async () => {
    const f = fixture();
    let releaseStart!: (result: NativePaperResult) => void;
    const baseCall = f.call.getMockImplementation()!;
    f.call.mockImplementation(async (args) => {
      if (args.op === 'start') {
        f.events.push('start');
        return await new Promise<NativePaperResult>((resolve) => {
          releaseStart = resolve;
        });
      }
      return baseCall(args);
    });
    try {
      await f.controller.prepareCapture('curl');
      f.call.mockClear();
      const dragging = f.controller.beginDrag(true, false, 'curl');
      await vi.waitFor(() =>
        expect(f.call.mock.calls.some(([args]) => args.op === 'start')).toBe(true),
      );

      // Move calls before start resolves must only buffer session state, not emit op: move IPCs.
      f.controller.moveDrag(0.35, 0.5);
      await new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
      expect(f.call.mock.calls.some(([args]) => args.op === 'move')).toBe(false);

      // Once start resolves with touchTracked: false, the buffered pose (0.35) is replayed
      // even if the user holds still without further moveDrag calls.
      releaseStart({ ready: true, touchTracked: false });
      expect(await dragging).toBe(true);
      await vi.waitFor(() =>
        expect(
          f.call.mock.calls.some(([args]) => args.op === 'move' && args.progress === 0.35),
        ).toBe(true),
      );

      f.controller.moveDrag(0.55, 0.6);
      await vi.waitFor(() =>
        expect(
          f.call.mock.calls.some(([args]) => args.op === 'move' && args.progress === 0.55),
        ).toBe(true),
      );

      await f.controller.endDrag(false);
    } finally {
      f.controller.dispose();
    }
  });

  it('says where the finger went down, which native has not seen for a first touch', async () => {
    const f = fixture();
    const baseCall = f.call.getMockImplementation()!;
    f.call.mockImplementation(async (args) => ({ ...(await baseCall(args)), touchTracked: false }));
    const sent = (op: string) => f.call.mock.calls.findLast(([args]) => args.op === op)?.[0];
    try {
      const dragging = f.controller.beginDrag(true, false, 'curl');
      f.controller.moveDrag(0.1, 0.5, 0.7);
      expect(await dragging).toBe(true);
      expect(sent('start')).toMatchObject({ progress: 0.1, row: 0.7 });
      f.controller.moveDrag(0.3, 0.55, 0.7);
      await vi.waitFor(() => expect(sent('move')).toMatchObject({ progress: 0.3, row: 0.7 }));
      await f.controller.endDrag(false);
    } finally {
      f.controller.dispose();
    }
  });

  it('repeats where the finger went down when it moved while the turn was starting', async () => {
    const f = fixture();
    let releaseStart!: (result: NativePaperResult) => void;
    const baseCall = f.call.getMockImplementation()!;
    f.call.mockImplementation((args) =>
      args.op === 'start' ? new Promise((resolve) => (releaseStart = resolve)) : baseCall(args),
    );
    const sent = (op: string) => f.call.mock.calls.findLast(([args]) => args.op === op)?.[0];
    try {
      const dragging = f.controller.beginDrag(true, false, 'curl');
      await vi.waitFor(() => expect(sent('start')).toBeDefined());
      f.controller.moveDrag(0.35, 0.5, 0.2);
      releaseStart({ ready: true, touchTracked: false });
      expect(await dragging).toBe(true);
      await vi.waitFor(() => expect(sent('move')).toMatchObject({ progress: 0.35, row: 0.2 }));
      await f.controller.endDrag(false);
    } finally {
      f.controller.dispose();
    }
  });

  it('does not freeze the host when start resolves after dispose', async () => {
    const f = fixture();
    let releaseStart!: (result: NativePaperResult) => void;
    const baseCall = f.call.getMockImplementation()!;
    f.call.mockImplementation(async (args) => {
      if (args.op === 'start') {
        return await new Promise<NativePaperResult>((resolve) => {
          releaseStart = resolve;
        });
      }
      return baseCall(args);
    });
    try {
      await f.controller.prepareCapture('curl');
      const dragging = f.controller.beginDrag(true, false, 'curl');
      await vi.waitFor(() => expect(releaseStart).toBeTypeOf('function'));

      f.controller.dispose();
      releaseStart({ ready: true, touchTracked: true });
      expect(await dragging).toBe(false);
      expect(document.body.dataset['nativeTurnFrozen']).toBeUndefined();
    } finally {
      delete document.body.dataset['nativeTurnFrozen'];
      f.controller.dispose();
    }
  });

  it('reconciles resident keys when an aborted capture still returns native keys', async () => {
    const f = fixture();
    let resolveAdjacent!: (result: NativePaperResult) => void;
    let adjacentCaptures = 0;
    const baseCall = f.call.getMockImplementation()!;
    f.call.mockImplementation(async (args) => {
      if (args.op === 'capture' && args.key === '2' && ++adjacentCaptures === 1) {
        f.events.push('capture');
        return await new Promise<NativePaperResult>((resolve) => {
          resolveAdjacent = resolve;
        });
      }
      return baseCall(args);
    });
    const captures = (key: string) =>
      f.call.mock.calls.filter(([args]) => args.op === 'capture' && args.key === key).length;
    try {
      // Make page 0 resident beside page 1, then warm page 2.
      expect(await f.controller.turn(false, false, 'curl')).toBe(true);
      expect(await f.controller.turn(true, false, 'curl')).toBe(true);
      expect(captures('0')).toBe(1);
      const warm = f.controller.prepareCapture('curl');
      await vi.waitFor(() => expect(resolveAdjacent).toBeTypeOf('function'));

      // Abort warm-up by starting a backward drag (opposite direction).
      const drag = f.controller.beginDrag(false, false, 'curl');
      // Native uploaded page 2 before the abort arrived, evicting page 0. Its
      // `abortCapture` then drops page 2 again.
      resolveAdjacent({ ready: true, keys: ['1', '2'] });
      await warm;
      expect(await drag).toBe(true);
      // Page 0 was evicted, so the backward turn takes it again.
      expect(captures('0')).toBe(2);
      await f.controller.endDrag(false);

      // The aborted upload of page 2 is not resident either.
      expect(await f.controller.turn(true, false, 'curl')).toBe(true);
      expect(captures('2')).toBe(2);
    } finally {
      f.controller.dispose();
    }
  });

  // A PDF page draws its sharp layer once shown, so its sheet is retaken.
  it('keeps a refreshed page stale when an aborted warm-up returns native keys', async () => {
    const f = fixture();
    let resolveAdjacent!: (result: NativePaperResult) => void;
    const baseCall = f.call.getMockImplementation()!;
    f.call.mockImplementation(async (args) => {
      if (args.op === 'capture' && args.key === '2' && !resolveAdjacent) {
        f.events.push('capture');
        return await new Promise<NativePaperResult>((resolve) => {
          resolveAdjacent = resolve;
        });
      }
      return baseCall(args);
    });
    const captures = (key: string) =>
      f.call.mock.calls.filter(([args]) => args.op === 'capture' && args.key === key).length;
    try {
      const warm = f.controller.prepareCapture('curl');
      await vi.waitFor(() => expect(resolveAdjacent).toBeTypeOf('function'));
      expect(captures('1')).toBe(1);

      f.controller.refreshCurrentPage();
      // Native finished page 2 before the abort, and still holds the old page 1.
      resolveAdjacent({ ready: true, keys: ['1', '2'] });
      await warm;

      expect(await f.controller.turn(true, false, 'curl')).toBe(true);
      expect(captures('1')).toBe(2);
    } finally {
      f.controller.dispose();
    }
  });

  it('lowers a held cover when the turn that adopted it fails before start', async () => {
    const f = fixture();
    // Native binds the cover to the turn that raised it and drops another turn's `finish`.
    let nativeTurn = 0;
    let coverUp = false;
    f.call.mockImplementation(async (args) => {
      f.events.push(args.op);
      if (args.op === 'cover' || args.op === 'start') {
        nativeTurn = args.turnId ?? 0;
        coverUp = true;
      } else if (args.op === 'idle') {
        coverUp = false;
      } else if (args.op === 'finish') {
        if (args.turnId !== nativeTurn) return { ready: false, cancelled: true };
        if (args.keepCover) return { coverHeld: true };
        coverUp = false;
      } else if (args.op === 'capture' && args.key === '3') {
        // The queued turn cannot take its destination sheet.
        return { ready: false };
      }
      return { touchTracked: true };
    });
    try {
      await f.controller.prepareCapture('curl');
      const turns = await Promise.all([
        f.controller.turn(true, false, 'curl'),
        f.controller.turn(true, false, 'curl'),
      ]);
      expect(turns).toEqual([true, false]);
      // Only the warm-up raised a cover: the second turn adopted the held one.
      expect(f.call.mock.calls.filter(([args]) => args.op === 'cover')).toHaveLength(1);
      expect(coverUp).toBe(false);
    } finally {
      f.controller.dispose();
    }
  });

  it('warms both neighbouring pages again after a cancelled swipe', async () => {
    const f = fixture();
    try {
      // A swipe retains the prepared surface on touch-down. A DOM touch end
      // takes the drag path, which does not release it, and a cancelled
      // turn sends no relocate to release it either.
      f.controller.retainPreparedCapture();
      expect(await f.controller.beginDrag(true, false, 'curl')).toBe(true);
      await f.controller.endDrag(false);

      expect(await f.controller.prepareCapture('curl')).toBe(true);
      expect(f.call.mock.calls.some(([args]) => args.op === 'capture' && args.key === '0')).toBe(
        true,
      );
    } finally {
      f.controller.dispose();
    }
  });

  it('returns a touched page from a warm-up preview to the live page', async () => {
    const f = fixture();
    let releaseAdjacent!: (result: NativePaperResult) => void;
    const baseCall = f.call.getMockImplementation()!;
    f.call.mockImplementation(async (args) => {
      if (args.op === 'capture' && args.key === '2') {
        f.events.push('capture');
        return await new Promise<NativePaperResult>((resolve) => {
          releaseAdjacent = resolve;
        });
      }
      return baseCall(args);
    });
    // The paginator restores the live page when its preview signal aborts.
    const preview = f.renderer.previewPage!;
    let previewSignal: AbortSignal | undefined;
    f.renderer.previewPage = (forward, read, signal) => {
      previewSignal = signal;
      return preview(forward, read, signal);
    };
    try {
      const warm = f.controller.prepareCapture('curl');
      await vi.waitFor(() => expect(releaseAdjacent).toBeTypeOf('function'));
      expect(f.renderer.getPageTurnKey!()).toBe('2');

      // A finger lands while page 2 is parked under the cover, e.g. on a link.
      f.controller.retainPreparedCapture();
      expect(previewSignal?.aborted).toBe(true);
      releaseAdjacent({ ready: true });
      await warm;
      // No further preview starts under the finger.
      expect(f.call.mock.calls.some(([args]) => args.op === 'capture' && args.key === '0')).toBe(
        false,
      );
    } finally {
      f.controller.dispose();
    }
  });

  it('shows the reader again when an overlay cancels a native turn mid-drag', async () => {
    const f = fixture();
    try {
      expect(await f.controller.beginDrag(true, false, 'curl')).toBe(true);
      expect(document.body.dataset['nativeTurnFrozen']).toBe('true');

      // Native `cancel` hides its sheet while the finger is still down.
      f.block();
      f.controller.invalidatePreparedCapture();
      expect(f.events.at(-1)).toBe('cancel');
      expect(document.body.dataset['nativeTurnFrozen']).toBeUndefined();
      await f.controller.endDrag(false);
    } finally {
      delete document.body.dataset['nativeTurnFrozen'];
      f.controller.dispose();
    }
  });

  it('releases a warm-up held cover when an interrupting drag is rejected at a boundary', async () => {
    const f = fixture();
    let releaseCapture!: (result: NativePaperResult) => void;
    const baseCall = f.call.getMockImplementation()!;
    f.call.mockImplementation(async (args) => {
      if (args.op === 'capture' && args.key === '2') {
        f.events.push('capture');
        return await new Promise<NativePaperResult>((resolve) => {
          releaseCapture = resolve;
        });
      }
      return baseCall(args);
    });
    try {
      const warm = f.controller.prepareCapture('curl');
      await vi.waitFor(() => expect(releaseCapture).toBeTypeOf('function'));

      // Mark atEnd so the interrupting forward drag hands off cover, then rejects at boundary.
      (f.renderer as unknown as { atEnd: boolean }).atEnd = true;
      const drag = f.controller.beginDrag(true, false, 'curl');
      releaseCapture({ ready: true, keys: ['1', '2'] });
      await warm;
      expect(await drag).toBe(false);
      expect(f.events.at(-1)).toBe('idle');
    } finally {
      f.controller.dispose();
    }
  });

  it('re-covers on the next queued turn when native finish does not report coverHeld (e.g. iOS)', async () => {
    const f = fixture();
    // Simulate a native bridge (such as iOS) that ignores keepCover and lowers its cover on finish.
    f.call.mockImplementation(async (args) => {
      f.events.push(args.op);
      return { touchTracked: true };
    });
    try {
      await f.controller.prepareCapture('curl');
      f.call.mockClear();

      expect(
        await Promise.all([
          f.controller.turn(true, false, 'curl'),
          f.controller.turn(true, false, 'curl'),
        ]),
      ).toEqual([true, true]);

      // Turn 2 needed to capture page 3 and native did not hold the cover, so it must re-cover first.
      const ops = f.call.mock.calls.map(([args]) => args);
      const second = ops.filter((args) => args.op === 'start')[1]?.turnId;
      const cover = ops.findIndex((args) => args.op === 'cover' && args.turnId === second);
      const capture = ops.findIndex((args) => args.op === 'capture' && args.key === '3');
      expect(cover).toBeGreaterThan(-1);
      expect(cover).toBeLessThan(capture);
    } finally {
      f.controller.dispose();
    }
  });

  // Holds each `animate` until the test settles it, as a playing native sheet does.
  const holdSettles = (f: ReturnType<typeof fixture>) => {
    const settles: Array<(result: NativePaperResult) => void> = [];
    const base = f.call.getMockImplementation()!;
    f.call.mockImplementation(async (args) => {
      if (args.op !== 'animate') return base(args);
      f.events.push('animate');
      return new Promise<NativePaperResult>((resolve) => settles.push(resolve));
    });
    return settles;
  };
  // Tap twice, the second time while the first sheet still settles, and wait
  // until the second sheet settles in turn.
  const burst = async (f: ReturnType<typeof fixture>) => {
    const settles = holdSettles(f);
    const first = f.controller.turn(true, false);
    await vi.waitFor(() => expect(settles).toHaveLength(1));
    const second = f.controller.turn(true, false);
    settles[0]!({});
    expect(await first).toBe(true);
    await vi.waitFor(() => expect(settles).toHaveLength(2));
    return { second, settles };
  };
  const settleCapture = (f: ReturnType<typeof fixture>) =>
    f.call.mock.calls.find(([args]) => args.op === 'capture' && args.allowActive)?.[0];

  it('captures the page after next from the thawed cell while a burst turn settles', async () => {
    const f = fixture();
    let frozenAtCapture: string | undefined = 'not captured';
    const base = f.call.getMockImplementation()!;
    f.call.mockImplementation(async (args) => {
      if (args.op === 'capture' && args.allowActive)
        frozenAtCapture = document.body.dataset['nativeTurnFrozen'];
      return base(args);
    });
    try {
      const { second, settles } = await burst(f);
      await vi.waitFor(() => expect(settleCapture(f)?.key).toBe('4'));
      expect(frozenAtCapture).toBeUndefined();
      // The second turn's navigation was committed under its settling sheet.
      expect(f.navigate).toHaveBeenCalledTimes(2);
      settles[1]!({});
      expect(await second).toBe(true);
      expect(f.navigate).toHaveBeenCalledTimes(2);

      // The third turn starts from resident sheets.
      f.call.mockClear();
      expect(await f.controller.beginDrag(true, false)).toBe(true);
      expect(f.call.mock.calls.map(([args]) => args.op)).toEqual(['start']);
      const third = f.controller.endDrag(true);
      await vi.waitFor(() => expect(settles).toHaveLength(3));
      settles[2]!({});
      await third;
    } finally {
      f.controller.dispose();
    }
  });

  it('captures the page after next while the next queued turn waits for the settle', async () => {
    const f = fixture();
    const settles = holdSettles(f);
    try {
      // Both turns are queued before either has a scene, as with rapid taps
      // or `Promise.all` of `view.next()`.
      const first = f.controller.turn(true, false);
      const second = f.controller.turn(true, false);
      await vi.waitFor(() => expect(settleCapture(f)?.key).toBe('3'));
      f.call.mockClear();
      settles[0]!({});
      expect(await first).toBe(true);
      await vi.waitFor(() => expect(settles).toHaveLength(2));
      // The queued turn starts from resident sheets, under the held cover.
      expect(f.call.mock.calls.map(([args]) => args.op)).toEqual(['finish', 'start', 'animate']);
      settles[1]!({});
      expect(await second).toBe(true);
      expect(f.navigate).toHaveBeenCalledTimes(2);
    } finally {
      f.controller.dispose();
    }
  });

  it('leaves the page after next to the warm-up when a turn is not part of a burst', async () => {
    const f = fixture();
    const settles = holdSettles(f);
    try {
      const turn = f.controller.turn(true, false);
      await vi.waitFor(() => expect(settles).toHaveLength(1));
      await new Promise((resolve) => setTimeout(resolve, 0));
      // The sheet plays over a frozen cell that moves no page under it.
      expect(document.body.dataset['nativeTurnFrozen']).toBe('true');
      expect(f.navigate).not.toHaveBeenCalled();
      expect(settleCapture(f)).toBeUndefined();
      settles[0]!({});
      expect(await turn).toBe(true);
      expect(f.navigate).toHaveBeenCalledTimes(1);
    } finally {
      f.controller.dispose();
    }
  });

  it('captures nothing during a settle that native does not offer it for (iOS, the GL surface)', async () => {
    const f = fixture();
    const base = f.call.getMockImplementation()!;
    f.call.mockImplementation(async (args) => {
      const result = await base(args);
      return args.op === 'start' ? { ...result, canPipelineCapture: false } : result;
    });
    try {
      const { second, settles } = await burst(f);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(f.navigate).toHaveBeenCalledTimes(1);
      expect(settleCapture(f)).toBeUndefined();
      settles[1]!({});
      expect(await second).toBe(true);
      expect(f.navigate).toHaveBeenCalledTimes(2);
    } finally {
      f.controller.dispose();
    }
  });

  it('does not park the view on another page during a settle under Read Aloud or Auto Scroll', async () => {
    const f = fixture();
    f.blockPreview();
    try {
      const { second, settles } = await burst(f);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(f.navigate).toHaveBeenCalledTimes(1);
      expect(settleCapture(f)).toBeUndefined();
      settles[1]!({});
      expect(await second).toBe(true);
    } finally {
      f.controller.dispose();
    }
  });

  it('keeps the page a disposed reader navigated to under its settling sheet', async () => {
    const f = fixture();
    try {
      const { second, settles } = await burst(f);
      await vi.waitFor(() => expect(f.navigate).toHaveBeenCalledTimes(2));
      f.controller.dispose();
      settles[1]!({ cancelled: true });
      await second;
      expect(f.navigate).toHaveBeenCalledTimes(2);
    } finally {
      f.controller.dispose();
    }
  });

  it('fails a burst turn whose navigation under the settling sheet fails, without navigating again', async () => {
    const f = fixture();
    const base = f.navigate.getMockImplementation()!;
    f.navigate.mockImplementation(async (forward) => {
      if (f.navigate.mock.calls.length === 2) throw new Error('navigation failed');
      return base(forward);
    });
    try {
      const { second, settles } = await burst(f);
      await vi.waitFor(() => expect(f.navigate).toHaveBeenCalledTimes(2));
      settles[1]!({});
      await expect(second).rejects.toThrow('navigation failed');
      expect(f.navigate).toHaveBeenCalledTimes(2);
    } finally {
      f.controller.dispose();
    }
  });
});
