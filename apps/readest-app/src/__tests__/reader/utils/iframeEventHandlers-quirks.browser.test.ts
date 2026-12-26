import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// readest/readest#8982: a MOBI without KF8 is loaded as HTML with no doctype,
// so its sections are in quirks mode. There the root's clientWidth is the
// root's own box: the paginator sizes it to one page and lets the columns run
// past it, across a frame as wide as all the pages.

const PAGE = { width: 300, height: 400 };

let frame: HTMLIFrameElement | null = null;
let postSpy: ReturnType<typeof vi.spyOn>;

/** A section of two pages, scrolled to its second, as the paginator shows it. */
const showSecondPage = async () => {
  frame = document.createElement('iframe');
  Object.assign(frame.style, {
    position: 'absolute',
    left: `${-PAGE.width}px`,
    top: '0',
    width: `${PAGE.width * 2}px`,
    height: `${PAGE.height}px`,
    border: '0',
  });
  const root = `width:${PAGE.width}px;height:${PAGE.height}px;column-width:${PAGE.width}px;column-gap:0;column-fill:auto;overflow:hidden`;
  const words = Array.from({ length: 160 }, (_, i) => `w${i}`).join(' ');
  const html = `<html style="${root}"><body style="margin:0;font:20px/30px sans-serif"><p style="margin:0">${words}</p></body></html>`;
  frame.src = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  const loaded = new Promise((resolve) => frame!.addEventListener('load', resolve, { once: true }));
  document.body.append(frame);
  await loaded;
  return frame.contentWindow!;
};

const click = (view: Window, clientX: number, clientY: number) =>
  ({
    button: 0,
    detail: 1,
    clientX,
    clientY,
    screenX: clientX,
    screenY: clientY,
    offsetX: 0,
    offsetY: 0,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    target: null,
    view,
    preventDefault: vi.fn(),
    stopImmediatePropagation: vi.fn(),
  }) as unknown as MouseEvent;

describe('a click in a section in quirks mode (#8982)', () => {
  beforeEach(() => {
    vi.resetModules();
    postSpy = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    frame?.remove();
    frame = null;
  });

  test('reports where it landed in the window, for the page-turn zones', async () => {
    const view = await showSecondPage();
    // The trigger: the root measures one page, the frame two.
    expect(view.document.compatMode, 'the section is in quirks mode').toBe('BackCompat');
    expect(view.document.documentElement.clientWidth, 'the root measures one page').toBe(
      PAGE.width,
    );
    const { handleClick, handleMousedown, handleMouseup } = await import(
      '@/app/reader/utils/iframeEventHandlers'
    );
    vi.useFakeTimers();

    // 50 px into the window: the left of the page shown.
    const event = click(view, PAGE.width + 50, 100);
    handleMousedown('book-1', event);
    handleMouseup('book-1', event);
    handleClick('book-1', { current: false }, false, false, event);
    vi.advanceTimersByTime(260);

    const message = postSpy.mock.calls
      .map((call: unknown[]) => call[0] as Record<string, unknown>)
      .find((m: Record<string, unknown>) => m['type'] === 'iframe-single-click');
    expect(message, 'the click is posted').toBeDefined();
    expect(message, 'the click is where it landed in the window').toMatchObject({
      windowX: 50,
      windowY: 100,
    });
  });
});
