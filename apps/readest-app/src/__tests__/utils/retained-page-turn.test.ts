// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Renderer } from '@/types/view';
import { RetainedPageTurn } from '@/app/reader/utils/retainedPageTurn';

let controller: RetainedPageTurn;
let renderer: Renderer;
let allowed: boolean;
let frames: FrameRequestCallback[];
const capture = vi.fn();
const navigate = vi.fn();
const committed = vi.fn();
const api = {
  preparePageTurn: vi.fn(async () => true),
  beginPageTurn: vi.fn(async () => true),
  movePageTurn: vi.fn(),
  endPageTurn: vi.fn(async (commit: boolean) => commit),
  cancelPageTurn: vi.fn(),
};
beforeEach(() => {
  vi.clearAllMocks();
  allowed = true;
  frames = [];
  api.beginPageTurn.mockImplementation(async () => true);
  api.endPageTurn.mockImplementation(async (commit) => commit);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.push(callback);
    return frames.length;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  renderer = Object.assign(document.createElement('div'), api) as unknown as Renderer;
  controller = new RetainedPageTurn(
    {
      getHostElement: () => null,
      getContentRect: () => null,
      capture,
      navigate,
      isCaptureAllowed: () => allowed,
    },
    { renderer, enabled: () => true, call: vi.fn(async () => ({})) },
    committed,
  );
});
afterEach(() => {
  controller.dispose();
  vi.unstubAllGlobals();
});

describe('retained page-turn controller', () => {
  it('prepares both neighbours without capturing or navigating', async () => {
    expect(await controller.prepareCapture('push')).toBe(true);
    expect(api.preparePageTurn.mock.calls).toEqual([[true], [false]]);
    expect(capture).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });
  // A tap ends its turn at once. A release that came before the turn existed was
  // lost, and the native sheet stayed over the page the reader had turned to.
  it.each(['slide', 'curl'] as const)('settles a tapped %s', async (style) => {
    let page = 1;
    const ops: string[] = [];
    const tapped = new RetainedPageTurn(
      {
        getHostElement: () => document.body,
        getContentRect: () => new DOMRect(0, 0, 360, 780),
        capture,
        navigate: async () => void page++,
      },
      {
        renderer: Object.assign(document.createElement('div'), api, {
          getPageTurnKey: (delta = 0) => String(page + delta),
        }) as unknown as Renderer,
        enabled: () => true,
        call: async ({ op }) => {
          ops.push(op);
          return {};
        },
      },
      committed,
    );
    try {
      for (const turned of [2, 3]) {
        ops.length = 0;
        expect(await tapped.turn(true, false, style)).toBe(true);
        expect(ops.filter((op) => ['start', 'animate', 'finish'].includes(op))).toEqual([
          'start',
          'animate',
          'finish',
        ]);
        expect(page).toBe(turned);
        expect(tapped.active).toBe(false);
        expect(document.body.dataset['nativeTurnFrozen']).toBeUndefined();
      }
    } finally {
      tapped.dispose();
    }
  });
  // An edge drag of a zoomed page still settles when the next swipe is over.
  it('settles a slide flicked while a push still settles', async () => {
    let settle = (_: boolean) => {};
    api.endPageTurn.mockImplementationOnce(() => new Promise<boolean>((done) => (settle = done)));
    const ops: string[] = [];
    let page = 1;
    const flicked = new RetainedPageTurn(
      {
        getHostElement: () => document.body,
        getContentRect: () => new DOMRect(0, 0, 360, 780),
        capture,
        navigate: async () => void page++,
      },
      {
        renderer: Object.assign(document.createElement('div'), api, {
          getPageTurnKey: (delta = 0) => String(page + delta),
        }) as unknown as Renderer,
        enabled: () => true,
        call: async ({ op }) => {
          ops.push(op);
          return {};
        },
      },
      committed,
    );
    try {
      await flicked.beginDrag(true, false, 'push');
      const pushed = flicked.endDrag(true);
      const began = flicked.beginDrag(true, false, 'slide');
      const ended = flicked.endDrag(true);
      await Promise.resolve();
      expect(ops).not.toContain('start');
      settle(true);
      await pushed;
      expect(await began).toBe(true);
      await ended;
      expect(ops.slice(-2)).toEqual(['animate', 'finish']);
      expect(flicked.active).toBe(false);
    } finally {
      flicked.dispose();
    }
  });
  it('coalesces touch samples and commits the actual views', async () => {
    expect(await controller.beginDrag(true, false, 'push')).toBe(true);
    api.movePageTurn.mockClear();
    controller.moveDrag(0.2, 0.5);
    controller.moveDrag(0.4, 0.5);
    controller.moveDrag(0.7, 0.5);
    expect(api.movePageTurn).not.toHaveBeenCalled();
    frames[0]!(16);
    expect(api.movePageTurn).toHaveBeenCalledExactlyOnceWith(0.7);
    await controller.endDrag(true);
    expect(api.endPageTurn).toHaveBeenCalledExactlyOnceWith(true, expect.any(Number));
    expect(committed).toHaveBeenCalledOnce();
    expect(capture).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });
  // A comic's wide page read by halves has no retained turn (#9233), and the
  // swipe after the one landing on it can be waiting already.
  it.each([
    ['released', 1],
    ['dragged back', 0],
    ['interrupted by an overlay', 0],
  ])('turns a split page only when a waiting swipe is released (%s)', async (swipe, turns) => {
    let settle!: () => void;
    api.endPageTurn.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        settle = resolve;
      });
      Object.assign(renderer, { beginPageTurn: undefined });
      return true;
    });
    await controller.beginDrag(true, false, 'push');
    const landing = controller.endDrag(true);
    const next = controller.beginDrag(true, false, 'push');
    await vi.waitFor(() => expect(settle).toBeDefined());
    settle();
    await landing;
    await next;
    // The finger is still down.
    expect(navigate).not.toHaveBeenCalled();
    if (swipe.startsWith('interrupted')) {
      allowed = false;
      controller.invalidatePreparedCapture();
      allowed = true;
    }
    await controller.endDrag(swipe !== 'dragged back');
    expect(navigate.mock.calls).toEqual(Array(turns).fill([true]));
    expect(controller.active).toBe(false);
  });
  it('buffers a quick release until the incoming view is ready', async () => {
    let ready!: (value: boolean) => void;
    api.beginPageTurn.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          ready = resolve;
        }),
    );
    const beginning = controller.beginDrag(true, false, 'push');
    await Promise.resolve();
    controller.moveDrag(0.8, 0.5);
    const ending = controller.endDrag(true);
    expect(api.endPageTurn).not.toHaveBeenCalled();
    ready(true);
    await beginning;
    await ending;
    expect(api.movePageTurn).toHaveBeenLastCalledWith(0.8);
    expect(api.endPageTurn).toHaveBeenCalledWith(true, expect.any(Number));
    expect(committed).toHaveBeenCalledOnce();
  });
  it('leaves the active page unchanged when the finger turns back', async () => {
    await controller.beginDrag(true, false, 'push');
    controller.moveDrag(0.3, 0.5);
    await controller.endDrag(false);
    expect(api.endPageTurn).toHaveBeenCalledWith(false, expect.any(Number));
    expect(committed).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });
  it('keeps following a drag through routine capture invalidation', async () => {
    await controller.beginDrag(true, false, 'push');
    controller.invalidatePreparedCapture();
    expect(api.cancelPageTurn).not.toHaveBeenCalled();
    await controller.endDrag(true);
    expect(committed).toHaveBeenCalledOnce();
  });
  it.each([
    false,
    true,
  ])('only cancels a settling turn when interaction is blocked (%s)', async (blocked) => {
    let finish!: (commit: boolean) => void;
    api.endPageTurn.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    await controller.beginDrag(true, false, 'push');
    const ending = controller.endDrag(true);
    await vi.waitFor(() => expect(api.endPageTurn).toHaveBeenCalledOnce());
    allowed = !blocked;
    api.cancelPageTurn.mockImplementationOnce(() => finish(false));
    controller.invalidatePreparedCapture();
    finish(!blocked);
    await ending;
    expect(api.cancelPageTurn).toHaveBeenCalledTimes(blocked ? 1 : 0);
    expect(committed).toHaveBeenCalledTimes(blocked ? 0 : 1);
  });
  it('does not commit if an overlay cancels the interaction', async () => {
    await controller.beginDrag(true, false, 'push');
    allowed = false;
    controller.invalidatePreparedCapture();
    await controller.endDrag(true);
    expect(api.cancelPageTurn).toHaveBeenCalled();
    expect(committed).not.toHaveBeenCalled();
  });
  it('does not revive a turn that was disposed during preparation', async () => {
    let ready!: (value: boolean) => void;
    api.beginPageTurn.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          ready = resolve;
        }),
    );
    const beginning = controller.beginDrag(true, false, 'push');
    await Promise.resolve();
    controller.dispose();
    api.cancelPageTurn.mockClear();
    ready(true);
    expect(await beginning).toBe(false);
    expect(api.cancelPageTurn).not.toHaveBeenCalled();
    expect(committed).not.toHaveBeenCalled();
  });
});
