import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import {
  CapturedPageTurn,
  CapturedTurnHost,
  type CapturedTurnStyle,
} from '@/app/reader/utils/capturedTurn';
import { curlFollowing } from '@/utils/pageCurlMesh';
import { PageCurlRenderer } from '@/utils/pageCurl';
import { PagePushRenderer } from '@/utils/pagePush';
import { PageSlideRenderer } from '@/utils/pageSlide';

// Choreography tests for the captured page-turn controller (readest#555):
// capture the page → overlay the captured bitmap → instantly navigate the
// live view underneath → animate (or scrub) the turn → dispose. Pixel-level
// curl geometry is covered by page-curl.browser.test.ts; these tests assert
// the orchestration contract against a fake host.

const W = 320;
const H = 240;

const makePngBuffer = async (color = 'rgb(200, 60, 60)'): Promise<ArrayBuffer> => {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, W, H);
  const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), 'image/png'));
  return blob.arrayBuffer();
};

describe('CapturedPageTurn (browser)', () => {
  let host: HTMLDivElement;
  let capture: ReturnType<typeof vi.fn<CapturedTurnHost['capture']>>;
  let navigate: ReturnType<typeof vi.fn<CapturedTurnHost['navigate']>>;
  let controller: CapturedPageTurn;

  const contentRect = () => new DOMRect(10, 20, W, H);
  const coverRegion = async () => async () => {};
  const slideSheet = () => host.querySelector<HTMLElement>('[data-page-slide-sheet]')!;
  const waitForPaint = () =>
    new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });

  beforeEach(async () => {
    host = document.createElement('div');
    Object.assign(host.style, {
      position: 'absolute',
      left: '0',
      top: '0',
      width: '400px',
      height: '300px',
    });
    document.body.appendChild(host);
    const png = await makePngBuffer();
    capture = vi.fn<CapturedTurnHost['capture']>().mockResolvedValue(png);
    navigate = vi.fn<CapturedTurnHost['navigate']>().mockResolvedValue(undefined);
    const hostApi: CapturedTurnHost = {
      getHostElement: () => host,
      getContentRect: contentRect,
      capture,
      navigate,
      coverRegion,
    };
    controller = new CapturedPageTurn(hostApi, { duration: 40 });
  });

  afterEach(async () => {
    controller.dispose();
    host.remove();
    // Drain deferred GPU teardown before the next test replaces RAF with
    // a controlled queue to check prepared-surface paint ordering.
    await waitForPaint();
  });

  it('captures the content rect, navigates once, and disposes after a turn', async () => {
    const ok = await controller.turn(true, false);
    expect(ok).toBe(true);
    expect(capture).toHaveBeenCalledWith({ x: 10, y: 20, width: W, height: H });
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(true);
    // Overlay fully cleaned up.
    expect(host.querySelector('canvas')).toBeNull();
  });

  it('settles a chosen Page Flip on its own physics in both directions', async () => {
    controller.dispose();
    const advance = vi.spyOn(PageCurlRenderer.prototype, 'advance');
    try {
      for (const flip of [false, true]) {
        advance.mockClear();
        controller = new CapturedPageTurn(
          {
            getHostElement: () => host,
            getContentRect: contentRect,
            capture,
            navigate,
            isPageFlip: () => flip,
          },
          { duration: 40 },
        );
        for (const forward of [true, false]) {
          navigate.mockClear();
          expect(await controller.turn(forward, false)).toBe(true);
          expect(navigate.mock.calls.map(([to]) => to)).toEqual([forward]);
          expect(host.querySelector('canvas')).toBeNull();
        }
        // A curl eases its progress; a flip steps its sheet on every frame.
        if (flip) expect(advance.mock.calls.length).toBeGreaterThan(4);
        else expect(advance).not.toHaveBeenCalled();
        controller.dispose();
      }
    } finally {
      advance.mockRestore();
    }
  });

  it('starts a prepared backward curl without capturing the previous page during the swipe', async () => {
    controller.dispose();
    const prepareAdjacent = vi.fn(
      async (): Promise<[ImageBitmap, ImageBitmap]> => [
        await createImageBitmap(new Blob([await makePngBuffer('blue')])),
        await createImageBitmap(new Blob([await makePngBuffer('green')])),
      ],
    );
    controller = new CapturedPageTurn(
      {
        getHostElement: () => host,
        getContentRect: contentRect,
        capture,
        navigate,
        prepareAdjacent,
        coverRegion,
      },
      { duration: 40 },
    );
    expect(await controller.prepareCapture()).toBe(true);
    expect(prepareAdjacent).toHaveBeenCalledOnce();
    expect(await controller.beginDrag(false, false)).toBe(true);
    expect(capture).toHaveBeenCalledTimes(1);
    // A resident scene does not need a live EPUB layout change while dragging.
    expect(navigate).not.toHaveBeenCalled();
    await controller.endDrag(true);
    expect(navigate.mock.calls.map(([forward]) => forward)).toEqual([false]);
  });

  it('cancels a resident-sheet drag without navigating the live EPUB in either direction', async () => {
    controller.dispose();
    controller = new CapturedPageTurn(
      {
        getHostElement: () => host,
        getContentRect: contentRect,
        capture,
        navigate,
        coverRegion,
        prepareAdjacent: async () => [
          await createImageBitmap(new Blob([await makePngBuffer('blue')])),
          await createImageBitmap(new Blob([await makePngBuffer('green')])),
        ],
      },
      { duration: 40 },
    );
    await controller.prepareCapture();
    await controller.beginDrag(true, false);
    controller.moveDrag(0.3, 0.5);
    await controller.endDrag(false);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('keeps a resident destination covered when a new swipe interrupts its deferred commit', async () => {
    controller.dispose();
    controller = new CapturedPageTurn(
      {
        getHostElement: () => host,
        getContentRect: contentRect,
        capture,
        navigate,
        coverRegion,
        prepareAdjacent: async () => [
          await createImageBitmap(new Blob([await makePngBuffer('blue')])),
          await createImageBitmap(new Blob([await makePngBuffer('green')])),
        ],
      },
      { duration: 5000 },
    );
    let commit!: () => void;
    navigate.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          commit = resolve;
        }),
    );
    const render = vi.spyOn(PageCurlRenderer.prototype, 'render');
    try {
      await controller.prepareCapture();
      await controller.beginDrag(true, false);
      controller.moveDrag(0.4, 0.5);
      const ending = controller.endDrag(true);
      await vi.waitFor(() => expect(render.mock.calls.at(-1)?.[0]).toBeGreaterThan(0.4));
      const next = controller.beginDrag(true, false);
      await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce());
      expect(host.querySelector('canvas')).not.toBeNull();
      expect(render.mock.calls.at(-1)?.[0]).toBe(1);
      commit();
      await ending;
      await next;
      expect(navigate).toHaveBeenCalledTimes(2);
    } finally {
      controller.dispose();
      render.mockRestore();
    }
  });

  it('returns a previous sheet around the same spine instead of switching to RTL', async () => {
    const render = vi.spyOn(PageCurlRenderer.prototype, 'render');
    try {
      expect(await controller.beginDrag(false, false, 'curl')).toBe(true);
      controller.moveDrag(0.4, 0.5);
      expect(render.mock.calls.at(-1)?.[2]).toBe(false);
      expect(capture).toHaveBeenCalledTimes(2);
      expect(navigate).toHaveBeenCalledWith(false);
      await controller.endDrag(false);
      expect(navigate.mock.calls.map(([forward]) => forward)).toEqual([false, true]);
    } finally {
      render.mockRestore();
    }
  });

  it('restores the current page if the returning sheet cannot be captured', async () => {
    capture
      .mockResolvedValueOnce(await makePngBuffer())
      .mockRejectedValueOnce(new Error('previous frame unavailable'));
    await expect(controller.beginDrag(false, false, 'curl')).rejects.toThrow(
      'previous frame unavailable',
    );
    expect(navigate.mock.calls.map(([forward]) => forward)).toEqual([false, true]);
    expect(host.querySelector('canvas')).toBeNull();
  });

  it('finishes backward navigation on the previous texture before removing the overlay', async () => {
    capture
      .mockResolvedValueOnce(await makePngBuffer('rgb(200, 60, 60)'))
      .mockResolvedValueOnce(await makePngBuffer('rgb(20, 80, 200)'));
    const finalPixels: number[][] = [];
    const original = PageCurlRenderer.prototype.render;
    const render = vi.spyOn(PageCurlRenderer.prototype, 'render').mockImplementation(function (
      this: PageCurlRenderer,
      progress,
      grab,
      rtl,
    ) {
      original.call(this, progress, grab, rtl);
      if (progress === 1) finalPixels.push(this.readPixel(W / 2, H / 2));
    });
    try {
      expect(await controller.beginDrag(false, false, 'curl')).toBe(true);
      controller.moveDrag(0.95, 0.5);
      await controller.endDrag(true);
      expect(finalPixels).toEqual([[20, 80, 200, 255]]);
      expect(navigate.mock.calls.map(([forward]) => forward)).toEqual([false]);
      expect(host.querySelector('canvas')).toBeNull();
    } finally {
      render.mockRestore();
    }
  });

  it('notifies the host after the covering frame is mounted and before navigation', async () => {
    const onCovered = vi.fn<NonNullable<CapturedTurnHost['onCovered']>>(async (style) => {
      expect(style).toBe('curl');
      expect(host.querySelector('canvas')).not.toBeNull();
      expect(navigate).not.toHaveBeenCalled();
    });
    const covered = new CapturedPageTurn({
      getHostElement: () => host,
      getContentRect: contentRect,
      capture,
      onCovered,
      navigate,
    });

    expect(await covered.beginDrag(true, false)).toBe(true);
    expect(onCovered).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledOnce();
    covered.dispose();
  });

  it('records host state before starting the native snapshot', async () => {
    const order: string[] = [];
    const onBeforeCapture = vi.fn(() => {
      order.push('before');
    });
    const orderedCapture = vi.fn<CapturedTurnHost['capture']>(async (rect) => {
      order.push('capture');
      return capture(rect);
    });
    const prepared = new CapturedPageTurn({
      getHostElement: () => host,
      getContentRect: contentRect,
      capture: orderedCapture,
      onBeforeCapture,
      navigate,
    });

    expect(await prepared.beginDrag(true, false)).toBe(true);
    expect(order).toEqual(['before', 'capture']);
    prepared.dispose();
  });

  it('pre-mounts a renderer-ready snapshot without recapturing at turn time', async () => {
    expect(await controller.prepareCapture('slide')).toBe(true);
    expect(capture).toHaveBeenCalledTimes(1);
    const overlay = host.querySelector<HTMLElement>('[data-captured-turn-prepared="true"]');
    expect(overlay).not.toBeNull();
    expect(overlay?.parentElement).toBe(host);
    expect(overlay?.getAttribute('aria-hidden')).toBe('true');
    expect(overlay?.style.pointerEvents).toBe('none');
    expect(Number(overlay?.style.opacity)).toBeGreaterThan(0);
    expect(Number(overlay?.style.opacity)).toBeLessThan(1);

    expect(await controller.turn(true, false, 'slide')).toBe(true);
    expect(capture).toHaveBeenCalledTimes(1);
  });

  it('reuses the same painted surface identity when a drag claims it', async () => {
    const onCovered = vi.fn<NonNullable<CapturedTurnHost['onCovered']>>();
    const prepared = new CapturedPageTurn({
      getHostElement: () => host,
      getContentRect: contentRect,
      capture,
      onCovered,
      navigate,
    });
    expect(await prepared.prepareCapture('slide')).toBe(true);
    const overlay = host.querySelector<HTMLElement>('[data-captured-turn-prepared="true"]')!;
    const canvas = overlay.querySelector('canvas');
    await waitForPaint();

    expect(await prepared.beginDrag(true, false, 'slide')).toBe(true);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(host.querySelector<HTMLElement>('[data-captured-turn-prepared="false"]')).toBe(overlay);
    expect(overlay.querySelector('canvas')).toBe(canvas);
    expect(onCovered).toHaveBeenCalledWith('slide', true);

    await prepared.endDrag(false);
    prepared.dispose();
  });

  it('prepares and reuses one non-preserved WebGL surface for Curl', async () => {
    expect(await controller.prepareCapture('curl')).toBe(true);
    const overlay = host.querySelector<HTMLElement>('[data-captured-turn-prepared="true"]')!;
    const canvas = overlay.querySelector('canvas')!;
    const gl = canvas.getContext('webgl')!;
    expect(gl.getContextAttributes()?.preserveDrawingBuffer).toBe(false);
    await waitForPaint();

    expect(await controller.beginDrag(true, false, 'curl')).toBe(true);
    expect(capture).toHaveBeenCalledOnce();
    expect(overlay.querySelector('canvas')).toBe(canvas);
    expect(canvas.getContext('webgl')).toBe(gl);

    await controller.endDrag(false);
  });

  it('reuses the GPU context across completed turns while uploading the new page', async () => {
    capture.mockResolvedValueOnce(await makePngBuffer('rgb(200, 60, 60)'));
    expect(await controller.beginDrag(true, false, 'curl')).toBe(true);
    const first = host.querySelector('canvas')!;
    await controller.endDrag(true);
    capture.mockResolvedValueOnce(await makePngBuffer('rgb(20, 80, 200)'));
    expect(await controller.beginDrag(true, false, 'curl')).toBe(true);
    const second = host.querySelector('canvas')!;
    expect(second).toBe(first);
    const gl = second.getContext('webgl')!;
    const pixel = new Uint8Array(4);
    gl.readPixels(second.width / 2, second.height / 2, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    expect([...pixel]).toEqual([20, 80, 200, 255]);
    expect(capture).toHaveBeenCalledTimes(2);
    await controller.endDrag(true);
  });

  it('does not render more device pixels than its captured page contains', async () => {
    vi.stubGlobal('devicePixelRatio', 2.75);
    try {
      const snapshot = document.createElement('canvas');
      snapshot.width = W * 2;
      snapshot.height = H * 2;
      capture.mockResolvedValueOnce(await createImageBitmap(snapshot));
      expect(await controller.beginDrag(true, false, 'curl')).toBe(true);
      const canvas = host.querySelector('canvas')!;
      expect(canvas.width).toBe(W * 2);
      expect(canvas.height).toBe(H * 2);
      await controller.endDrag(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('releases a recycled GPU context when its reader is disposed', async () => {
    expect(await controller.beginDrag(true, false, 'curl')).toBe(true);
    const gl = host.querySelector('canvas')!.getContext('webgl')!;
    await controller.endDrag(true);
    expect(gl.isContextLost()).toBe(false);
    controller.dispose();
    await vi.waitFor(() => expect(gl.isContextLost()).toBe(true));
  });

  it.each([
    'push',
    'slide',
  ] as const)('coalesces %s touch bursts once per display frame', async (style) => {
    expect(await controller.beginDrag(true, false, style)).toBe(true);
    const render = vi.spyOn(
      style === 'push' ? PagePushRenderer.prototype : PageSlideRenderer.prototype,
      'render',
    );
    try {
      for (let i = 1; i <= 10; i++) controller.moveDrag(i / 20, 0.5);
      expect(render).not.toHaveBeenCalled();
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      expect(render).toHaveBeenCalledOnce();
      expect(render).toHaveBeenLastCalledWith(0.5, { x: 1, y: 0.5 }, false);
      await controller.endDrag(true);
    } finally {
      render.mockRestore();
    }
  });

  it('coalesces Curl touch bursts into one display frame using the latest position', async () => {
    expect(await controller.beginDrag(true, false, 'curl')).toBe(true);
    const render = vi.spyOn(PageCurlRenderer.prototype, 'render');
    try {
      for (let i = 1; i <= 10; i++) controller.moveDrag(i / 20, 0.5);
      expect(render).not.toHaveBeenCalled();
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      expect(render).toHaveBeenCalledOnce();
      const { progress, grabY } = curlFollowing(W, H, 0.5, 0.5, 0.5, true, 1);
      expect(render).toHaveBeenLastCalledWith(progress, { x: 1, y: grabY }, false);
      await controller.endDrag(true);
    } finally {
      render.mockRestore();
    }
  });

  it('recaptures Curl when an idle prepared WebGL context is no longer usable', async () => {
    expect(await controller.prepareCapture('curl')).toBe(true);
    const preparedCanvas = host.querySelector<HTMLCanvasElement>(
      '[data-captured-turn-prepared="true"] canvas',
    )!;
    const gl = preparedCanvas.getContext('webgl')!;
    const contextLost = vi.spyOn(gl, 'isContextLost').mockReturnValue(true);

    try {
      expect(await controller.beginDrag(true, false, 'curl')).toBe(true);
      expect(capture).toHaveBeenCalledTimes(2);
      const activeCanvas = host.querySelector<HTMLCanvasElement>(
        '[data-captured-turn-prepared="false"] canvas',
      );
      expect(activeCanvas).not.toBe(preparedCanvas);
      await controller.endDrag(false);
    } finally {
      contextLost.mockRestore();
    }
  });

  it('recaptures Slide when an idle prepared 2D context was lost', async () => {
    expect(await controller.prepareCapture('slide')).toBe(true);
    const preparedCanvas = host.querySelector<HTMLCanvasElement>(
      '[data-captured-turn-prepared="true"] canvas',
    )!;
    preparedCanvas.dispatchEvent(new Event('contextlost', { cancelable: true }));

    expect(await controller.beginDrag(true, false, 'slide')).toBe(true);
    expect(capture).toHaveBeenCalledTimes(2);
    const activeCanvas = host.querySelector<HTMLCanvasElement>(
      '[data-captured-turn-prepared="false"] canvas',
    );
    expect(activeCanvas).not.toBe(preparedCanvas);

    await controller.endDrag(false);
  });

  it('aborts before navigation when a prepared Curl context is lost after claim', async () => {
    const onCancelled = vi.fn<NonNullable<CapturedTurnHost['onCancelled']>>();
    const guarded = new CapturedPageTurn({
      getHostElement: () => host,
      getContentRect: contentRect,
      capture,
      onCancelled,
      navigate,
    });
    expect(await guarded.prepareCapture('curl')).toBe(true);
    const preparedCanvas = host.querySelector<HTMLCanvasElement>(
      '[data-captured-turn-prepared="true"] canvas',
    )!;
    const gl = preparedCanvas.getContext('webgl')!;
    const contextLost = vi
      .spyOn(gl, 'isContextLost')
      .mockReturnValueOnce(false)
      .mockReturnValue(true);

    try {
      await expect(guarded.beginDrag(true, false, 'curl')).rejects.toThrow(
        'renderer became unavailable',
      );
      expect(onCancelled).toHaveBeenCalledWith('curl');
      expect(navigate).not.toHaveBeenCalled();
      expect(host.querySelector('[data-captured-turn-prepared]')).toBeNull();
    } finally {
      contextLost.mockRestore();
      guarded.dispose();
    }
  });

  it('does not report a prepared surface as painted before its two RAFs complete', async () => {
    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    const onCovered = vi.fn<NonNullable<CapturedTurnHost['onCovered']>>();
    const prepared = new CapturedPageTurn({
      getHostElement: () => host,
      getContentRect: contentRect,
      capture,
      onCovered,
      navigate,
    });
    try {
      expect(await prepared.prepareCapture('slide')).toBe(true);
      expect(frames).toHaveLength(1);

      expect(await prepared.beginDrag(true, false, 'slide')).toBe(true);
      expect(onCovered).toHaveBeenCalledWith('slide', false);
    } finally {
      prepared.dispose();
      raf.mockRestore();
    }
  });

  it('falls back to a live capture after the prepared snapshot is invalidated', async () => {
    expect(await controller.prepareCapture('slide')).toBe(true);
    const oldOverlay = host.querySelector<HTMLElement>('[data-captured-turn-prepared="true"]')!;
    controller.invalidatePreparedCapture();
    expect(oldOverlay.isConnected).toBe(false);
    expect(host.querySelector('[data-captured-turn-prepared]')).toBeNull();

    expect(await controller.turn(true, false, 'slide')).toBe(true);
    expect(capture).toHaveBeenCalledTimes(2);
  });

  it('never mounts a prepared surface that was invalidated while capture was in flight', async () => {
    const png = await makePngBuffer();
    let resolveCapture!: (image: ArrayBuffer) => void;
    capture.mockImplementationOnce(
      () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveCapture = resolve;
        }),
    );

    const warming = controller.prepareCapture('slide');
    await vi.waitFor(() => expect(capture).toHaveBeenCalledOnce());
    controller.invalidatePreparedCapture();
    resolveCapture(png);

    expect(await warming).toBe(false);
    expect(host.querySelector('[data-captured-turn-prepared]')).toBeNull();
  });

  it('cancels only an in-flight warm-up without dropping a completed clean surface', async () => {
    expect(await controller.prepareCapture('slide')).toBe(true);
    const cleanOverlay = host.querySelector<HTMLElement>('[data-captured-turn-prepared="true"]')!;

    controller.invalidatePendingPreparedCapture();

    expect(cleanOverlay.isConnected).toBe(true);
    expect(await controller.beginDrag(true, false, 'slide')).toBe(true);
    expect(capture).toHaveBeenCalledOnce();
    await controller.endDrag(false);
  });

  it('discards an in-flight warm-up after a transient overlay invalidation', async () => {
    const png = await makePngBuffer();
    let resolveCapture!: (image: ArrayBuffer) => void;
    capture.mockImplementationOnce(
      () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveCapture = resolve;
        }),
    );

    const warming = controller.prepareCapture('slide');
    await vi.waitFor(() => expect(capture).toHaveBeenCalledOnce());
    controller.invalidatePendingPreparedCapture();
    resolveCapture(png);

    expect(await warming).toBe(false);
    expect(host.querySelector('[data-captured-turn-prepared]')).toBeNull();
  });

  it('does not abort a cold turn when only warm-up generation changes', async () => {
    const png = await makePngBuffer();
    let resolveCapture!: (image: ArrayBuffer) => void;
    capture.mockImplementationOnce(
      () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveCapture = resolve;
        }),
    );

    const beginning = controller.beginDrag(true, false, 'slide');
    await vi.waitFor(() => expect(capture).toHaveBeenCalledOnce());
    controller.invalidatePendingPreparedCapture();
    resolveCapture(png);

    expect(await beginning).toBe(true);
    expect(navigate).toHaveBeenCalledOnce();
    await controller.endDrag(false);
  });

  it('restores transient host chrome before revealing or navigating', async () => {
    const order: string[] = [];
    const filteredCapture = vi.fn<CapturedTurnHost['capture']>(async (rect) => {
      order.push('capture');
      return capture(rect);
    });
    const filteredNavigate = vi.fn<CapturedTurnHost['navigate']>(async () => {
      order.push('navigate');
    });
    const filtered = new CapturedPageTurn({
      getHostElement: () => host,
      getContentRect: contentRect,
      preparePixelCapture: () => {
        order.push('filter');
        return () => {
          order.push('restore');
        };
      },
      capture: filteredCapture,
      navigate: filteredNavigate,
    });

    expect(await filtered.beginDrag(true, false, 'slide')).toBe(true);
    expect(order).toEqual(['filter', 'capture', 'restore', 'navigate']);
    await filtered.endDrag(false);
    filtered.dispose();
  });

  it('does not mount or navigate when a blocking overlay opens during a cold capture', async () => {
    const png = await makePngBuffer();
    let captureAllowed = true;
    let resolveCapture!: (image: ArrayBuffer) => void;
    const deferredCapture = vi.fn<CapturedTurnHost['capture']>(
      () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveCapture = resolve;
        }),
    );
    const guarded = new CapturedPageTurn({
      getHostElement: () => host,
      getContentRect: contentRect,
      capture: deferredCapture,
      isCaptureAllowed: () => captureAllowed,
      navigate,
    });

    const beginning = guarded.beginDrag(true, false, 'slide');
    await vi.waitFor(() => expect(deferredCapture).toHaveBeenCalledOnce());
    captureAllowed = false;
    guarded.invalidatePreparedCapture();
    resolveCapture(png);

    expect(await beginning).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
    expect(host.querySelector('[data-captured-turn-prepared]')).toBeNull();
    guarded.dispose();
  });

  it('does not reuse a prepared renderer for a different turn style', async () => {
    expect(await controller.prepareCapture('slide')).toBe(true);
    const slideOverlay = host.querySelector<HTMLElement>('[data-captured-turn-prepared="true"]')!;

    expect(await controller.beginDrag(true, false, 'curl')).toBe(true);
    expect(slideOverlay.isConnected).toBe(false);
    expect(capture).toHaveBeenCalledTimes(2);
    expect(host.querySelector('canvas')?.getContext('webgl')).not.toBeNull();

    await controller.endDrag(false);
  });

  it('lets a turn reuse a matching warm-up already in flight', async () => {
    const png = await makePngBuffer();
    let resolveCapture!: (image: ArrayBuffer) => void;
    capture.mockImplementationOnce(
      () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveCapture = resolve;
        }),
    );

    const warming = controller.prepareCapture('slide');
    await vi.waitFor(() => expect(capture).toHaveBeenCalledOnce());
    const turning = controller.turn(true, false, 'slide');
    resolveCapture(png);

    expect(await warming).toBe(true);
    expect(await turning).toBe(true);
    expect(capture).toHaveBeenCalledTimes(1);
  });

  it('keeps a Curl turn visible when it claims a warm-up still in flight', async () => {
    // A rapid key press lands while the idle warm-up is capturing. The turn
    // takes that surface, so the warm-up's neighbour previews must not hide
    // it: the page would change with no sheet over it (readest#8779).
    const png = await makePngBuffer();
    let resolveCapture!: (image: ArrayBuffer) => void;
    capture.mockImplementationOnce(
      () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveCapture = resolve;
        }),
    );
    const opacityAtNavigation: string[] = [];
    navigate.mockImplementation(async () => {
      const overlay = host.querySelector<HTMLElement>('[data-captured-turn-prepared]');
      opacityAtNavigation.push(overlay?.style.opacity ?? 'none');
    });
    const previewing = new CapturedPageTurn(
      {
        getHostElement: () => host,
        getContentRect: contentRect,
        capture,
        navigate,
        prepareAdjacent: async () => [null, null],
      },
      { duration: 40 },
    );
    try {
      const warming = previewing.prepareCapture('curl');
      await vi.waitFor(() => expect(capture).toHaveBeenCalledOnce());
      const turning = previewing.turn(true, false, 'curl');
      resolveCapture(png);
      await warming;

      expect(await turning).toBe(true);
      expect(capture).toHaveBeenCalledOnce();
      expect(opacityAtNavigation).toEqual(['1']);
    } finally {
      previewing.dispose();
    }
  });

  it('does not let a late mismatched warm-up replace the active turn surface', async () => {
    const png = await makePngBuffer();
    let resolveWarmCapture!: (image: ArrayBuffer) => void;
    capture.mockImplementationOnce(
      () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveWarmCapture = resolve;
        }),
    );

    const warming = controller.prepareCapture('slide');
    await vi.waitFor(() => expect(capture).toHaveBeenCalledOnce());

    const beginning = controller.beginDrag(true, false, 'curl');
    await vi.waitFor(() => expect(capture).toHaveBeenCalledTimes(2));
    expect(await beginning).toBe(true);
    expect(host.querySelectorAll('[data-captured-turn-prepared]')).toHaveLength(1);
    expect(host.querySelector('[data-captured-turn-prepared="true"]')).toBeNull();
    expect(host.querySelector('canvas')?.getContext('webgl')).not.toBeNull();

    resolveWarmCapture(png);
    expect(await warming).toBe(false);
    expect(host.querySelectorAll('[data-captured-turn-prepared]')).toHaveLength(1);
    expect(host.querySelector('[data-captured-turn-prepared="true"]')).toBeNull();

    await controller.endDrag(false);
  });

  it('recaptures once when the reader geometry changes during a cold capture', async () => {
    const png = await makePngBuffer();
    let rect = new DOMRect(10, 20, W, H);
    let resolveFirstCapture!: (image: ArrayBuffer) => void;
    capture.mockImplementationOnce(
      () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveFirstCapture = resolve;
        }),
    );
    const resizing = new CapturedPageTurn({
      getHostElement: () => host,
      getContentRect: () => rect,
      capture,
      navigate,
    });

    const beginning = resizing.beginDrag(true, false, 'slide');
    await vi.waitFor(() => expect(capture).toHaveBeenCalledOnce());
    rect = new DOMRect(30, 40, 280, 200);
    // The real ResizeObserver invalidates the in-flight generation together
    // with updating the target rect. The retry must use the new generation.
    resizing.invalidatePreparedCapture();
    resolveFirstCapture(png);

    expect(await beginning).toBe(true);
    expect(capture).toHaveBeenNthCalledWith(2, { x: 30, y: 40, width: 280, height: 200 });
    const overlay = host.querySelector<HTMLElement>('[data-captured-turn-prepared="false"]')!;
    expect(overlay.style.left).toBe('30px');
    expect(overlay.style.top).toBe('40px');
    expect(overlay.style.width).toBe('280px');
    expect(overlay.style.height).toBe('200px');

    await resizing.endDrag(false);
    resizing.dispose();
  });

  it('does not store an idle surface after its host provider is replaced', async () => {
    const png = await makePngBuffer();
    let currentHost: HTMLElement | null = host;
    let resolveCapture!: (image: ArrayBuffer) => void;
    const deferredCapture = vi.fn<CapturedTurnHost['capture']>(
      () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveCapture = resolve;
        }),
    );
    const replacing = new CapturedPageTurn({
      getHostElement: () => currentHost,
      getContentRect: contentRect,
      capture: deferredCapture,
      navigate,
    });

    const warming = replacing.prepareCapture('slide');
    await vi.waitFor(() => expect(deferredCapture).toHaveBeenCalledOnce());
    // The stale host remains connected while React has already stopped
    // returning it for this reader cell.
    currentHost = null;
    resolveCapture(png);

    expect(await warming).toBe(false);
    expect(host.querySelector('[data-captured-turn-prepared]')).toBeNull();
    replacing.dispose();
  });

  it('aborts safely when geometry changes again during the one cold-capture retry', async () => {
    const png = await makePngBuffer();
    let rect = new DOMRect(10, 20, W, H);
    const captureResolvers: ((image: ArrayBuffer) => void)[] = [];
    capture.mockImplementation(
      () =>
        new Promise<ArrayBuffer>((resolve) => {
          captureResolvers.push(resolve);
        }),
    );
    const resizing = new CapturedPageTurn({
      getHostElement: () => host,
      getContentRect: () => rect,
      capture,
      navigate,
    });

    const beginning = resizing.beginDrag(true, false, 'slide');
    await vi.waitFor(() => expect(captureResolvers).toHaveLength(1));
    rect = new DOMRect(20, 30, 300, 220);
    captureResolvers[0]!(png);
    await vi.waitFor(() => expect(captureResolvers).toHaveLength(2));
    rect = new DOMRect(30, 40, 280, 200);
    captureResolvers[1]!(png);

    expect(await beginning).toBe(false);
    expect(capture).toHaveBeenCalledTimes(2);
    expect(navigate).not.toHaveBeenCalled();
    expect(host.querySelector('[data-captured-turn-prepared]')).toBeNull();
    resizing.dispose();
  });

  it('disposes a cold surface without navigating when its capture target disappears', async () => {
    const png = await makePngBuffer();
    let currentHost: HTMLElement | null = host;
    let resolveCapture!: (image: ArrayBuffer) => void;
    const disappearingCapture = vi.fn<CapturedTurnHost['capture']>(
      () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveCapture = resolve;
        }),
    );
    const disappearing = new CapturedPageTurn({
      getHostElement: () => currentHost,
      getContentRect: contentRect,
      capture: disappearingCapture,
      navigate,
    });

    const beginning = disappearing.beginDrag(true, false, 'slide');
    await vi.waitFor(() => expect(disappearingCapture).toHaveBeenCalledOnce());
    // The old element can remain connected briefly after the BookCell stops
    // owning it, so isConnected alone is not a sufficient lifecycle check.
    currentHost = null;
    resolveCapture(png);

    expect(await beginning).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
    expect(host.querySelector('[data-captured-turn-prepared]')).toBeNull();
    disappearing.dispose();
  });

  it('serializes speculative idle preparation across reader cells', async () => {
    const png = await makePngBuffer();
    let resolveCapture!: (image: ArrayBuffer) => void;
    capture.mockImplementationOnce(
      () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveCapture = resolve;
        }),
    );
    const warming = controller.prepareCapture('slide');
    await vi.waitFor(() => expect(capture).toHaveBeenCalledOnce());

    const otherHost = document.createElement('div');
    document.body.appendChild(otherHost);
    const otherCapture = vi
      .fn<CapturedTurnHost['capture']>()
      .mockResolvedValue(await makePngBuffer());
    const other = new CapturedPageTurn({
      getHostElement: () => otherHost,
      getContentRect: contentRect,
      capture: otherCapture,
      navigate,
    });
    try {
      expect(await other.prepareCapture('slide')).toBe(false);
      expect(otherCapture).not.toHaveBeenCalled();

      resolveCapture(png);
      expect(await warming).toBe(true);
    } finally {
      other.dispose();
      otherHost.remove();
    }
  });

  it('coalesces same-controller replacements queued behind a mismatched warm-up', async () => {
    const png = await makePngBuffer();
    const resolvers: Array<(image: ArrayBuffer) => void> = [];
    capture.mockImplementation(
      () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolvers.push(resolve);
        }),
    );

    const original = controller.prepareCapture('slide');
    await vi.waitFor(() => expect(capture).toHaveBeenCalledOnce());

    const replacementA = controller.prepareCapture('curl');
    const replacementB = controller.prepareCapture('curl');
    resolvers[0]!(png);

    await vi.waitFor(() => expect(capture).toHaveBeenCalledTimes(2));
    // Both waiters must join the one Curl replacement. The old implementation
    // let each waiter allocate and race its own full-screen renderer.
    await Promise.resolve();
    expect(capture).toHaveBeenCalledTimes(2);

    resolvers[1]!(png);
    await expect(original).resolves.toBe(true);
    await expect(replacementA).resolves.toBe(true);
    await expect(replacementB).resolves.toBe(true);
    expect(host.querySelectorAll('[data-captured-turn-prepared="true"]')).toHaveLength(1);
  });

  it('releases global preparation ownership immediately when disposed', async () => {
    let resolveCapture!: (image: ArrayBuffer) => void;
    capture.mockImplementationOnce(
      () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveCapture = resolve;
        }),
    );
    const warming = controller.prepareCapture('slide');
    await vi.waitFor(() => expect(capture).toHaveBeenCalledOnce());
    controller.dispose();

    const otherHost = document.createElement('div');
    document.body.appendChild(otherHost);
    const otherCapture = vi
      .fn<CapturedTurnHost['capture']>()
      .mockResolvedValue(await makePngBuffer());
    const other = new CapturedPageTurn({
      getHostElement: () => otherHost,
      getContentRect: contentRect,
      capture: otherCapture,
      navigate,
    });
    try {
      expect(await other.prepareCapture('slide')).toBe(true);
      expect(otherCapture).toHaveBeenCalledOnce();

      resolveCapture(await makePngBuffer());
      expect(await warming).toBe(false);
    } finally {
      other.dispose();
      otherHost.remove();
    }
  });

  it('blocks another cell from idle-preparing while a turn surface is active', async () => {
    expect(await controller.beginDrag(true, false, 'slide')).toBe(true);

    const otherHost = document.createElement('div');
    document.body.appendChild(otherHost);
    const otherCapture = vi
      .fn<CapturedTurnHost['capture']>()
      .mockResolvedValue(await makePngBuffer());
    const other = new CapturedPageTurn({
      getHostElement: () => otherHost,
      getContentRect: contentRect,
      capture: otherCapture,
      navigate,
    });
    try {
      expect(await other.prepareCapture('slide')).toBe(false);
      expect(otherCapture).not.toHaveBeenCalled();

      await controller.endDrag(false);
      expect(await other.prepareCapture('slide')).toBe(true);
      expect(otherCapture).toHaveBeenCalledOnce();
    } finally {
      other.dispose();
      otherHost.remove();
    }
  });

  it('discards a speculative surface that finishes after another turn becomes active', async () => {
    const png = await makePngBuffer();
    let resolveOtherCapture!: (image: ArrayBuffer) => void;
    const otherHost = document.createElement('div');
    document.body.appendChild(otherHost);
    const otherCapture = vi.fn<CapturedTurnHost['capture']>(
      () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveOtherCapture = resolve;
        }),
    );
    const other = new CapturedPageTurn({
      getHostElement: () => otherHost,
      getContentRect: contentRect,
      capture: otherCapture,
      navigate,
    });
    try {
      const warming = other.prepareCapture('slide');
      await vi.waitFor(() => expect(otherCapture).toHaveBeenCalledOnce());

      expect(await controller.beginDrag(true, false, 'slide')).toBe(true);
      resolveOtherCapture(png);

      expect(await warming).toBe(false);
      expect(otherHost.querySelector('[data-captured-turn-prepared]')).toBeNull();
      await controller.endDrag(false);
    } finally {
      other.dispose();
      otherHost.remove();
    }
  });

  it('discards a released touch warm-up that finishes after another turn becomes active', async () => {
    const png = await makePngBuffer();
    let resolveOtherCapture!: (image: ArrayBuffer) => void;
    const otherHost = document.createElement('div');
    document.body.appendChild(otherHost);
    const otherCapture = vi.fn<CapturedTurnHost['capture']>(
      () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveOtherCapture = resolve;
        }),
    );
    const other = new CapturedPageTurn({
      getHostElement: () => otherHost,
      getContentRect: contentRect,
      capture: otherCapture,
      navigate,
    });
    try {
      other.retainPreparedCapture();
      const warming = other.prepareCapture('slide');
      await vi.waitFor(() => expect(otherCapture).toHaveBeenCalledOnce());
      other.releasePreparedCapture();

      expect(await controller.beginDrag(true, false, 'slide')).toBe(true);
      resolveOtherCapture(png);

      expect(await warming).toBe(false);
      expect(otherHost.querySelector('[data-captured-turn-prepared]')).toBeNull();
      await controller.endDrag(false);
    } finally {
      other.dispose();
      otherHost.remove();
    }
  });

  it('evicts another cell idle surface before a programmatic cold turn', async () => {
    const otherHost = document.createElement('div');
    document.body.appendChild(otherHost);
    const otherCapture = vi
      .fn<CapturedTurnHost['capture']>()
      .mockResolvedValue(await makePngBuffer());
    const other = new CapturedPageTurn({
      getHostElement: () => otherHost,
      getContentRect: contentRect,
      capture: otherCapture,
      navigate,
    });
    try {
      expect(await other.prepareCapture('slide')).toBe(true);
      const idleOverlay = otherHost.querySelector<HTMLElement>(
        '[data-captured-turn-prepared="true"]',
      )!;

      expect(await controller.turn(true, false, 'slide')).toBe(true);

      expect(idleOverlay.isConnected).toBe(false);
      expect(capture).toHaveBeenCalledOnce();
    } finally {
      other.dispose();
      otherHost.remove();
    }
  });

  it('does not allocate a second active surface in another reader cell', async () => {
    expect(await controller.beginDrag(true, false, 'slide')).toBe(true);
    const otherHost = document.createElement('div');
    document.body.appendChild(otherHost);
    const otherCapture = vi
      .fn<CapturedTurnHost['capture']>()
      .mockResolvedValue(await makePngBuffer());
    const otherNavigate = vi.fn<CapturedTurnHost['navigate']>().mockResolvedValue(undefined);
    const other = new CapturedPageTurn({
      getHostElement: () => otherHost,
      getContentRect: contentRect,
      capture: otherCapture,
      navigate: otherNavigate,
    });
    try {
      expect(await other.turn(true, false, 'slide')).toBe(false);
      expect(otherCapture).not.toHaveBeenCalled();
      expect(otherNavigate).not.toHaveBeenCalled();
      expect(otherHost.querySelector('[data-captured-turn-prepared]')).toBeNull();
    } finally {
      await controller.endDrag(false);
      other.dispose();
      otherHost.remove();
    }
  });

  it('retains a touched surface against the one-surface global eviction budget', async () => {
    expect(await controller.prepareCapture('slide')).toBe(true);
    const retainedOverlay = host.querySelector<HTMLElement>(
      '[data-captured-turn-prepared="true"]',
    )!;
    controller.retainPreparedCapture();

    const otherHost = document.createElement('div');
    document.body.appendChild(otherHost);
    const otherCapture = vi
      .fn<CapturedTurnHost['capture']>()
      .mockResolvedValue(await makePngBuffer());
    const other = new CapturedPageTurn({
      getHostElement: () => otherHost,
      getContentRect: contentRect,
      capture: otherCapture,
      navigate,
    });
    try {
      expect(await other.prepareCapture('slide')).toBe(false);
      expect(otherCapture).not.toHaveBeenCalled();
      expect(retainedOverlay.isConnected).toBe(true);

      controller.releasePreparedCapture();
      // A real touch on the other cell may take over the idle budget; another
      // speculative timer stays serialized behind the existing warm surface.
      other.retainPreparedCapture();
      expect(await other.prepareCapture('slide')).toBe(true);
      expect(otherCapture).toHaveBeenCalledOnce();
      expect(retainedOverlay.isConnected).toBe(false);
      other.releasePreparedCapture();
    } finally {
      other.dispose();
      otherHost.remove();
    }
  });

  it('keeps a touch lease while replacing a mismatched prepared surface', async () => {
    expect(await controller.prepareCapture('slide')).toBe(true);
    controller.retainPreparedCapture();

    const png = await makePngBuffer();
    let resolveReplacement!: (image: ArrayBuffer) => void;
    capture.mockImplementationOnce(
      () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveReplacement = resolve;
        }),
    );
    const replacement = controller.prepareCapture('curl');
    await vi.waitFor(() => expect(capture).toHaveBeenCalledTimes(2));

    const otherHost = document.createElement('div');
    document.body.appendChild(otherHost);
    const otherCapture = vi
      .fn<CapturedTurnHost['capture']>()
      .mockResolvedValue(await makePngBuffer());
    const other = new CapturedPageTurn({
      getHostElement: () => otherHost,
      getContentRect: contentRect,
      capture: otherCapture,
      navigate,
    });
    try {
      expect(await other.prepareCapture('slide')).toBe(false);
      expect(otherCapture).not.toHaveBeenCalled();

      resolveReplacement(png);
      expect(await replacement).toBe(true);
    } finally {
      controller.releasePreparedCapture();
      other.dispose();
      otherHost.remove();
    }
  });

  it('falls back cleanly after a speculative warm-up failure', async () => {
    capture.mockRejectedValueOnce(new Error('warm-up failed'));

    expect(await controller.prepareCapture('slide')).toBe(false);
    expect(host.querySelector('[data-captured-turn-prepared]')).toBeNull();

    expect(await controller.beginDrag(true, false, 'slide')).toBe(true);
    expect(capture).toHaveBeenCalledTimes(2);
    await controller.endDrag(false);
  });

  it('disposes a completed prepared surface synchronously', async () => {
    expect(await controller.prepareCapture('slide')).toBe(true);
    const overlay = host.querySelector<HTMLElement>('[data-captured-turn-prepared="true"]')!;

    controller.dispose();

    expect(overlay.isConnected).toBe(false);
    await expect(controller.prepareCapture('slide')).resolves.toBe(false);
    await expect(controller.beginDrag(true, false, 'slide')).resolves.toBe(false);
  });

  it('mounts the overlay canvas over the content box while animating', async () => {
    // Slow animation so the overlay is reliably observable mid-turn.
    const slow = new CapturedPageTurn(
      { getHostElement: () => host, getContentRect: contentRect, capture, navigate },
      { duration: 5000 },
    );
    const turned = slow.turn(true, false);
    // Wait until the async capture+navigate steps have mounted the overlay.
    await vi.waitFor(() => {
      expect(host.querySelector('canvas')).not.toBeNull();
    });
    const overlay = host.querySelector('canvas')!.parentElement!;
    expect(overlay.style.left).toBe('10px');
    expect(overlay.style.top).toBe('20px');
    slow.dispose();
    await turned;
    expect(host.querySelector('canvas')).toBeNull();
  });

  it('uses the neutral eBoox paper back even when the host supplies a backdrop', async () => {
    const paper = document.createElement('canvas');
    paper.width = W;
    paper.height = H;
    const ctx = paper.getContext('2d')!;
    ctx.fillStyle = 'rgb(20, 20, 20)';
    ctx.fillRect(0, 0, W, H);
    const getBackdrop = vi.fn(() => paper);
    const withBackdrop = new CapturedPageTurn(
      { getHostElement: () => host, getContentRect: contentRect, capture, navigate, getBackdrop },
      { duration: 5000 },
    );

    expect(await withBackdrop.beginDrag(true, false)).toBe(true);
    expect(getBackdrop).not.toHaveBeenCalled();
    withBackdrop.moveDrag(0.45, 0.5);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

    // The back retains the red printing with the neutral grey paper tint,
    // independently of the separately supplied host backdrop.
    const canvas = host.querySelector('canvas')!;
    const gl = canvas.getContext('webgl')!;
    const dpr = canvas.width / W;
    const px = new Uint8Array(4);
    gl.readPixels(
      Math.round(100 * dpr),
      canvas.height - 1 - Math.round(60 * dpr),
      1,
      1,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      px,
    );
    expect(px[3]).toBe(255);
    expect(px[0]).toBeGreaterThan(100);
    expect(px[1]).toBeGreaterThan(35);
    expect(px[1]).toBeLessThan(100);
    withBackdrop.dispose();
  });

  it('uses the official WebGL mesh renderer for curl turns', async () => {
    const slow = new CapturedPageTurn(
      { getHostElement: () => host, getContentRect: contentRect, capture, navigate },
      { duration: 5000 },
    );
    const turned = slow.turn(true, false);
    await vi.waitFor(() => {
      const canvas = host.querySelector('canvas');
      expect(canvas).not.toBeNull();
      expect(canvas?.dataset['pageCurlBackend']).toBeUndefined();
      expect(canvas?.getContext('webgl')).not.toBeNull();
    });
    slow.dispose();
    await turned;
  });

  it('slides the captured page toward the spine on a forward LTR turn', async () => {
    const slow = new CapturedPageTurn(
      { getHostElement: () => host, getContentRect: contentRect, capture, navigate },
      { duration: 5000 },
    );
    const turned = slow.turn(true, false, 'slide');
    await vi.waitFor(() => {
      expect(host.querySelector('canvas')).not.toBeNull();
    });
    const canvas = host.querySelector('canvas')!;
    const sheet = slideSheet();
    // The overlay clips the exiting page to the content box like the VT slide.
    expect(sheet.parentElement!.style.overflow).toBe('hidden');
    expect(sheet.style.willChange).toBe('transform');
    expect(canvas.style.boxShadow).toBe('');
    expect(host.querySelector<HTMLElement>('[data-page-slide-shadow]')?.style.left).toBe('100%');
    await vi.waitFor(() => {
      const shift = new DOMMatrixReadOnly(getComputedStyle(sheet).transform).e;
      expect(shift).toBeLessThan(0);
    });
    slow.dispose();
    await turned;
    expect(host.querySelector('canvas')).toBeNull();
  });

  it('slides backward turns out over the outer edge (mirrored)', async () => {
    const slow = new CapturedPageTurn(
      { getHostElement: () => host, getContentRect: contentRect, capture, navigate },
      { duration: 5000 },
    );
    const turned = slow.turn(false, false, 'slide');
    await vi.waitFor(() => {
      expect(host.querySelector('canvas')).not.toBeNull();
    });
    const sheet = slideSheet();
    expect(host.querySelector<HTMLElement>('[data-page-slide-shadow]')?.style.left).toBe('-28px');
    await vi.waitFor(() => {
      const shift = new DOMMatrixReadOnly(getComputedStyle(sheet).transform).e;
      expect(shift).toBeGreaterThan(0);
    });
    slow.dispose();
    await turned;
  });

  // Push (readest#6239): the captured page slides out while the host's push
  // target — the live view, already on the incoming page — is translated in
  // beside it, so both pages move as one strip like the paginator's native push.
  it('pushes the live view in beside the outgoing page on a forward LTR turn', async () => {
    const live = document.createElement('div');
    host.appendChild(live);
    const slow = new CapturedPageTurn(
      {
        getHostElement: () => host,
        getContentRect: contentRect,
        capture,
        navigate,
        getPushTarget: () => live,
      },
      { duration: 5000 },
    );
    const turned = slow.turn(true, false, 'push');
    await vi.waitFor(() => {
      expect(host.querySelector('canvas')).not.toBeNull();
    });
    const sheet = slideSheet();
    // A strip has no overlapping sheet, so no edge shadow.
    expect(host.querySelector('[data-page-slide-shadow]')).toBeNull();
    await vi.waitFor(() => {
      const outgoing = new DOMMatrixReadOnly(getComputedStyle(sheet).transform).e;
      const incoming = new DOMMatrixReadOnly(getComputedStyle(live).transform).e;
      expect(outgoing).toBeLessThan(0);
      expect(incoming).toBeGreaterThan(0);
      // Edge to edge: the incoming page starts where the outgoing one ends.
      expect(Math.abs(incoming - (W + outgoing))).toBeLessThan(1);
    });
    slow.dispose();
    await turned;
    expect(host.querySelector('canvas')).toBeNull();
    expect(live.style.transform).toBe('');
  });

  it('does not shift the live view while a push surface is merely prepared', async () => {
    const live = document.createElement('div');
    host.appendChild(live);
    const pushing = new CapturedPageTurn(
      {
        getHostElement: () => host,
        getContentRect: contentRect,
        capture,
        navigate,
        getPushTarget: () => live,
      },
      { duration: 40 },
    );
    expect(await pushing.prepareCapture('push')).toBe(true);
    expect(host.querySelector('[data-captured-turn-prepared="true"]')).not.toBeNull();
    // The reader is idle on the current page under the warm surface.
    expect(live.style.transform).toBe('');
    pushing.dispose();
    expect(live.style.transform).toBe('');
  });

  it('leaves the live view flat after a completed push', async () => {
    const live = document.createElement('div');
    host.appendChild(live);
    const pushing = new CapturedPageTurn(
      {
        getHostElement: () => host,
        getContentRect: contentRect,
        capture,
        navigate,
        getPushTarget: () => live,
      },
      { duration: 40 },
    );
    expect(await pushing.turn(true, false, 'push')).toBe(true);
    expect(navigate).toHaveBeenCalledWith(true);
    expect(live.style.transform).toBe('');
    expect(live.getAnimations().length).toBe(0);
    pushing.dispose();
  });

  it('propagates capture failures without navigating or leaving an overlay', async () => {
    capture.mockRejectedValueOnce(new Error('no capture'));
    await expect(controller.turn(true, false)).rejects.toThrow('no capture');
    expect(navigate).not.toHaveBeenCalled();
    expect(host.querySelector('canvas')).toBeNull();
  });

  it('restores filtered host pixels when native capture rejects', async () => {
    const restorePixels = vi.fn();
    const failing = new CapturedPageTurn({
      getHostElement: () => host,
      getContentRect: contentRect,
      capture: vi.fn().mockRejectedValue(new Error('no capture')),
      preparePixelCapture: () => restorePixels,
      navigate,
    });

    await expect(failing.turn(true, false, 'slide')).rejects.toThrow('no capture');
    expect(restorePixels).toHaveBeenCalledOnce();
    expect(navigate).not.toHaveBeenCalled();
    failing.dispose();
  });

  it('restores host state and removes the overlay when instant navigation fails', async () => {
    const onCancelled = vi.fn<NonNullable<CapturedTurnHost['onCancelled']>>();
    navigate.mockRejectedValueOnce(new Error('navigation failed'));
    const failing = new CapturedPageTurn({
      getHostElement: () => host,
      getContentRect: contentRect,
      capture,
      onCancelled,
      navigate,
    });

    await expect(failing.turn(true, false)).rejects.toThrow('navigation failed');

    expect(onCancelled).toHaveBeenCalledWith('curl');
    expect(host.querySelector('canvas')).toBeNull();
    failing.dispose();
  });

  it('restores host state and removes the overlay when reverse navigation fails', async () => {
    const onCancelled = vi.fn<NonNullable<CapturedTurnHost['onCancelled']>>();
    navigate
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('reverse navigation failed'));
    const failing = new CapturedPageTurn(
      {
        getHostElement: () => host,
        getContentRect: contentRect,
        capture,
        onCancelled,
        navigate,
      },
      { duration: 1 },
    );

    expect(await failing.beginDrag(true, false)).toBe(true);
    failing.moveDrag(0.2, 0.5);
    await expect(failing.endDrag(false)).rejects.toThrow('reverse navigation failed');

    expect(onCancelled).toHaveBeenCalledWith('curl');
    expect(failing.active).toBe(false);
    expect(host.querySelector('canvas')).toBeNull();

    // A rejected cancellation must not poison the serialized turn queue.
    await expect(failing.turn(true, false)).resolves.toBe(true);
    failing.dispose();
  });

  it('drops a concurrent programmatic turn instead of queuing it', async () => {
    // A programmatic turn (key/tap/page-turner) arriving while one is still
    // running is dropped, like the paginator's #locked push turn — it does not
    // queue behind the animation. This is what keeps a spurious opposite key
    // (e.g. the echo an iOS volume press emits when the session volume resets)
    // from turning the page straight back the moment the first turn lands.
    const first = controller.turn(true, false);
    const second = controller.turn(false, false);
    await expect(second).resolves.toBe(false);
    await first;
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(true);
    expect(host.querySelector('canvas')).toBeNull();
  });

  it('does not queue a finger drag behind a running programmatic turn', async () => {
    const turning = controller.turn(true, false);

    await expect(controller.beginDrag(true, false)).resolves.toBe(false);
    await turning;

    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(true);
    expect(host.querySelector('canvas')).toBeNull();
  });

  it('runs sequential programmatic turns once the previous one settles', async () => {
    expect(await controller.turn(true, false)).toBe(true);
    expect(await controller.turn(true, false)).toBe(true);
    expect(navigate).toHaveBeenCalledTimes(2);
    expect(host.querySelector('canvas')).toBeNull();
  });

  it('scrubs a drag and navigates back when cancelled', async () => {
    const began = await controller.beginDrag(true, false);
    expect(began).toBe(true);
    expect(navigate).toHaveBeenNthCalledWith(1, true);
    expect(host.querySelector('canvas')).not.toBeNull();

    controller.moveDrag(0.3, 0.5);
    await controller.endDrag(false);
    // Cancel: back to flat, then instantly turn back under the overlay.
    expect(navigate).toHaveBeenNthCalledWith(2, false);
    expect(host.querySelector('canvas')).toBeNull();
  });

  it.each([
    'curl',
    'slide',
  ] as CapturedTurnStyle[])('notifies the host under the flat overlay when a %s drag is cancelled', async (style) => {
    const onCancelled = vi.fn(async (cancelledStyle: CapturedTurnStyle) => {
      expect(cancelledStyle).toBe(style);
      expect(navigate).toHaveBeenNthCalledWith(2, false);
      expect(host.querySelector('canvas')).not.toBeNull();
      if (cancelledStyle === 'slide') {
        expect(new DOMMatrixReadOnly(getComputedStyle(slideSheet()).transform).e).toBeCloseTo(0, 5);
      }
    });
    const cancellable = new CapturedPageTurn({
      getHostElement: () => host,
      getContentRect: contentRect,
      capture,
      onCancelled,
      navigate,
    });

    expect(await cancellable.beginDrag(true, false, style)).toBe(true);
    cancellable.moveDrag(0.3, 0.5);
    await cancellable.endDrag(false);

    expect(onCancelled).toHaveBeenCalledOnce();
    expect(host.querySelector('canvas')).toBeNull();
    cancellable.dispose();
  });

  it('scrubs a slide drag and cleans up on commit', async () => {
    const began = await controller.beginDrag(true, false, 'slide');
    expect(began).toBe(true);
    const sheet = slideSheet();
    controller.moveDrag(0.5, 0.5);
    await waitForPaint();
    expect(new DOMMatrixReadOnly(getComputedStyle(sheet).transform).e).toBeCloseTo(-W / 2, 0);
    await controller.endDrag(true);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(host.querySelector('canvas')).toBeNull();
  });

  it('keeps Curl settle on the requestAnimationFrame path', async () => {
    const paced = new CapturedPageTurn(
      { getHostElement: () => host, getContentRect: contentRect, capture, navigate },
      { duration: 1000 },
    );
    expect(await paced.beginDrag(true, false, 'curl')).toBe(true);
    paced.moveDrag(0.5, 0.5);

    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    const now = vi.spyOn(performance, 'now').mockReturnValue(0);
    try {
      const ending = paced.endDrag(true, 1.5);
      await vi.waitFor(() => expect(frames).toHaveLength(1));

      // The page's edge is where the finger let go, so more than half the turn is left.
      const { progress } = curlFollowing(W, H, 0.5, 0.5, 0.5, true, 1);
      const expectedDuration = (1000 * (1 - progress)) / 1.5;
      frames.shift()!(expectedDuration - 1);
      expect(paced.active).toBe(true);
      expect(frames).toHaveLength(1);

      frames.shift()!(expectedDuration);
      await ending;
      expect(paced.active).toBe(false);
    } finally {
      paced.dispose();
      raf.mockRestore();
      now.mockRestore();
    }
  });

  it.each([
    { progress: 0.5, velocity: 1.5, commit: true, expectedDuration: 250 },
    { progress: 0.5, velocity: 0.6, commit: true, expectedDuration: 500 / 1.5 },
    { progress: 0.8, velocity: 1.5, commit: true, expectedDuration: 100 },
    {
      progress: 0.95,
      velocity: 1.5,
      commit: true,
      expectedDuration: 1000 * Math.abs(1 - 0.95),
    },
    { progress: 0.5, velocity: -1.5, commit: true, expectedDuration: 500 },
    { progress: 0.5, velocity: -1.5, commit: false, expectedDuration: 250 },
  ] as const)('settles Slide from $progress toward commit=$commit on WAAPI at the bounded momentum duration', async ({
    progress,
    velocity,
    commit,
    expectedDuration,
  }) => {
    const paced = new CapturedPageTurn(
      { getHostElement: () => host, getContentRect: contentRect, capture, navigate },
      { duration: 1000 },
    );
    expect(await paced.beginDrag(true, false, 'slide')).toBe(true);
    paced.moveDrag(progress, 0.5);
    const sheet = slideSheet();
    const nativeAnimate = sheet.animate.bind(sheet);
    const animate = vi.spyOn(sheet, 'animate').mockImplementation((keyframes, options) => {
      const animation = nativeAnimate(keyframes, options);
      animation.pause();
      return animation;
    });
    const raf = vi.spyOn(window, 'requestAnimationFrame');
    try {
      const ending = paced.endDrag(commit, velocity);
      await vi.waitFor(() => expect(animate).toHaveBeenCalledOnce());
      const animation = animate.mock.results[0]!.value;
      const effect = animation.effect as KeyframeEffect;

      expect(Number(effect.getTiming().duration)).toBeCloseTo(expectedDuration, 5);
      expect(effect.getTiming().easing).toBe('linear');
      const keyframes = effect.getKeyframes();
      expect(keyframes).toHaveLength(33);
      expect(keyframes[0]!.offset).toBe(0);
      expect(keyframes.at(-1)!.offset).toBe(1);
      expect(raf).not.toHaveBeenCalled();

      animation.finish();
      await ending;
      expect(paced.active).toBe(false);
      if (!commit) expect(navigate).toHaveBeenLastCalledWith(false);
    } finally {
      paced.dispose();
      animate.mockRestore();
      raf.mockRestore();
    }
  });

  it('falls back to requestAnimationFrame when Slide WAAPI is unavailable', async () => {
    const paced = new CapturedPageTurn(
      { getHostElement: () => host, getContentRect: contentRect, capture, navigate },
      { duration: 1000 },
    );
    expect(await paced.beginDrag(true, false, 'slide')).toBe(true);
    paced.moveDrag(0.5, 0.5);
    const sheet = slideSheet();
    Object.defineProperty(sheet, 'animate', { value: undefined, configurable: true });

    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    const now = vi.spyOn(performance, 'now').mockReturnValue(0);
    try {
      const ending = paced.endDrag(true);
      await vi.waitFor(() => expect(frames).toHaveLength(1));
      frames.shift()!(499);
      expect(paced.active).toBe(true);
      frames.shift()!(500);
      await ending;
      expect(paced.active).toBe(false);
    } finally {
      Reflect.deleteProperty(sheet, 'animate');
      paced.dispose();
      raf.mockRestore();
      now.mockRestore();
    }
  });

  it('commits a drag without a second navigation', async () => {
    await controller.beginDrag(true, false);
    controller.moveDrag(0.7, 0.5);
    await controller.endDrag(true);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(host.querySelector('canvas')).toBeNull();
  });

  // The release's endDrag can arrive while beginDrag's async capture is still
  // in flight — after an instant-highlight release, the queued trailing
  // touchmoves race the unlock and can start a drag milliseconds before the
  // touchend. A direct no-op left the overlay stranded at progress 0 (the
  // degraded captured bitmap on screen) with the live view already turned
  // underneath, making every following turn off by one page.
  it('an endDrag racing the capture still cancels once set up (no stranded overlay)', async () => {
    const png = await makePngBuffer();
    let resolveCapture!: (png: ArrayBuffer) => void;
    capture.mockImplementationOnce(
      () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveCapture = resolve;
        }),
    );

    const began = controller.beginDrag(true, false);
    const ended = controller.endDrag(false);
    await vi.waitFor(() => expect(capture).toHaveBeenCalled());
    resolveCapture(png);
    await Promise.all([began, ended]);

    // The queued cancel navigated back and nothing is left on screen.
    expect(navigate).toHaveBeenNthCalledWith(1, true);
    expect(navigate).toHaveBeenNthCalledWith(2, false);
    expect(navigate).toHaveBeenCalledTimes(2);
    expect(host.querySelector('canvas')).toBeNull();
    expect(controller.active).toBe(false);
  });

  it('an endDrag racing the capture can also commit', async () => {
    const png = await makePngBuffer();
    let resolveCapture!: (png: ArrayBuffer) => void;
    capture.mockImplementationOnce(
      () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveCapture = resolve;
        }),
    );

    const began = controller.beginDrag(true, false);
    const ended = controller.endDrag(true);
    await vi.waitFor(() => expect(capture).toHaveBeenCalled());
    resolveCapture(png);
    await Promise.all([began, ended]);

    expect(navigate).toHaveBeenCalledTimes(1);
    expect(host.querySelector('canvas')).toBeNull();
    expect(controller.active).toBe(false);
  });

  it('finishes a fast swipe released before its snapshot is ready', async () => {
    let resolveCapture!: (image: ArrayBuffer) => void;
    const deferredCapture = new Promise<ArrayBuffer>((resolve) => {
      resolveCapture = resolve;
    });
    const rapid = new CapturedPageTurn({
      getHostElement: () => host,
      getContentRect: contentRect,
      capture: () => deferredCapture,
      navigate,
    });

    const beginning = rapid.beginDrag(true, false);
    const ending = rapid.endDrag(true);
    resolveCapture(await makePngBuffer());
    await Promise.all([beginning, ending]);

    expect(navigate).toHaveBeenCalledTimes(1);
    expect(host.querySelector('canvas')).toBeNull();
    rapid.dispose();
  });

  it('settles a pending capture from its latest buffered drag sample', async () => {
    let resolveCapture!: (image: ArrayBuffer) => void;
    const deferredCapture = new Promise<ArrayBuffer>((resolve) => {
      resolveCapture = resolve;
    });
    const rapid = new CapturedPageTurn(
      {
        getHostElement: () => host,
        getContentRect: contentRect,
        capture: () => deferredCapture,
        navigate,
      },
      { duration: 5000 },
    );

    const beginning = rapid.beginDrag(true, false, 'slide');
    rapid.moveDrag(0.75, 0.52);
    const ending = rapid.endDrag(true);
    resolveCapture(await makePngBuffer());

    await beginning;
    expect(new DOMMatrixReadOnly(getComputedStyle(slideSheet()).transform).e).toBeCloseTo(
      -W * 0.75,
      0,
    );

    // Stop the deliberately slow settle and let its promise drain.
    rapid.dispose();
    await ending;
  });

  it('finishes a released turn when the next swipe arrives instead of queuing its animation', async () => {
    const fast = new CapturedPageTurn(
      { getHostElement: () => host, getContentRect: contentRect, capture, navigate },
      { duration: 5000 },
    );
    try {
      expect(await fast.beginDrag(true, false, 'curl')).toBe(true);
      fast.moveDrag(0.2, 0.5);
      const ending = fast.endDrag(true);
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      let started = false;
      const next = fast.beginDrag(true, false, 'curl').then((ok) => {
        started = ok;
      });
      await vi.waitFor(() => expect(started).toBe(true), { timeout: 500 });
      await Promise.all([ending, next]);
      expect(navigate.mock.calls.map(([forward]) => forward)).toEqual([true, true]);
      await fast.endDrag(true, 10);
    } finally {
      fast.dispose();
    }
  });

  it('cancels an unreleased drag before starting its replacement', async () => {
    expect(await controller.beginDrag(true, false, 'slide')).toBe(true);
    controller.moveDrag(0.3, 0.5);

    // No endDrag for the first gesture: beginDrag must synthesize its cancel
    // before it captures and navigates the replacement page.
    expect(await controller.beginDrag(true, false, 'slide')).toBe(true);
    expect(navigate).toHaveBeenNthCalledWith(1, true);
    expect(navigate).toHaveBeenNthCalledWith(2, false);
    expect(navigate).toHaveBeenNthCalledWith(3, true);

    await controller.endDrag(false);
    expect(navigate).toHaveBeenNthCalledWith(4, false);
    expect(host.querySelector('canvas')).toBeNull();
  });

  it('restores a released cancelled turn before a following swipe navigates', async () => {
    expect(await controller.beginDrag(true, false, 'curl')).toBe(true);
    controller.moveDrag(0.4, 0.5);
    const cancellation = controller.endDrag(false);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    expect(await controller.beginDrag(true, false, 'curl')).toBe(true);
    await cancellation;
    expect(navigate.mock.calls.map(([forward]) => forward)).toEqual([true, false, true]);
    await controller.endDrag(true);
  });

  it('drains gestures released during capture without replaying every animation tail', async () => {
    const fast = new CapturedPageTurn(
      { getHostElement: () => host, getContentRect: contentRect, capture, navigate },
      { duration: 5000 },
    );
    const released: Promise<void>[] = [];
    let latest = Promise.resolve(false);
    try {
      for (let i = 0; i < 4; i++) {
        latest = fast.beginDrag(true, false, 'curl');
        fast.moveDrag(0.7, 0.5);
        released.push(fast.endDrag(true));
      }
      let ready = false;
      void latest.then((ok) => {
        ready = ok;
      });
      await vi.waitFor(() => expect(ready).toBe(true), { timeout: 1000 });
      expect(navigate).toHaveBeenCalledTimes(4);
    } finally {
      fast.dispose();
      await Promise.all(released);
    }
  });

  it('cancels an unreleased drag before a programmatic turn', async () => {
    expect(await controller.beginDrag(true, false, 'slide')).toBe(true);
    controller.moveDrag(0.3, 0.5);

    expect(await controller.turn(true, false, 'slide')).toBe(true);
    expect(navigate).toHaveBeenNthCalledWith(1, true);
    expect(navigate).toHaveBeenNthCalledWith(2, false);
    expect(navigate).toHaveBeenNthCalledWith(3, true);
    expect(host.querySelector('canvas')).toBeNull();
  });

  it('ignores drag samples delivered after release', async () => {
    const slow = new CapturedPageTurn(
      { getHostElement: () => host, getContentRect: contentRect, capture, navigate },
      { duration: 5000 },
    );
    expect(await slow.beginDrag(true, false, 'slide')).toBe(true);
    const sheet = slideSheet();
    slow.moveDrag(0.25, 0.5);
    const ending = slow.endDrag(true);

    slow.moveDrag(0.9, 0.5);
    await Promise.resolve();
    expect(new DOMMatrixReadOnly(getComputedStyle(sheet).transform).e).toBeCloseTo(-W * 0.25, 0);

    slow.dispose();
    await ending;
  });

  it('does not mount or navigate when disposed during capture', async () => {
    let resolveCapture!: (image: ArrayBuffer) => void;
    const deferredCapture = new Promise<ArrayBuffer>((resolve) => {
      resolveCapture = resolve;
    });
    const onCovered = vi.fn<NonNullable<CapturedTurnHost['onCovered']>>();
    const pending = new CapturedPageTurn({
      getHostElement: () => host,
      getContentRect: contentRect,
      capture: () => deferredCapture,
      onCovered,
      navigate,
    });

    const beginning = pending.beginDrag(true, false);
    await Promise.resolve();
    pending.dispose();
    resolveCapture(await makePngBuffer());

    await expect(beginning).resolves.toBe(false);
    expect(onCovered).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(host.querySelector('canvas')).toBeNull();
  });

  it('restores host state without navigating when disposed while covered', async () => {
    let releaseCovered!: () => void;
    const coveredGate = new Promise<void>((resolve) => {
      releaseCovered = resolve;
    });
    const onCovered = vi.fn<NonNullable<CapturedTurnHost['onCovered']>>(() => coveredGate);
    const onCancelled = vi.fn<NonNullable<CapturedTurnHost['onCancelled']>>();
    const pending = new CapturedPageTurn({
      getHostElement: () => host,
      getContentRect: contentRect,
      capture,
      onCovered,
      onCancelled,
      navigate,
    });

    const beginning = pending.beginDrag(true, false);
    await vi.waitFor(() => expect(onCovered).toHaveBeenCalledOnce());
    pending.dispose();
    releaseCovered();

    await expect(beginning).resolves.toBe(false);
    expect(onCancelled).toHaveBeenCalledWith('curl');
    expect(navigate).not.toHaveBeenCalled();
    expect(host.querySelector('canvas')).toBeNull();
  });

  it('still removes the overlay when disposal restoration throws synchronously', async () => {
    const pending = new CapturedPageTurn({
      getHostElement: () => host,
      getContentRect: contentRect,
      capture,
      onCancelled: () => {
        throw new Error('restore failed');
      },
      navigate,
    });

    expect(await pending.beginDrag(true, false)).toBe(true);
    expect(() => pending.dispose()).not.toThrow();
    expect(pending.active).toBe(false);
    expect(host.querySelector('canvas')).toBeNull();
  });
});

// Two-column curl (readest#6106): the outer column turns as one leaf hinged
// at the spine, and its back shows the incoming inner column. That column
// sits under the overlay, so after the instant navigation the controller
// asks the host to freeze the region's on-screen pixels natively, clips the
// overlay to the leaf side to expose the live column to the platform
// snapshot, captures it, restores the overlay, then lifts the cover.
describe('CapturedPageTurn two-column curl (browser)', () => {
  let host: HTMLDivElement;
  let png: ArrayBuffer;
  let capture: ReturnType<typeof vi.fn<CapturedTurnHost['capture']>>;
  let navigate: ReturnType<typeof vi.fn<CapturedTurnHost['navigate']>>;
  let uncover: ReturnType<typeof vi.fn<() => Promise<void>>>;
  let coverRegion: ReturnType<typeof vi.fn<NonNullable<CapturedTurnHost['coverRegion']>>>;
  let controller: CapturedPageTurn | null;

  const contentRect = () => new DOMRect(10, 20, W, H);
  const leftHalf = { x: 10, y: 20, width: W / 2, height: H };
  const rightHalf = { x: 10 + W / 2, y: 20, width: W / 2, height: H };
  const overlay = () => host.querySelector<HTMLElement>('div[aria-hidden="true"]');
  const isInner = (rect: { width: number }) => rect.width === W / 2;
  const makeController = (overrides: Partial<CapturedTurnHost> = {}, duration = 40) => {
    controller = new CapturedPageTurn(
      {
        getHostElement: () => host,
        getContentRect: contentRect,
        capture,
        navigate,
        getColumnCount: () => 2,
        coverRegion,
        ...overrides,
      },
      { duration },
    );
    return controller;
  };

  beforeEach(async () => {
    host = document.createElement('div');
    Object.assign(host.style, {
      position: 'absolute',
      left: '0',
      top: '0',
      width: '400px',
      height: '300px',
    });
    document.body.appendChild(host);
    png = await makePngBuffer();
    capture = vi.fn<CapturedTurnHost['capture']>().mockResolvedValue(png);
    navigate = vi.fn<CapturedTurnHost['navigate']>().mockResolvedValue(undefined);
    uncover = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    coverRegion = vi
      .fn<NonNullable<CapturedTurnHost['coverRegion']>>()
      .mockImplementation(async () => uncover);
    controller = null;
  });

  afterEach(() => {
    controller?.dispose();
    host.remove();
  });

  it('captures the incoming inner column under a cover after navigating', async () => {
    await makeController().turn(true, false, 'curl');
    await vi.waitFor(() => expect(uncover).toHaveBeenCalledTimes(1));

    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(true);
    expect(capture).toHaveBeenCalledTimes(2);
    expect(capture.mock.calls[0]![0]).toEqual({ x: 10, y: 20, width: W, height: H });
    // Forward, LTR: the right leaf lands on the left column.
    expect(capture.mock.calls[1]![0]).toEqual(leftHalf);
    expect(coverRegion).toHaveBeenCalledTimes(1);
    expect(coverRegion).toHaveBeenCalledWith(leftHalf);
    // navigate → cover → capture the live column → uncover.
    const order = (mock: { mock: { invocationCallOrder: number[] } }, i = 0) =>
      mock.mock.invocationCallOrder[i]!;
    expect(order(navigate)).toBeLessThan(order(coverRegion));
    expect(order(coverRegion)).toBeLessThan(order(capture, 1));
    expect(order(capture, 1)).toBeLessThan(order(uncover));
  });

  it('exposes only the leaf side of the overlay while the live column is captured', async () => {
    let clipDuringCapture: string | null = null;
    let clipAtUncover: string | null = null;
    capture.mockImplementation(async (rect) => {
      if (isInner(rect)) clipDuringCapture = overlay()?.style.clipPath ?? null;
      return png;
    });
    uncover.mockImplementation(async () => {
      clipAtUncover = overlay()?.style.clipPath ?? null;
    });
    // Hold the leaf until uncover instead of racing the 40 ms turn against
    // capture and paint frames on a loaded runner.
    const turn = makeController();
    expect(await turn.beginDrag(true, false, 'curl')).toBe(true);
    await vi.waitFor(() => expect(uncover).toHaveBeenCalledTimes(1));

    // The left (inner) column is cut away, the right leaf stays covered.
    expect(clipDuringCapture).toMatch(/^inset\(0(px)? 0(px)? 0(px)? 50%\)$/);
    // Restored before the native cover comes down.
    expect(clipAtUncover).toBe('');
    await turn.endDrag(true);
    expect(overlay()).toBeNull();
  });

  it('captures the returning spread without switching the spine side', async () => {
    await makeController().turn(false, false, 'curl');
    await vi.waitFor(() => expect(uncover).toHaveBeenCalledTimes(1));
    expect(navigate).toHaveBeenCalledWith(false);
    expect(capture.mock.calls[1]![0]).toEqual({ x: 10, y: 20, width: W, height: H });
    expect(coverRegion).toHaveBeenCalledWith({ x: 10, y: 20, width: W, height: H });
  });

  it('lands an rtl forward leaf on the right column', async () => {
    await makeController().turn(true, true, 'curl');
    await vi.waitFor(() => expect(uncover).toHaveBeenCalledTimes(1));
    expect(capture.mock.calls[1]![0]).toEqual(rightHalf);
  });

  it('turns a single column with one capture and no cover', async () => {
    await makeController({ getColumnCount: () => 1 }).turn(true, false, 'curl');
    await waitForTurnIdle();
    expect(capture).toHaveBeenCalledTimes(1);
    expect(coverRegion).not.toHaveBeenCalled();
  });

  it('leaves the slide style out of the leaf pipeline', async () => {
    await makeController().turn(true, false, 'slide');
    await waitForTurnIdle();
    expect(capture).toHaveBeenCalledTimes(1);
    expect(coverRegion).not.toHaveBeenCalled();
  });

  it('turns with a paper back where the host cannot cover', async () => {
    expect(await makeController({ coverRegion: undefined }).turn(true, false, 'curl')).toBe(true);
    await waitForTurnIdle();
    expect(capture).toHaveBeenCalledTimes(1);
  });

  it('never shows the previous page before a turn back where the host cannot cover', async () => {
    const render = vi.spyOn(PageCurlRenderer.prototype, 'render');
    try {
      for (const columns of [1, 2]) {
        for (const isPageFlip of [false, true]) {
          capture.mockClear();
          navigate.mockClear();
          render.mockClear();
          const turn = makeController({
            coverRegion: undefined,
            getColumnCount: () => columns,
            isPageFlip: () => isPageFlip,
          });
          const hidden: string[] = [];
          capture.mockImplementation(async () => {
            const shown = overlay();
            if (shown?.style.visibility === 'hidden') hidden.push(`${columns} columns`);
            return png;
          });

          expect(await turn.turn(false, false, 'curl')).toBe(true);
          await waitForTurnIdle();

          expect(hidden).toEqual([]);
          expect(capture).toHaveBeenCalledTimes(1);
          expect(navigate.mock.calls).toEqual([[false]]);
          // The old page leaves in the mirror image of a forward turn.
          const moving = render.mock.calls.filter(([progress]) => progress > 0);
          expect(moving.length).toBeGreaterThan(0);
          expect(moving.every(([, , rtl]) => rtl === true)).toBe(true);
          turn.dispose();
        }
      }
    } finally {
      render.mockRestore();
    }
  });

  it('finishes the turn and lifts the cover when the incoming capture fails', async () => {
    capture.mockImplementation(async (rect) => {
      if (isInner(rect)) throw new Error('snapshot failed');
      return png;
    });
    expect(await makeController().turn(true, false, 'curl')).toBe(true);
    await vi.waitFor(() => expect(uncover).toHaveBeenCalledTimes(1));
    expect(overlay()).toBeNull();
  });

  it('drops the incoming column when a blocking overlay opens during its capture', async () => {
    // A dialog that opens while the platform snapshot is pending is part of
    // the composited pixels. The turn keeps going, but that bitmap must never
    // reach the renderer, and the cover still comes down.
    let allowed = true;
    let finishCapture: (() => void) | null = null;
    capture.mockImplementation((rect) =>
      isInner(rect)
        ? new Promise<ArrayBuffer>((resolve) => {
            finishCapture = () => resolve(png);
          })
        : Promise.resolve(png),
    );
    const setIncoming = vi.spyOn(PageCurlRenderer.prototype, 'setIncoming');
    try {
      const turning = makeController({ isCaptureAllowed: () => allowed }).turn(true, false, 'curl');
      await vi.waitFor(() => expect(capture).toHaveBeenCalledTimes(2));
      allowed = false;
      finishCapture!();
      expect(await turning).toBe(true);
      await vi.waitFor(() => expect(uncover).toHaveBeenCalledTimes(1));
      expect(setIncoming).not.toHaveBeenCalled();
    } finally {
      setIncoming.mockRestore();
    }
  });

  it('commits the incoming column when no overlay interferes', async () => {
    const setIncoming = vi.spyOn(PageCurlRenderer.prototype, 'setIncoming');
    try {
      await makeController().turn(true, false, 'curl');
      expect(setIncoming).toHaveBeenCalledTimes(1);
      expect(setIncoming.mock.calls[0]![0]).toBeInstanceOf(ImageBitmap);
    } finally {
      setIncoming.mockRestore();
    }
  });

  // The cover lies over the column the leaf lands on, so a leaf that starts
  // before it is gone is cut at the spine and shows the old page on its back.
  it.each([
    'a tapped',
    'a released',
  ])('holds %s leaf until a slow capture of its back is done', async (kind) => {
    capture.mockImplementation(async (rect) => {
      if (isInner(rect)) await new Promise((resolve) => setTimeout(resolve, 300));
      return png;
    });
    const render = vi.spyOn(PageCurlRenderer.prototype, 'render');
    let movedUnderCover = false;
    uncover.mockImplementation(async () => {
      movedUnderCover = render.mock.calls.some(([progress]) => progress > 0);
    });
    try {
      const turn = makeController();
      if (kind === 'a tapped') {
        expect(await turn.turn(true, false, 'curl')).toBe(true);
      } else {
        expect(await turn.beginDrag(true, false, 'curl')).toBe(true);
        await turn.endDrag(true);
      }
      expect(uncover).toHaveBeenCalledTimes(1);
      expect(movedUnderCover).toBe(false);
      expect(render.mock.calls.some(([progress]) => progress > 0)).toBe(true);
    } finally {
      render.mockRestore();
    }
  });

  // Windows and Linux put each cover in a window of its own, so one left by a
  // drag that was let go would lie over the next turn.
  it("removes a cancelled drag's cover before the next turn starts", async () => {
    const uncoveredAtCapture: number[] = [];
    capture.mockImplementation(async (rect) => {
      if (isInner(rect)) await new Promise((resolve) => setTimeout(resolve, 300));
      else uncoveredAtCapture.push(uncover.mock.calls.length);
      return png;
    });
    const turn = makeController();
    expect(await turn.beginDrag(true, false, 'curl')).toBe(true);
    await vi.waitFor(() => expect(capture).toHaveBeenCalledTimes(2));
    const cancelled = turn.endDrag(false);
    expect(await turn.turn(false, false, 'curl')).toBe(true);
    await cancelled;
    // The drag's old page, then the next turn's old and previous pages.
    expect(uncoveredAtCapture).toEqual([0, 1, 1]);
    expect(uncover).toHaveBeenCalledTimes(2);
  });

  it('lifts the cover when the turn is disposed mid-capture', async () => {
    let finishCapture: (() => void) | null = null;
    capture.mockImplementation((rect) =>
      isInner(rect)
        ? new Promise<ArrayBuffer>((resolve) => {
            finishCapture = () => resolve(png);
          })
        : Promise.resolve(png),
    );
    const turning = makeController().turn(true, false, 'curl');
    await vi.waitFor(() => expect(capture).toHaveBeenCalledTimes(2));
    controller!.dispose();
    finishCapture!();
    await turning;
    await vi.waitFor(() => expect(uncover).toHaveBeenCalledTimes(1));
    expect(overlay()).toBeNull();
  });

  const waitForTurnIdle = () => new Promise<void>((resolve) => setTimeout(resolve, 150));
});

// The two-sided curl in one-page mode (readest#10040): the page the leaf turns
// to and the one facing it are captured behind a native cover before it moves,
// and the live view turns once the leaf has landed.
describe('CapturedPageTurn two-sided curl (browser)', () => {
  let host: HTMLDivElement;
  let controller: CapturedPageTurn | null;
  let log: string[];
  let setSpread: MockInstance<PageCurlRenderer['setSpread']>;
  const RECT = { x: 10, y: 20, width: W, height: H };

  const makeController = (
    spread: ReturnType<NonNullable<CapturedTurnHost['getSpreadTurn']>>,
    overrides: Partial<CapturedTurnHost> = {},
    duration = 40,
  ) => {
    let shown = 'current';
    controller = new CapturedPageTurn(
      {
        getHostElement: () => host,
        getContentRect: () => new DOMRect(10, 20, W, H),
        capture: async (rect) => {
          expect(rect).toEqual(RECT);
          const hidden = host.querySelector<HTMLElement>('div[aria-hidden="true"]');
          log.push(`capture ${shown}${hidden?.style.visibility === 'hidden' ? ' exposed' : ''}`);
          return makePngBuffer();
        },
        navigate: async (forward) => {
          log.push(`navigate ${forward ? 'on' : 'back'}`);
        },
        coverRegion: async () => {
          log.push('cover');
          return async () => {
            log.push('uncover');
          };
        },
        getSpreadTurn: () => spread,
        previewPage: async (forward, capture, pages) => {
          shown = `${forward ? '+' : '-'}${pages}`;
          try {
            return await capture();
          } finally {
            shown = 'current';
          }
        },
        ...overrides,
      },
      { duration },
    );
    return controller;
  };

  beforeEach(() => {
    log = [];
    controller = null;
    setSpread = vi.spyOn(PageCurlRenderer.prototype, 'setSpread');
    host = document.createElement('div');
    Object.assign(host.style, { position: 'absolute', width: '400px', height: '300px' });
    document.body.appendChild(host);
  });

  afterEach(() => {
    controller?.dispose();
    setSpread.mockRestore();
    host.remove();
  });

  it.each([
    [true, '+', 'on'],
    [false, '-', 'back'],
  ])('captures both pages under a cover and turns the view last (forward: %s)', async (forward, sign, to) => {
    await makeController({ kind: 'leaf', facing: 'x' }).turn(forward, false, 'curl');
    expect(log).toEqual([
      'capture current',
      'cover',
      `capture ${sign}1 exposed`,
      `capture ${sign}2 exposed`,
      'uncover',
      `navigate ${to}`,
    ]);
    expect(setSpread).toHaveBeenCalledExactlyOnceWith(
      'leaf',
      forward,
      expect.any(ImageBitmap),
      expect.any(ImageBitmap),
    );
    expect(host.querySelector('canvas')).toBeNull();
  });

  it('pans within a spread, from a surface prepared for the way the reader goes', async () => {
    const attach = vi.spyOn(PagePushRenderer.prototype, 'attach');
    try {
      const turn = makeController({ kind: 'pan', facing: null });
      expect(await turn.prepareCapture('curl')).toBe(true);
      expect(await turn.turn(true, false, 'curl')).toBe(true);
      expect(attach).toHaveBeenCalledOnce();
      expect(log).toEqual(['capture current', 'navigate on']);
      expect(setSpread).not.toHaveBeenCalled();
    } finally {
      attach.mockRestore();
    }
  });

  it('captures one page where the other side is blank', async () => {
    await makeController({ kind: 'stop', facing: null }).turn(true, false, 'curl');
    expect(log).toEqual([
      'capture current',
      'cover',
      'capture +1 exposed',
      'uncover',
      'navigate on',
    ]);
    expect(setSpread.mock.calls[0]![3]).toBeNull();
  });

  it('leaves the view alone when a drag is let go', async () => {
    const turn = makeController({ kind: 'leaf', facing: 'x' });
    expect(await turn.beginDrag(true, false, 'curl')).toBe(true);
    turn.moveDrag(0.3, 0.5);
    await turn.endDrag(false);
    expect(log.filter((entry) => entry.startsWith('navigate'))).toEqual([]);
    expect(host.querySelector('canvas')).toBeNull();
  });

  it('does not move the leaf before its pages are there', async () => {
    const render = vi.spyOn(PageCurlRenderer.prototype, 'render');
    try {
      const turn = makeController({ kind: 'leaf', facing: 'x' });
      const beginning = turn.beginDrag(true, false, 'curl');
      setSpread.mockImplementationOnce(() => {
        expect(render.mock.calls.every(([progress]) => progress === 0)).toBe(true);
      });
      turn.moveDrag(0.3, 0.5);
      await vi.waitFor(() => expect(log).toContain('capture +1 exposed'));
      turn.moveDrag(0.4, 0.5);
      await beginning;
      expect(setSpread).toHaveBeenCalledOnce();
      expect(render.mock.calls.at(-1)![0]).toBeGreaterThan(0);
    } finally {
      render.mockRestore();
    }
  });

  it('curls one-sided when the next page cannot be previewed', async () => {
    const turn = makeController({ kind: 'leaf', facing: 'x' }, { previewPage: async () => null });
    expect(await turn.turn(true, false, 'curl')).toBe(true);
    expect(setSpread).not.toHaveBeenCalled();
    expect(log).toEqual(['capture current', 'cover', 'uncover', 'navigate on']);
  });

  it.each([
    true,
    false,
  ])('curls one-sided when only the facing page cannot be previewed (forward: %s)', async (forward) => {
    const render = vi.spyOn(PageCurlRenderer.prototype, 'render');
    try {
      const turn = makeController(
        { kind: 'leaf', facing: 'x' },
        { previewPage: async (_forward, capture, pages) => (pages === 1 ? capture() : null) },
      );
      expect(await turn.turn(forward, false, 'curl')).toBe(true);
      expect(setSpread).not.toHaveBeenCalled();
      expect(log).toContain(`navigate ${forward ? 'on' : 'back'}`);
      expect(render.mock.calls.at(-1)![0]).toBeGreaterThan(0.9);
    } finally {
      render.mockRestore();
    }
  });

  it('curls one-sided where the host cannot tell the page or cover it', async () => {
    expect(await makeController(null).turn(true, false, 'curl')).toBe(true);
    expect(
      await makeController({ kind: 'leaf', facing: 'x' }, { coverRegion: undefined }).turn(
        true,
        false,
        'curl',
      ),
    ).toBe(true);
    expect(setSpread).not.toHaveBeenCalled();
    expect(log).toEqual(['capture current', 'navigate on', 'capture current', 'navigate on']);
  });
});
