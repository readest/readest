// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { detectPenBackend } from '@/services/handwriting/capabilities';
import { HandwritingEditor } from '@/services/handwriting/editor';
import { HandwritingService } from '@/services/handwriting/handwritingService';

const h = vi.hoisted(() => ({
  startRawDrawing: vi.fn(async (_request?: unknown) => {}),
  stopRawDrawing: vi.fn(async () => {}),
  unregister: vi.fn(),
}));

vi.mock('@/utils/bridge', () => ({
  queryPenCapabilities: vi.fn(async () => ({ isBoox: false, rawDrawing: false, nativeInk: true })),
  startRawDrawing: (request: unknown) => h.startRawDrawing(request),
  stopRawDrawing: () => h.stopRawDrawing(),
}));
vi.mock('@tauri-apps/api/core', () => ({
  addPluginListener: async () => ({ unregister: h.unregister }),
}));
vi.mock('@/services/environment', () => ({ isTauriAppPlatform: () => true }));
vi.mock('@/utils/misc', () => ({ getOSPlatform: () => 'android' }));

const rect = { left: 0, top: 0, width: 400, height: 800 };

const sessions: HandwritingService[] = [];

const attach = async () => {
  const editor = new HandwritingEditor();
  const service = new HandwritingService(editor, 'page:1', rect, { widthFraction: 0.004 });
  sessions.push(service);
  const render = vi.fn();
  service.onNeedsRender(render);
  const el = document.createElement('div');
  el.setPointerCapture = () => {};
  await service.attach(el);
  render.mockClear();
  /** Sends a pointer event and lets its frame pass. */
  const point = async (type: string, x: number, pointerType = 'pen') => {
    const event = new PointerEvent(type, {
      pointerId: 1,
      pointerType,
      clientX: x,
      clientY: x,
      pressure: 0.5,
      buttons: type === 'pointerup' ? 0 : 1,
    });
    el.dispatchEvent(event);
    await new Promise((resolve) => requestAnimationFrame(resolve));
  };
  return { editor, service, render, point };
};

beforeEach(() => {
  vi.clearAllMocks();
  window.__READEST_IS_EINK = true;
});
afterEach(async () => {
  for (const service of sessions.splice(0)) await service.detach();
  delete window.__READEST_IS_EINK;
});

describe('detectPenBackend with native ink', () => {
  const queryNative = async () => ({ rawDrawing: false, nativeInk: true });

  it('paints ink natively on an e-ink screen only', async () => {
    const probes = { queryNative, hasPointerEvents: true };
    expect(await detectPenBackend({ ...probes, isEink: true })).toBe('native-ink');
    expect(await detectPenBackend({ ...probes, isEink: false })).toBe('pointer');
  });
});

describe('HandwritingService with native ink', () => {
  it('leaves the stroke being drawn to the native layer, then commits it', async () => {
    const { editor, service, render, point } = await attach();
    expect(h.startRawDrawing).toHaveBeenCalledWith(expect.objectContaining(rect));
    await point('pointerdown', 40);
    await point('pointermove', 200);
    expect(service.liveStrokes()).toEqual([]);
    expect(render).not.toHaveBeenCalled();
    await point('pointerup', 200);
    expect(render).toHaveBeenCalled();
    expect(editor.strokes('page:1')).toHaveLength(1);
  });

  it('still paints a finger stroke in the page', async () => {
    const { service, render, point } = await attach();
    await point('pointerdown', 40, 'touch');
    await point('pointermove', 200, 'touch');
    expect(service.liveStrokes()).toHaveLength(1);
    expect(render).toHaveBeenCalled();
  });

  it('still paints the select box in the page', async () => {
    const { service, render, point } = await attach();
    service.setSelectMode(true);
    expect(h.startRawDrawing).toHaveBeenLastCalledWith(expect.objectContaining({ erasing: true }));
    render.mockClear();
    await point('pointerdown', 40);
    await point('pointermove', 200);
    expect(service.selectBox()).not.toBeNull();
    expect(render).toHaveBeenCalled();
  });

  it('paints in the page when the native layer fails to start', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    h.startRawDrawing.mockRejectedValueOnce(new Error('WebView not ready'));
    const { service, point } = await attach();
    await point('pointerdown', 40);
    await point('pointermove', 200);
    expect(service.liveStrokes()).toHaveLength(1);
    expect(h.unregister).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('stops the native layer with the session', async () => {
    const { service } = await attach();
    await service.detach();
    expect(h.stopRawDrawing).toHaveBeenCalled();
  });

  it('does not start when drawing is turned off before the device answers', async () => {
    const service = new HandwritingService(new HandwritingEditor(), 'page:1', rect);
    const attached = service.attach(document.createElement('div'));
    await service.detach();
    await attached;
    expect(h.startRawDrawing).not.toHaveBeenCalled();
  });

  // One layer covers the window, clipped to one page: ink of a second book
  // would land along the edge of the first.
  it('paints in the pages when two books are drawn on at once', async () => {
    const left = await attach();
    h.stopRawDrawing.mockClear();
    h.startRawDrawing.mockClear();
    const right = await attach();
    expect(h.stopRawDrawing).toHaveBeenCalled();
    expect(h.startRawDrawing).not.toHaveBeenCalled();
    for (const { service, point } of [left, right]) {
      await point('pointerdown', 40);
      await point('pointermove', 200);
      expect(service.liveStrokes()).toHaveLength(1);
      await point('pointerup', 200);
    }
  });

  it('paints natively again once one book is drawn on', async () => {
    const left = await attach();
    const right = await attach();
    await left.service.detach();
    await right.service.detach();
    h.startRawDrawing.mockClear();
    await attach();
    expect(h.startRawDrawing).toHaveBeenCalledTimes(1);
  });
});
