import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';

// The handlers keep module-level state (last click time, long-hold timer,
// mouse-button state), so each test re-imports the module fresh.
const importHandlers = () => import('@/app/reader/utils/iframeEventHandlers');

function mouseEvent(overrides: Partial<MouseEvent> = {}): MouseEvent {
  return {
    button: 0,
    screenX: 100,
    screenY: 100,
    clientX: 100,
    clientY: 100,
    offsetX: 10,
    offsetY: 10,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    target: null,
    preventDefault: vi.fn(),
    stopImmediatePropagation: vi.fn(),
    ...overrides,
  } as unknown as MouseEvent;
}

function touchPoint(screenX: number, screenY: number): Touch {
  return { clientX: screenX, clientY: screenY, screenX, screenY } as Touch;
}

function touchEvent(touches: Touch[], changedTouches: Touch[] = touches): TouchEvent {
  return {
    touches: touches as unknown as TouchList,
    changedTouches: changedTouches as unknown as TouchList,
    timeStamp: 0,
    preventDefault: vi.fn(),
  } as unknown as TouchEvent;
}

function postedTypes(spy: ReturnType<typeof vi.spyOn>): string[] {
  return spy.mock.calls.map((call: unknown[]) => (call[0] as { type: string }).type);
}

describe('iframeEventHandlers click gestures', () => {
  let postSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    postSpy = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test('double-click then drag (button held) does not post iframe-single-click (#4524)', async () => {
    const { handleClick, handleMousedown, handleMouseup } = await importHandlers();
    const doubleClickDisabled = { current: false };

    // First click of the double-click: full down/up/click cycle.
    handleMousedown('book-1', mouseEvent());
    handleMouseup('book-1', mouseEvent());
    handleClick('book-1', doubleClickDisabled, false, false, mouseEvent());

    // The second click begins shortly after and is HELD while the user drags
    // to extend the native word selection — so only mousedown fires, no
    // mouseup/click yet.
    vi.advanceTimersByTime(110);
    handleMousedown('book-1', mouseEvent());

    // Advancing past the double-click window fires the first click's deferred
    // single-click timer. With the button still held, it must be suppressed
    // (otherwise the page turns mid-selection).
    vi.advanceTimersByTime(260);

    expect(postedTypes(postSpy)).not.toContain('iframe-single-click');
  });

  test('a normal single click still posts iframe-single-click after the threshold', async () => {
    const { handleClick, handleMousedown, handleMouseup } = await importHandlers();
    const doubleClickDisabled = { current: false };

    handleMousedown('book-1', mouseEvent());
    handleMouseup('book-1', mouseEvent());
    handleClick('book-1', doubleClickDisabled, false, false, mouseEvent());

    vi.advanceTimersByTime(260);

    expect(postedTypes(postSpy)).toContain('iframe-single-click');
  });

  test('a single click carries its main-window position, for ink hit-testing', async () => {
    const { handleClick, handleMousedown, handleMouseup } = await importHandlers();
    const view = {
      frameElement: {
        getBoundingClientRect: () => ({ left: 40, top: 30, width: 200, height: 400 }),
      },
      innerWidth: 200,
      innerHeight: 400,
    } as unknown as Window;

    handleMousedown('book-1', mouseEvent({ view }));
    handleMouseup('book-1', mouseEvent({ view }));
    handleClick('book-1', { current: false }, false, false, mouseEvent({ view }));
    vi.advanceTimersByTime(260);

    const msg = postSpy.mock.calls
      .map((call: unknown[]) => call[0] as Record<string, unknown>)
      .find((m: Record<string, unknown>) => m['type'] === 'iframe-single-click');
    expect(msg).toMatchObject({ windowX: 140, windowY: 130 });
  });

  test('a single click tells where it was tapped, and where that point is once the page has moved', async () => {
    const { handleClick, handleMousedown, handleMouseup } = await importHandlers();
    let left = 40;
    const view = {
      frameElement: {
        getBoundingClientRect: () => ({ left, top: 30, width: 200, height: 400 }),
      },
      innerWidth: 200,
      innerHeight: 400,
    } as unknown as Window;

    // The page before it is still turning, and moves on by a page's width
    // while the click waits for a double-click.
    handleMousedown('book-1', mouseEvent({ view }));
    handleMouseup('book-1', mouseEvent({ view }));
    handleClick('book-1', { current: false }, false, false, mouseEvent({ view }));
    left -= 200;
    vi.advanceTimersByTime(260);

    const msg = postSpy.mock.calls
      .map((call: unknown[]) => call[0] as Record<string, unknown>)
      .find((m: Record<string, unknown>) => m['type'] === 'iframe-single-click');
    // The side to turn to goes by the tap; handwriting is hit where the page is now.
    expect(msg).toMatchObject({ tappedX: 140, windowX: -60, windowY: 130 });
  });

  test('a plain double-click posts iframe-double-click and not iframe-single-click', async () => {
    const { handleClick, handleMousedown, handleMouseup } = await importHandlers();
    const doubleClickDisabled = { current: false };

    // First click.
    handleMousedown('book-1', mouseEvent());
    handleMouseup('book-1', mouseEvent());
    handleClick('book-1', doubleClickDisabled, false, false, mouseEvent());

    // Second click lands quickly (no drag): a complete down/up/click cycle.
    vi.advanceTimersByTime(100);
    handleMousedown('book-1', mouseEvent());
    handleMouseup('book-1', mouseEvent());
    handleClick('book-1', doubleClickDisabled, false, false, mouseEvent({ target: document.body }));

    vi.advanceTimersByTime(260);

    const types = postedTypes(postSpy);
    expect(types).toContain('iframe-double-click');
    expect(types).not.toContain('iframe-single-click');
  });

  test('a double-click whose handling holds the thread posts no single click (#8018)', async () => {
    const { handleClick, handleMousedown, handleMouseup } = await importHandlers();
    const doubleClickDisabled = { current: false };

    handleMousedown('book-1', mouseEvent());
    handleMouseup('book-1', mouseEvent());
    handleClick('book-1', doubleClickDisabled, false, false, mouseEvent());
    vi.advanceTimersByTime(100);
    handleMousedown('book-1', mouseEvent());
    handleMouseup('book-1', mouseEvent());
    handleClick('book-1', doubleClickDisabled, false, false, mouseEvent({ target: document.body }));
    // Selecting the word blocks the thread for half a second (the first jieba
    // lookup in a Chinese book on Android), so the first click's timer runs late.
    vi.setSystemTime(Date.now() + 500);
    vi.advanceTimersByTime(260);

    expect(postedTypes(postSpy)).not.toContain('iframe-single-click');
  });

  test('a double-click reports where it landed in the window, not just in its section (#6583)', async () => {
    const { handleClick, handleMousedown, handleMouseup } = await importHandlers();
    const doubleClickDisabled = { current: false };
    // In scroll mode the next chapter's section iframe sits below the current one.
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    frame.getBoundingClientRect = () =>
      ({ left: 20, top: 300, width: 800, height: 600 }) as DOMRect;
    const target = frame.contentDocument!.body;

    for (let i = 0; i < 2; i++) {
      handleMousedown('book-1', mouseEvent({ target }));
      handleMouseup('book-1', mouseEvent({ target }));
      handleClick('book-1', doubleClickDisabled, false, false, mouseEvent({ target }));
      vi.advanceTimersByTime(100);
    }

    const message = postSpy.mock.calls
      .map((call: unknown[]) => call[0] as Record<string, unknown>)
      .find((m: Record<string, unknown>) => m['type'] === 'iframe-double-click');
    expect(message).toMatchObject({ clientX: 100, clientY: 100, windowX: 120, windowY: 400 });
    frame.remove();
  });

  describe("a tap the book's own script handles is not a page turn (#7769)", () => {
    // A Go book's diagram shows its replay controls when tapped, then steps
    // through moves with buttons and a slider; Allow JavaScript runs them.
    // Taps each target 100ms apart, inside the double-click window.
    const tapIn = async (setup: (doc: Document) => Element | Element[]) => {
      const { handleClick, handleMousedown, handleMouseup } = await importHandlers();
      const frame = document.createElement('iframe');
      document.body.appendChild(frame);
      const doc = frame.contentDocument!;
      const targets = [setup(doc)].flat();
      doc.addEventListener('click', (event) =>
        handleClick('book-1', { current: false }, false, false, event),
      );
      for (const target of targets) {
        handleMousedown('book-1', mouseEvent({ target }));
        handleMouseup('book-1', mouseEvent({ target }));
        target.dispatchEvent(
          new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }),
        );
        vi.advanceTimersByTime(100);
      }
      vi.advanceTimersByTime(300);
      frame.remove();
      return postedTypes(postSpy);
    };

    test('a click the script cancels does not post iframe-single-click', async () => {
      const types = await tapIn((doc) => {
        doc.body.innerHTML = '<svg><rect width="100" height="100"></rect></svg>';
        const rect = doc.querySelector('rect')!;
        rect.addEventListener('click', (event) => event.preventDefault());
        return rect;
      });
      expect(types).not.toContain('iframe-single-click');
    });

    test.each([
      '<input type="range">',
      '<button>＞</button>',
      '<select></select>',
      '<textarea></textarea>',
    ])('a click on the book control %s does not post iframe-single-click', async (html) => {
      const types = await tapIn((doc) => {
        doc.body.innerHTML = `<div class="replay">${html}</div>`;
        return doc.querySelector('.replay')!.firstElementChild!;
      });
      expect(types).not.toContain('iframe-single-click');
    });

    test("a click on a label's text does not post iframe-single-click", async () => {
      const types = await tapIn((doc) => {
        doc.body.innerHTML =
          '<input type="checkbox" id="choice"><label for="choice"><span>Choose</span></label>';
        return doc.querySelector('span')!;
      });
      expect(types).not.toContain('iframe-single-click');
    });

    test('a control tapped right after the text cancels the pending page turn', async () => {
      const types = await tapIn((doc) => {
        doc.body.innerHTML = '<p>text</p><button>＞</button>';
        return [doc.querySelector('p')!, doc.querySelector('button')!];
      });
      expect(types).not.toContain('iframe-single-click');
    });

    test('a click on the diagram the script leaves alone still turns the page', async () => {
      const types = await tapIn((doc) => {
        doc.body.innerHTML = '<p>text</p>';
        return doc.querySelector('p')!;
      });
      expect(types).toContain('iframe-single-click');
    });
  });

  test('iframe shortcuts are consumed synchronously or fall back to reader events', async () => {
    const { eventDispatcher } = await import('@/utils/event');
    const dispatchSpy = vi
      .spyOn(eventDispatcher, 'dispatchSync')
      .mockImplementation((name) => name === 'iframe-shortcut-mouseup');
    const { handleAuxclick, handleKeydown, handleMousedown, handleMouseup } =
      await importHandlers();
    const consumedDown = mouseEvent({ button: 3 });
    const consumedUp = mouseEvent({ button: 3 });
    const consumedAux = mouseEvent({ button: 3 });

    handleMousedown('book-1', consumedDown);
    handleMouseup('book-1', consumedUp);
    handleAuxclick('book-1', consumedAux);

    expect(dispatchSpy).toHaveBeenCalledWith('iframe-shortcut-mouseup', {
      bookKey: 'book-1',
      event: consumedUp,
    });
    expect(consumedDown.preventDefault).toHaveBeenCalledOnce();
    expect(consumedUp.preventDefault).toHaveBeenCalledOnce();
    expect(consumedAux.preventDefault).toHaveBeenCalledOnce();
    expect(postedTypes(postSpy)).not.toContain('iframe-mouseup');

    dispatchSpy.mockImplementation((name) => name === 'iframe-shortcut-keydown');
    const keyEvent = {
      key: 'F5',
      code: 'F5',
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      repeat: false,
      target: null,
      getModifierState: () => false,
      preventDefault: vi.fn(),
      stopImmediatePropagation: vi.fn(),
    } as unknown as KeyboardEvent;
    handleKeydown('book-1', keyEvent);
    expect(keyEvent.preventDefault).toHaveBeenCalledOnce();
    expect(keyEvent.stopImmediatePropagation).toHaveBeenCalledOnce();
    expect(
      postSpy.mock.calls.find(
        (call: unknown[]) => (call[0] as { type?: string }).type === 'iframe-keydown',
      )?.[0],
    ).toMatchObject({ type: 'iframe-keydown', handled: true });

    dispatchSpy.mockReturnValue(false);
    handleMouseup('book-1', mouseEvent({ button: 4 }));
    expect(
      postSpy.mock.calls.some((call: unknown[]) => {
        const message = call[0] as { type?: string; button?: number };
        return message.type === 'iframe-mouseup' && message.button === 4;
      }),
    ).toBe(true);
  });

  // #7732: a key typed in the book while a dialog is open (focus was taken
  // from it) must not turn the page behind the dialog.
  // A modal shows it is open with the `open` attribute, or with daisyUI's
  // `modal-open` class (the passphrase prompt, the app lock dialog).
  test.each([
    'open',
    'modal-open',
  ])('keys typed in the book do nothing while a dialog is open (%s)', async (how) => {
    const { eventDispatcher } = await import('@/utils/event');
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatchSync');
    const { handleKeydown } = await importHandlers();
    const dialog = document.createElement('dialog');
    if (how === 'open') dialog.setAttribute('open', '');
    else dialog.className = 'modal modal-open';
    document.body.appendChild(dialog);
    const keyEvent = {
      key: 'ArrowRight',
      code: 'ArrowRight',
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      repeat: false,
      target: null,
      getModifierState: () => false,
      preventDefault: vi.fn(),
      stopImmediatePropagation: vi.fn(),
    } as unknown as KeyboardEvent;
    try {
      handleKeydown('book-1', keyEvent);
    } finally {
      dialog.remove();
    }
    expect(dispatchSpy).not.toHaveBeenCalled();
    expect(postedTypes(postSpy)).not.toContain('iframe-keydown');

    handleKeydown('book-1', keyEvent);
    expect(postedTypes(postSpy)).toContain('iframe-keydown');
  });

  // A popup over the book (the instant dictionary) is closed by Escape typed
  // in the book: only a modal dialog takes the book's keys away.
  test('keys typed in the book still reach a popup over it', async () => {
    const { handleKeydown } = await importHandlers();
    const popup = document.createElement('div');
    popup.className = 'popup-container';
    popup.setAttribute('data-capture-blocking-overlay', 'true');
    document.body.appendChild(popup);
    try {
      handleKeydown('book-1', {
        key: 'Escape',
        code: 'Escape',
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        metaKey: false,
        repeat: false,
        target: null,
        getModifierState: () => false,
        preventDefault: vi.fn(),
        stopImmediatePropagation: vi.fn(),
      } as unknown as KeyboardEvent);
    } finally {
      popup.remove();
    }
    expect(postedTypes(postSpy)).toContain('iframe-keydown');
  });

  // #10220: a fixed-layout page loads as XHTML, where a tag name is lowercase.
  test.each([
    'text/html',
    'application/xhtml+xml',
  ] as const)('Backspace deletes in a text field of the book (%s)', async (type) => {
    const { handleKeydown } = await importHandlers();
    const doc = new DOMParser().parseFromString(
      '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body><p>text</p><textarea></textarea><input type="text"/></body></html>',
      type,
    );
    const press = (selector: string) => {
      postSpy.mockClear();
      const event = new KeyboardEvent('keydown', { key: 'Backspace', cancelable: true });
      doc.querySelector(selector)!.dispatchEvent(event);
      handleKeydown('book-1', event);
      const [message] = postSpy.mock.calls[0] as [{ interactiveTarget: boolean }];
      return { prevented: event.defaultPrevented, inField: message.interactiveTarget };
    };
    expect(press('textarea')).toEqual({ prevented: false, inField: true });
    expect(press('input')).toEqual({ prevented: false, inField: true });
    // Elsewhere it stays off: a browser may go back a page on it.
    expect(press('p')).toEqual({ prevented: true, inField: false });
  });

  // #8263: Paragraph Mode is an aria-modal dialog, but it is a way of reading.
  // A key typed in the book (focus slipped into it) goes to that book's
  // overlay, never to the page behind it; a menu or dialog opened over it
  // still takes the keys.
  test('keys typed in the book go to the Paragraph Mode overlay', async () => {
    const { eventDispatcher } = await import('@/utils/event');
    const dispatchSpy = vi.spyOn(eventDispatcher, 'dispatchSync');
    const { handleKeydown } = await importHandlers();
    const paragraphMode = document.createElement('div');
    paragraphMode.tabIndex = -1;
    paragraphMode.setAttribute('role', 'dialog');
    paragraphMode.setAttribute('aria-modal', 'true');
    paragraphMode.setAttribute('data-reading-surface', 'paragraph');
    paragraphMode.setAttribute('data-book-key', 'book-1');
    const received: string[] = [];
    paragraphMode.addEventListener('keydown', (e) => {
      received.push(e.key);
      e.preventDefault();
    });
    document.body.appendChild(paragraphMode);
    const menu = document.createElement('div');
    menu.setAttribute('role', 'menu');
    menu.setAttribute('data-state', 'open');
    const settings = document.createElement('dialog');
    settings.setAttribute('open', '');
    const keyEvent = {
      key: 'ArrowDown',
      code: 'ArrowDown',
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      repeat: false,
      target: null,
      getModifierState: () => false,
      preventDefault: vi.fn(),
      stopImmediatePropagation: vi.fn(),
    } as unknown as KeyboardEvent;
    try {
      handleKeydown('book-1', keyEvent);
      expect(received).toEqual(['ArrowDown']);
      expect(document.activeElement).toBe(paragraphMode);
      expect(keyEvent.preventDefault).toHaveBeenCalled();
      expect(dispatchSpy).not.toHaveBeenCalled();
      expect(postedTypes(postSpy)).not.toContain('iframe-keydown');

      // Another book open beside it (parallel read) never steps this one.
      paragraphMode.blur();
      handleKeydown('book-2', keyEvent);
      expect(received).toEqual(['ArrowDown']);
      expect(document.activeElement).not.toBe(paragraphMode);

      document.body.appendChild(menu);
      handleKeydown('book-1', keyEvent);
      expect(received).toEqual(['ArrowDown']);
      menu.remove();

      document.body.appendChild(settings);
      handleKeydown('book-1', keyEvent);
      expect(received).toEqual(['ArrowDown']);
      expect(dispatchSpy).not.toHaveBeenCalled();
    } finally {
      menu.remove();
      settings.remove();
      paragraphMode.remove();
    }
  });
});

describe('single-tap opens image gallery / table zoom in reflowable books (#4584)', () => {
  let postSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    postSpy = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const postedMessages = (): Record<string, unknown>[] =>
    postSpy.mock.calls.map((c: unknown[]) => c[0] as Record<string, unknown>);

  // A single tap = a full down/up/click cycle, then advance past the
  // double-click window so the deferred single-click logic runs.
  const tap = (
    handlers: Awaited<ReturnType<typeof importHandlers>>,
    isFixedLayout: boolean,
    target: EventTarget | null,
    isComicBook = false,
  ) => {
    const { handleClick, handleMousedown, handleMouseup } = handlers;
    const doubleClickDisabled = { current: false };
    handleMousedown('book-1', mouseEvent());
    handleMouseup('book-1', mouseEvent());
    handleClick('book-1', doubleClickDisabled, isFixedLayout, isComicBook, mouseEvent({ target }));
    vi.advanceTimersByTime(260);
  };

  test('reflowable: tap on an image posts iframe-open-media (image), not iframe-single-click', async () => {
    const handlers = await importHandlers();
    const img = document.createElement('img');
    img.src = 'blob:http://localhost/abc';

    tap(handlers, false, img);

    const messages = postedMessages();
    const types = messages.map((m) => m['type']);
    expect(types).toContain('iframe-open-media');
    expect(types).not.toContain('iframe-single-click');
    const media = messages.find((m) => m['type'] === 'iframe-open-media')!;
    expect(media['elementType']).toBe('image');
    expect(media['src']).toBe(img.src);
  });

  test('reflowable: tap on a table posts iframe-open-media (table), not iframe-single-click', async () => {
    const handlers = await importHandlers();
    const table = document.createElement('table');
    const cell = document.createElement('td');
    table.appendChild(cell);

    tap(handlers, false, cell); // tap lands inside the table

    const messages = postedMessages();
    const types = messages.map((m) => m['type']);
    expect(types).toContain('iframe-open-media');
    expect(types).not.toContain('iframe-single-click');
    const media = messages.find((m) => m['type'] === 'iframe-open-media')!;
    expect(media['elementType']).toBe('table');
    expect(media['html']).toBe(table.outerHTML);
  });

  // #6856: the table zoom covered the place a link in the table leads to.
  test('reflowable: tap on a link inside a table follows the link, not the table zoom', async () => {
    const handlers = await importHandlers();
    const table = document.createElement('table');
    const cell = document.createElement('td');
    const anchor = document.createElement('a');
    anchor.href = '#chapter-3';
    anchor.textContent = 'Chapter 3';
    cell.appendChild(anchor);
    table.appendChild(cell);

    // The same tap as `tap`, keeping the click so foliate's link handler gets it
    const { handleClick, handleClickCapture, handleMousedown, handleMouseup } = handlers;
    const click = mouseEvent({ target: anchor });
    handleMousedown('book-1', mouseEvent());
    handleMouseup('book-1', mouseEvent());
    handleClickCapture('book-1', click);
    handleClick('book-1', { current: false }, false, false, click);
    vi.advanceTimersByTime(260);

    const types = postedMessages().map((m) => m['type']);
    expect(types).not.toContain('iframe-open-media');
    expect(types).not.toContain('iframe-single-click');
    expect(click.preventDefault).not.toHaveBeenCalled();
    expect(click.stopImmediatePropagation).not.toHaveBeenCalled();
  });

  test('reflowable: tap on a table wrapped in a link still opens the table zoom', async () => {
    const handlers = await importHandlers();
    const anchor = document.createElement('a');
    anchor.href = 'https://example.com';
    const table = document.createElement('table');
    const cell = document.createElement('td');
    table.appendChild(cell);
    anchor.appendChild(table);

    tap(handlers, false, cell);

    const media = postedMessages().find((m) => m['type'] === 'iframe-open-media')!;
    expect(media['elementType']).toBe('table');
  });

  test('fixed-layout: tap on an image keeps tap-to-turn, carrying the image for the center tap', async () => {
    const handlers = await importHandlers();
    const img = document.createElement('img');
    img.src = 'blob:http://localhost/abc';

    tap(handlers, true, img);

    const messages = postedMessages();
    expect(messages.map((m) => m['type'])).not.toContain('iframe-open-media');
    const click = messages.find((m) => m['type'] === 'iframe-single-click')!;
    expect(click['media']).toEqual({ elementType: 'image', src: img.src });
  });

  test('fixed-layout: a manga page drawn as an SVG <image> rides along too (#6563)', async () => {
    const handlers = await importHandlers();
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const image = document.createElementNS('http://www.w3.org/2000/svg', 'image');
    image.setAttributeNS(
      'http://www.w3.org/1999/xlink',
      'xlink:href',
      'blob:http://localhost/page',
    );
    svg.appendChild(image);

    tap(handlers, true, image);

    const click = postedMessages().find((m) => m['type'] === 'iframe-single-click')!;
    expect(click['media']).toEqual({ elementType: 'image', src: 'blob:http://localhost/page' });
  });

  test('fixed-layout: a linked image stays a link', async () => {
    const handlers = await importHandlers();
    const anchor = document.createElement('a');
    anchor.href = '#page-12';
    const img = document.createElement('img');
    img.src = 'blob:http://localhost/abc';
    anchor.appendChild(img);

    tap(handlers, true, img);

    const types = postedMessages().map((m) => m['type']);
    expect(types).not.toContain('iframe-single-click');
    expect(types).not.toContain('iframe-open-media');
  });

  test('reflowable: tap on a linked image opens the viewer instead of following the link (#4757)', async () => {
    const handlers = await importHandlers();
    const anchor = document.createElement('a');
    anchor.href = 'https://example.com';
    const img = document.createElement('img');
    img.src = 'blob:http://localhost/abc';
    anchor.appendChild(img);

    tap(handlers, false, img);

    const messages = postedMessages();
    const types = messages.map((m) => m['type']);
    expect(types).toContain('iframe-open-media');
    expect(types).not.toContain('iframe-single-click');
    const media = messages.find((m) => m['type'] === 'iframe-open-media')!;
    expect(media['elementType']).toBe('image');
    expect(media['src']).toBe(img.src);
  });

  test('reflowable: tap on a footnote-link image keeps footnote behavior, not the media viewer', async () => {
    const handlers = await importHandlers();
    const anchor = document.createElement('a');
    anchor.className = 'duokan-footnote';
    anchor.href = '#note-1';
    const img = document.createElement('img');
    img.src = 'blob:http://localhost/note';
    anchor.appendChild(img);

    tap(handlers, false, img);

    const types = postedMessages().map((m) => m['type']);
    expect(types).not.toContain('iframe-open-media');
  });

  // foliate's FootnoteHandler opens these in a popup; their image is a marker
  // (a 「註」 glyph on every note in some annotated classics), not an illustration.
  describe('note-reference markers open the note, not the image viewer', () => {
    const OPS = 'http://www.idpf.org/2007/ops';
    const cases: [string, (a: HTMLAnchorElement, img: HTMLImageElement) => void][] = [
      ['XHTML epub:type="noteref"', (a) => a.setAttributeNS(OPS, 'epub:type', 'noteref')],
      ['HTML epub:type="noteref"', (a) => a.setAttribute('epub:type', 'noteref')],
      ['role="doc-noteref"', (a) => a.setAttribute('role', 'doc-noteref')],
      ['epub:type="biblioref"', (a) => a.setAttributeNS(OPS, 'epub:type', 'biblioref')],
      ['a link inside <sup>', (a) => document.createElement('sup').appendChild(a)],
      ['a link set as superscript', (a) => (a.style.verticalAlign = 'super')],
      ['a marker set as superscript', (_a, img) => (img.style.verticalAlign = 'super')],
      ['a.footnote', (a) => a.classList.add('footnote')],
      ['a.footnote-link', (a) => a.classList.add('footnote-link')],
    ];

    for (const [label, mark] of cases) {
      test(label, async () => {
        const handlers = await importHandlers();
        const anchor = document.createElement('a');
        anchor.href = '#note-1';
        const img = document.createElement('img');
        img.src = 'blob:http://localhost/note-marker';
        anchor.appendChild(img);
        mark(anchor, img);

        tap(handlers, false, img);

        const types = postedMessages().map((m) => m['type']);
        expect(types).not.toContain('iframe-open-media');
        expect(types).not.toContain('iframe-single-click');
      });
    }
  });

  describe('a table running past two pages is the text, not media', () => {
    beforeEach(() => {
      document.documentElement.style.setProperty('--available-width', '800');
      document.documentElement.style.setProperty('--available-height', '1200');
    });

    afterEach(() => {
      document.documentElement.style.removeProperty('--available-width');
      document.documentElement.style.removeProperty('--available-height');
    });

    const sizedTable = (width: number, height: number) => {
      const table = document.createElement('table');
      const cell = document.createElement('td');
      table.appendChild(cell);
      table.getBoundingClientRect = () => ({ width, height }) as DOMRect;
      return { table, cell };
    };

    test('a chapter laid out in one table turns the page', async () => {
      const handlers = await importHandlers();
      const { cell } = sizedTable(800, 1200 * 20);

      tap(handlers, false, cell);

      const messages = postedMessages();
      expect(messages.map((m) => m['type'])).not.toContain('iframe-open-media');
      const click = messages.find((m) => m['type'] === 'iframe-single-click')!;
      expect(click['media']).toBeUndefined();
    });

    test('a data table on one page still zooms', async () => {
      const handlers = await importHandlers();
      const { table, cell } = sizedTable(400, 400);

      tap(handlers, false, cell);

      const media = postedMessages().find((m) => m['type'] === 'iframe-open-media')!;
      expect(media['html']).toBe(table.outerHTML);
    });
  });

  describe('page-filling media leaves the tap to the page-turn zones (#6424)', () => {
    // foliate publishes the page's content box on the root element.
    beforeEach(() => {
      document.documentElement.style.setProperty('--available-width', '1000');
      document.documentElement.style.setProperty('--available-height', '2000');
    });

    afterEach(() => {
      document.documentElement.style.removeProperty('--available-width');
      document.documentElement.style.removeProperty('--available-height');
    });

    const sizedImage = (width: number, height: number) => {
      const img = document.createElement('img');
      img.src = 'blob:http://localhost/cover';
      img.getBoundingClientRect = () => ({ width, height }) as DOMRect;
      return img;
    };

    test('a full-bleed cover posts iframe-single-click carrying the media', async () => {
      const handlers = await importHandlers();
      const img = sizedImage(1000, 1700);

      tap(handlers, false, img);

      const messages = postedMessages();
      expect(messages.map((m) => m['type'])).not.toContain('iframe-open-media');
      const click = messages.find((m) => m['type'] === 'iframe-single-click')!;
      expect(click['media']).toEqual({ elementType: 'image', src: img.src });
    });

    test('an inline illustration still opens the viewer', async () => {
      const handlers = await importHandlers();
      const img = sizedImage(600, 400);

      tap(handlers, false, img);

      const types = postedMessages().map((m) => m['type']);
      expect(types).toContain('iframe-open-media');
      expect(types).not.toContain('iframe-single-click');
    });
  });
});

// #8015: a tap on a name the X-Ray underlines opens what it knows, not a page turn.
describe('a tap on a name the X-Ray underlines', () => {
  let postSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    postSpy = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.doUnmock('@/app/reader/utils/xrayNames');
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const tapWith = async (name: Range | null) => {
    vi.doMock('@/app/reader/utils/xrayNames', () => ({ xrayNameAt: () => name }));
    const { eventDispatcher } = await import('@/utils/event');
    const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
    const { handleClick, handleMousedown, handleMouseup } = await importHandlers();
    const paragraph = document.createElement('p');
    document.body.append(paragraph);
    handleMousedown('book-1', mouseEvent());
    handleMouseup('book-1', mouseEvent());
    handleClick('book-1', { current: false }, false, false, mouseEvent({ target: paragraph }));
    vi.advanceTimersByTime(260);
    return dispatch;
  };

  test('opens its X-Ray instead of turning the page', async () => {
    const name = document.createRange();
    const dispatch = await tapWith(name);
    // With the tap's point, where the Annotator looks for a highlight (#8241).
    expect(dispatch).toHaveBeenCalledWith('xray-name', {
      bookKey: 'book-1',
      range: name,
      x: 100,
      y: 100,
    });
    expect(postedTypes(postSpy)).not.toContain('iframe-single-click');
  });

  test('turns the page from anywhere else', async () => {
    const dispatch = await tapWith(null);
    expect(dispatch).not.toHaveBeenCalledWith('xray-name', expect.anything());
    expect(postedTypes(postSpy)).toContain('iframe-single-click');
  });
});

describe('long-press does not open the image gallery / table zoom (#5069)', () => {
  // A hold over an image/table used to arm a 500ms timer, cancelled only once the
  // pointer travelled 10px. A slow scroll covers less than that in half a second, so
  // the timer fired mid-scroll and the viewer opened under the reader's finger. Tap
  // (#4584) already reaches the same viewer, so nothing registers a long-press
  // anymore: the iframe handlers must expose no way to attach one.
  test('the iframe handlers expose no long-press attachment', async () => {
    const handlers = await importHandlers();

    expect(handlers).not.toHaveProperty('addLongPressListeners');
  });
});

describe('iframeEventHandlers touch forwarding', () => {
  let postSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    postSpy = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test('touchend forwards the released finger through changedTouches', async () => {
    const { handleTouchEnd } = await importHandlers();
    const released = {
      clientX: 20,
      clientY: 30,
      screenX: 120,
      screenY: 230,
    } as Touch;
    handleTouchEnd('book-1', {
      touches: [] as unknown as TouchList,
      changedTouches: [released] as unknown as TouchList,
    } as TouchEvent);

    expect(postSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'iframe-touchend',
        bookKey: 'book-1',
        targetTouches: [],
        changedTouches: [
          {
            clientX: 20,
            clientY: 30,
            screenX: 120,
            screenY: 230,
          },
        ],
      }),
      '*',
    );
  });

  describe('a touch whose start element is removed mid-gesture', () => {
    // A zoom change rebuilds a PDF page's pdf.js text layer. A touch that began
    // on one of its spans keeps targeting that span after it is detached, so its
    // later events never reach the document's listeners.
    const touchDomEvent = (type: string, touches: Touch[], changedTouches = touches) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperties(event, {
        touches: { value: touches },
        changedTouches: { value: changedTouches },
      });
      return event as TouchEvent;
    };
    let span: HTMLSpanElement;
    let listeners: [string, (event: Event) => void][];

    beforeEach(async () => {
      const { handleTouchStart, handleTouchMove, handleTouchEnd, handleTouchCancel } =
        await importHandlers();
      listeners = [
        ['touchstart', (e) => handleTouchStart('book-1', e as TouchEvent)],
        ['touchmove', (e) => handleTouchMove('book-1', e as TouchEvent)],
        ['touchend', (e) => handleTouchEnd('book-1', e as TouchEvent)],
        ['touchcancel', (e) => handleTouchCancel('book-1', e as TouchEvent)],
      ];
      for (const [type, listener] of listeners) document.addEventListener(type, listener);
      span = document.createElement('span');
      document.body.appendChild(span);
    });

    afterEach(() => {
      for (const [type, listener] of listeners) document.removeEventListener(type, listener);
      span.remove();
    });

    test('its moves and release still reach the reader', () => {
      span.dispatchEvent(touchDomEvent('touchstart', [touchPoint(300, 100)]));
      span.remove();
      span.dispatchEvent(touchDomEvent('touchmove', [touchPoint(200, 100)]));
      span.dispatchEvent(touchDomEvent('touchend', [], [touchPoint(100, 100)]));

      expect(postedTypes(postSpy)).toEqual([
        'iframe-touchstart',
        'iframe-touchmove',
        'iframe-touchend',
      ]);
    });

    test('a touch on a connected element is forwarded once', () => {
      span.dispatchEvent(touchDomEvent('touchstart', [touchPoint(300, 100)]));
      span.dispatchEvent(touchDomEvent('touchmove', [touchPoint(200, 100)]));
      span.dispatchEvent(touchDomEvent('touchend', [], [touchPoint(100, 100)]));
      // A later touch elsewhere is not forwarded by the earlier start element.
      span.remove();
      span.dispatchEvent(touchDomEvent('touchmove', [touchPoint(200, 100)]));

      expect(postedTypes(postSpy)).toEqual([
        'iframe-touchstart',
        'iframe-touchmove',
        'iframe-touchend',
      ]);
    });
  });

  // The page is drawn at twice its own size, as in the preview of a zoom.
  test('two fingers and a ctrl+wheel carry their main-window position, to zoom there', async () => {
    const { handleTouchMove, handleWheel } = await importHandlers();
    const view = {
      frameElement: {
        getBoundingClientRect: () => ({ left: 40, top: -30, width: 400, height: 800 }),
        getRootNode: () => document,
      },
      innerWidth: 200,
      innerHeight: 400,
    };

    const fingers = [touchPoint(10, 50), touchPoint(100, 80)];
    handleTouchMove('book-1', { ...touchEvent(fingers), view } as unknown as TouchEvent);
    expect(postSpy.mock.lastCall?.[0].targetTouches).toMatchObject([
      { windowX: 60, windowY: 70 },
      { windowX: 240, windowY: 130 },
    ]);

    const wheel = { ctrlKey: true, deltaY: -10, clientX: 100, clientY: 80, view };
    handleWheel('book-1', { ...mouseEvent(), ...wheel } as unknown as WheelEvent);
    expect(postSpy.mock.lastCall?.[0]).toMatchObject({ windowX: 240, windowY: 130 });
  });

  test('a wheel message says when the event happened, the same way in every page', async () => {
    const { handleWheel } = await importHandlers();
    // Each page's document counts from when it was opened.
    const at = (timeOrigin: number, timeStamp: number) => {
      const view = { performance: { timeOrigin } };
      handleWheel('book-1', {
        ...mouseEvent(),
        deltaY: 40,
        view,
        timeStamp,
      } as unknown as WheelEvent);
      return postSpy.mock.lastCall?.[0].eventTime;
    };
    expect(at(1000, 500)).toBe(1500);
    expect(at(1400, 116)).toBe(1516);
  });

  test('a pinch keeps the browser from scrolling with the finger left of it', async () => {
    const { handleTouchMove } = await importHandlers();
    const host = document.createElement('div');
    const frameElement = document.createElement('iframe');
    host.attachShadow({ mode: 'open' }).append(frameElement);
    const move = () => {
      const event = {
        ...touchEvent([touchPoint(10, 50)]),
        cancelable: true,
        view: { frameElement },
      };
      handleTouchMove('book-1', event as unknown as TouchEvent);
      return event.preventDefault;
    };

    expect(move()).not.toHaveBeenCalled();
    host.toggleAttribute('pinching', true);
    expect(move()).toHaveBeenCalled();
  });

  test('touchcancel forwards the released finger and clears the gesture', async () => {
    const {
      handleClick,
      handleMousedown,
      handleMouseup,
      handleTouchStart,
      handleTouchEnd,
      handleTouchCancel,
    } = await importHandlers();
    const start = touchPoint(200, 300);
    const released = touchPoint(160, 300);

    handleTouchStart('book-1', touchEvent([start]));
    handleTouchCancel('book-1', touchEvent([], [released]));

    expect(postSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'iframe-touchcancel',
        bookKey: 'book-1',
        targetTouches: [],
        changedTouches: [
          {
            clientX: 160,
            clientY: 300,
            screenX: 160,
            screenY: 300,
          },
        ],
      }),
      '*',
    );

    // A cancelled touch cannot synthesize a click, so it must not suppress a
    // subsequent deliberate tap at the same release position.
    handleTouchStart('book-1', touchEvent([released]));
    handleTouchEnd('book-1', touchEvent([], [released]));
    handleMousedown('book-1', mouseEvent({ screenX: 160, screenY: 300 }));
    handleMouseup('book-1', mouseEvent({ screenX: 160, screenY: 300 }));
    handleClick(
      'book-1',
      { current: true },
      false,
      false,
      mouseEvent({ screenX: 160, screenY: 300 }),
    );
    vi.advanceTimersByTime(0);

    const singleClicks = postSpy.mock.calls
      .map((call: unknown[]) => call[0] as { type: string; screenX?: number })
      .filter((message: { type: string }) => message.type === 'iframe-single-click');
    expect(singleClicks).toEqual([expect.objectContaining({ screenX: 160 })]);
  });

  test('tracks the raw touch lifetime independently of app interceptor ownership', async () => {
    const { handleTouchStart, handleTouchEnd, isLayeredTurnTouchActive } = await importHandlers();
    const point = touchPoint(200, 300);

    expect(isLayeredTurnTouchActive('book-1')).toBe(false);
    handleTouchStart('book-1', touchEvent([point]));
    expect(isLayeredTurnTouchActive('book-1')).toBe(true);
    handleTouchEnd('book-1', touchEvent([], [point]));
    expect(isLayeredTurnTouchActive('book-1')).toBe(false);
  });

  test('a swipe suppresses its synthesized click', async () => {
    vi.useFakeTimers();
    const {
      handleClick,
      handleMousedown,
      handleMouseup,
      handleTouchStart,
      handleTouchMove,
      handleTouchEnd,
    } = await importHandlers();
    const start = touchPoint(200, 300);
    const end = touchPoint(120, 300);

    handleTouchStart('book-1', touchEvent([start]));
    handleTouchMove('book-1', touchEvent([end]));
    handleTouchEnd('book-1', touchEvent([], [end]));
    handleMousedown('book-1', mouseEvent({ screenX: 120, screenY: 300 }));
    handleMouseup('book-1', mouseEvent({ screenX: 120, screenY: 300 }));
    handleClick(
      'book-1',
      { current: false },
      false,
      false,
      mouseEvent({ screenX: 120, screenY: 300 }),
    );
    vi.advanceTimersByTime(300);

    expect(postedTypes(postSpy)).not.toContain('iframe-single-click');
  });

  test('a layered turn claimed below 15px suppresses its synthesized click', async () => {
    vi.useFakeTimers();
    const {
      handleClick,
      handleMousedown,
      handleMouseup,
      handleTouchStart,
      handleTouchMove,
      handleTouchEnd,
      setLayeredTurnTouchClaimed,
    } = await importHandlers();
    const start = touchPoint(200, 300);
    const end = touchPoint(194, 300);

    handleTouchStart('book-1', touchEvent([start]));
    handleTouchMove('book-1', touchEvent([end]));
    setLayeredTurnTouchClaimed('book-1', true);
    const touchEnd = touchEvent([], [end]);
    handleTouchEnd('book-1', touchEnd);
    handleMousedown('book-1', mouseEvent({ screenX: 194, screenY: 300 }));
    handleMouseup('book-1', mouseEvent({ screenX: 194, screenY: 300 }));
    const click = mouseEvent({ screenX: 194, screenY: 300 });
    handleClick('book-1', { current: false }, false, false, click);
    vi.advanceTimersByTime(300);

    expect(postedTypes(postSpy)).not.toContain('iframe-single-click');
    expect(touchEnd.preventDefault).toHaveBeenCalled();
    expect(click.preventDefault).toHaveBeenCalled();
    expect(click.stopImmediatePropagation).toHaveBeenCalled();
  });

  test('a native layered claim arriving after touchend still suppresses its click', async () => {
    vi.useFakeTimers();
    const {
      handleClick,
      handleMousedown,
      handleMouseup,
      handleTouchStart,
      handleTouchMove,
      handleTouchEnd,
      setLayeredTurnTouchClaimed,
    } = await importHandlers();
    const start = touchPoint(200, 300);
    const end = touchPoint(194, 300);

    handleTouchStart('book-1', touchEvent([start]));
    handleTouchMove('book-1', touchEvent([end]));
    handleTouchEnd('book-1', touchEvent([], [end]));
    handleMousedown('book-1', mouseEvent({ screenX: 194, screenY: 300 }));
    handleMouseup('book-1', mouseEvent({ screenX: 194, screenY: 300 }));
    handleClick(
      'book-1',
      { current: true },
      false,
      false,
      mouseEvent({ screenX: 194, screenY: 300 }),
    );
    setLayeredTurnTouchClaimed('book-1', true);
    vi.advanceTimersByTime(0);

    expect(postedTypes(postSpy)).not.toContain('iframe-single-click');
  });

  test('a fast swipe without a touchmove still suppresses its synthesized click', async () => {
    vi.useFakeTimers();
    const { handleClick, handleMousedown, handleMouseup, handleTouchStart, handleTouchEnd } =
      await importHandlers();
    const start = touchPoint(200, 300);
    const end = touchPoint(120, 300);

    handleTouchStart('book-1', touchEvent([start]));
    handleTouchEnd('book-1', touchEvent([], [end]));
    handleMousedown('book-1', mouseEvent({ screenX: 120, screenY: 300 }));
    handleMouseup('book-1', mouseEvent({ screenX: 120, screenY: 300 }));
    handleClick(
      'book-1',
      { current: false },
      false,
      false,
      mouseEvent({ screenX: 120, screenY: 300 }),
    );
    vi.advanceTimersByTime(300);

    expect(postedTypes(postSpy)).not.toContain('iframe-single-click');
  });

  test('a tap still forwards its synthesized click', async () => {
    vi.useFakeTimers();
    const { handleClick, handleMousedown, handleMouseup, handleTouchStart, handleTouchEnd } =
      await importHandlers();
    const point = touchPoint(200, 300);

    handleTouchStart('book-1', touchEvent([point]));
    handleTouchEnd('book-1', touchEvent([], [point]));
    handleMousedown('book-1', mouseEvent({ screenX: 200, screenY: 300 }));
    handleMouseup('book-1', mouseEvent({ screenX: 200, screenY: 300 }));
    handleClick(
      'book-1',
      { current: false },
      false,
      false,
      mouseEvent({ screenX: 200, screenY: 300 }),
    );
    vi.advanceTimersByTime(300);

    expect(postedTypes(postSpy)).toContain('iframe-single-click');
  });

  test('allows a new tap while still suppressing the preceding swipe click', async () => {
    vi.useFakeTimers();
    const { handleClick, handleMousedown, handleMouseup, handleTouchStart, handleTouchEnd } =
      await importHandlers();
    const swipeStart = touchPoint(200, 300);
    const swipeEnd = touchPoint(120, 300);
    const tapPoint = touchPoint(210, 300);

    handleTouchStart('book-1', touchEvent([swipeStart]));
    handleTouchEnd('book-1', touchEvent([], [swipeEnd]));
    // This WebView delays the swipe's synthesized click until after the next
    // deliberate tap. The new click must pass without releasing the old one.
    handleTouchStart('book-1', touchEvent([tapPoint]));
    handleTouchEnd('book-1', touchEvent([], [tapPoint]));
    handleMousedown('book-1', mouseEvent({ screenX: 210, screenY: 300 }));
    handleMouseup('book-1', mouseEvent({ screenX: 210, screenY: 300 }));
    handleClick(
      'book-1',
      { current: true },
      false,
      false,
      mouseEvent({ screenX: 210, screenY: 300 }),
    );
    vi.advanceTimersByTime(0);

    handleMousedown('book-1', mouseEvent({ screenX: 120, screenY: 300 }));
    handleMouseup('book-1', mouseEvent({ screenX: 120, screenY: 300 }));
    handleClick(
      'book-1',
      { current: true },
      false,
      false,
      mouseEvent({ screenX: 120, screenY: 300 }),
    );
    vi.advanceTimersByTime(0);

    const singleClicks = postSpy.mock.calls
      .map((call: unknown[]) => call[0] as { type: string; screenX?: number })
      .filter((message: { type: string }) => message.type === 'iframe-single-click');
    expect(singleClicks).toEqual([expect.objectContaining({ screenX: 210 })]);
  });
});

describe('handleWheel on a fit-width PDF page (#6552)', () => {
  // The fixed-layout host that scrolls a tall page, as seen from the page iframe.
  const host = { localName: 'foliate-fxl', scrollTop: 0, scrollHeight: 1200, clientHeight: 500 };
  const wheelEvent = (deltaY: number) =>
    ({
      deltaY,
      deltaX: 0,
      deltaMode: 0,
      currentTarget: { defaultView: { frameElement: { getRootNode: () => ({ host }) } } },
    }) as unknown as WheelEvent;

  const nativeScrollY = async (deltaY: number) => {
    const { handleWheel } = await importHandlers();
    const spy = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
    handleWheel('book-1', wheelEvent(deltaY));
    const data = spy.mock.calls.at(-1)![0] as { nativeScrollY: boolean };
    spy.mockRestore();
    return data.nativeScrollY;
  };

  beforeEach(() => {
    vi.resetModules();
    host.scrollTop = 0;
    host.scrollHeight = 1200;
  });

  test('a tick the page can still scroll is native scrolling', async () => {
    expect(await nativeScrollY(100)).toBe(true);
  });

  test('a tick at the edge the page already sat at is not', async () => {
    const { handleWheel } = await importHandlers();
    const spy = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
    handleWheel('book-1', wheelEvent(-100));
    handleWheel('book-1', wheelEvent(-100));
    expect((spy.mock.calls.at(-1)![0] as { nativeScrollY: boolean }).nativeScrollY).toBe(false);
    spy.mockRestore();
  });

  test('the first tick on a tall page is native scrolling even if it already hit the edge', async () => {
    // No previous tick to compare with: Chromium may have scrolled this one
    // to the bottom before dispatching it.
    host.scrollTop = 700;
    expect(await nativeScrollY(100)).toBe(true);
  });

  test('the first tick on a page that fits can turn it', async () => {
    host.scrollHeight = 500;
    expect(await nativeScrollY(100)).toBe(false);
  });

  test('a tick that already scrolled the page to its edge is still native scrolling', async () => {
    // Chromium scrolls a passive wheel before dispatching it, so the listener
    // can see the page at its bottom edge after the tick that moved it there.
    const { handleWheel } = await importHandlers();
    const spy = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
    host.scrollTop = 600;
    handleWheel('book-1', wheelEvent(100));
    host.scrollTop = 700;
    handleWheel('book-1', wheelEvent(100));
    expect((spy.mock.calls.at(-1)![0] as { nativeScrollY: boolean }).nativeScrollY).toBe(true);
    // The next tick finds it unmoved at the edge, so it may turn the page.
    handleWheel('book-1', wheelEvent(100));
    expect((spy.mock.calls.at(-1)![0] as { nativeScrollY: boolean }).nativeScrollY).toBe(false);
    spy.mockRestore();
  });
});

// #7145: whether a tap or a long press opens the image viewer is set per book.
// Fixed-layout books (comics, PDFs) default to long press, so a tap on the page
// always turns it or shows the toolbar; other books keep the tap.
describe('image viewer gesture (#7145)', () => {
  let postSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    postSpy = vi.spyOn(window, 'postMessage').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
    document.getSelection()?.removeAllRanges();
    vi.doUnmock('@/app/reader/utils/crossDocSelection');
  });

  const postedMessages = (): Record<string, unknown>[] =>
    postSpy.mock.calls.map((c: unknown[]) => c[0] as Record<string, unknown>);

  const click = (
    handlers: Awaited<ReturnType<typeof importHandlers>>,
    isFixedLayout: boolean,
    target: EventTarget,
    holdMs = 0,
  ) => {
    const { handleClick, handleMousedown, handleMouseup } = handlers;
    handleMousedown('book-1', mouseEvent());
    vi.advanceTimersByTime(holdMs);
    handleMouseup('book-1', mouseEvent());
    handleClick('book-1', { current: false }, isFixedLayout, false, mouseEvent({ target }));
    vi.advanceTimersByTime(260);
  };

  const image = () => {
    const img = document.createElement('img');
    img.src = 'blob:http://localhost/figure';
    return img;
  };

  test('defaults to long press in fixed-layout books and tap elsewhere', async () => {
    const { resolveImageViewerGesture } = await importHandlers();
    expect(resolveImageViewerGesture({}, true)).toBe('longPress');
    expect(resolveImageViewerGesture({}, false)).toBe('tap');
    expect(resolveImageViewerGesture({ imageViewerGesture: 'tap' }, true)).toBe('tap');
    expect(resolveImageViewerGesture({ imageViewerGesture: 'longPress' }, false)).toBe('longPress');
  });

  test('long press: a tap on an image in a reflowable book is a plain tap', async () => {
    const handlers = await importHandlers();
    handlers.setImageViewerGesture('book-1', 'longPress');

    click(handlers, false, image());

    const messages = postedMessages();
    expect(messages.map((m) => m['type'])).not.toContain('iframe-open-media');
    const single = messages.find((m) => m['type'] === 'iframe-single-click')!;
    expect(single['media']).toBeUndefined();
  });

  test('long press: a center tap on a fixed-layout page carries no image', async () => {
    const handlers = await importHandlers();
    handlers.setImageViewerGesture('book-1', 'longPress');

    click(handlers, true, image());

    const single = postedMessages().find((m) => m['type'] === 'iframe-single-click')!;
    expect(single['media']).toBeUndefined();
  });

  test('long press: a held mouse button on an image opens the viewer', async () => {
    const handlers = await importHandlers();
    handlers.setImageViewerGesture('book-1', 'longPress');
    const img = image();

    click(handlers, false, img, 600);

    const messages = postedMessages();
    expect(messages.find((m) => m['type'] === 'iframe-open-media')).toMatchObject({
      elementType: 'image',
      src: img.src,
    });
    expect(messages.map((m) => m['type'])).not.toContain('iframe-single-click');
  });

  test.each([
    false,
    true,
  ])('long press: a 300ms press stays a page click (fixed layout: %s)', async (isFixedLayout) => {
    const handlers = await importHandlers();
    handlers.setImageViewerGesture('book-1', 'longPress');

    click(handlers, isFixedLayout, image(), 300);

    expect(postedMessages().map((m) => m['type'])).not.toContain('iframe-open-media');
    expect(postedMessages()).toContainEqual(
      expect.objectContaining({ type: 'iframe-single-click' }),
    );
  });

  test.each([0, 600])('long press: linked images open only after a hold (%sms)', async (holdMs) => {
    const handlers = await importHandlers();
    handlers.setImageViewerGesture('book-1', 'longPress');
    const img = image();
    const link = document.createElement('a');
    link.href = 'https://example.com/figure';
    link.appendChild(img);

    click(handlers, false, img, holdMs);

    const opened = postedMessages().filter((m) => m['type'] === 'iframe-open-media');
    expect(opened).toHaveLength(holdMs ? 1 : 0);
    expect(postedMessages().map((m) => m['type'])).not.toContain('iframe-single-click');
  });

  test('long press: an earlier timer cannot turn a second short press into a hold', async () => {
    const handlers = await importHandlers();
    handlers.setImageViewerGesture('book-1', 'longPress');
    const img = image();

    click(handlers, false, img);
    click(handlers, false, img, 400);

    expect(postedMessages().filter((m) => m['type'] === 'iframe-single-click')).toHaveLength(2);
    expect(postedMessages().map((m) => m['type'])).not.toContain('iframe-open-media');
  });

  test.each([
    { holdMs: 0, isFixedLayout: false, note: false, opens: false },
    { holdMs: 600, isFixedLayout: false, note: false, opens: true },
    { holdMs: 600, isFixedLayout: true, note: false, opens: false },
    { holdMs: 600, isFixedLayout: false, note: true, opens: false },
  ])('linked DOM click: $holdMs ms, fixed: $isFixedLayout, note: $note', async ({
    holdMs,
    isFixedLayout,
    note,
    opens,
  }) => {
    const handlers = await importHandlers();
    handlers.setImageViewerGesture('book-1', 'longPress');
    const link = document.createElement('a');
    link.href = '#figure';
    if (note) link.setAttribute('role', 'doc-noteref');
    const img = image();
    link.append(img);
    document.body.append(link);
    const navigate = vi.fn((event: Event) => event.preventDefault());
    const capture = (event: MouseEvent) =>
      handlers.handleClickCapture('book-1', event, isFixedLayout);
    const bubble = (event: MouseEvent) =>
      handlers.handleClick('book-1', { current: false }, isFixedLayout, false, event);
    // Foliate installs its bubble listener before the reader's load listeners.
    document.addEventListener('click', navigate);
    document.addEventListener('click', capture, true);
    document.addEventListener('click', bubble);
    try {
      handlers.handleMousedown('book-1', mouseEvent({ target: img }));
      vi.advanceTimersByTime(holdMs);
      handlers.handleMouseup('book-1', mouseEvent({ target: img }));
      img.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      vi.advanceTimersByTime(260);
      expect(navigate).toHaveBeenCalledTimes(opens ? 0 : 1);
      expect(postedMessages().filter((m) => m['type'] === 'iframe-open-media')).toHaveLength(
        opens ? 1 : 0,
      );
    } finally {
      document.removeEventListener('click', navigate);
      document.removeEventListener('click', capture, true);
      document.removeEventListener('click', bubble);
      link.remove();
    }
  });

  test('tap: a held mouse button on an image opens nothing', async () => {
    const handlers = await importHandlers();
    handlers.setImageViewerGesture('book-1', 'tap');

    click(handlers, false, image(), 600);

    expect(postedMessages().map((m) => m['type'])).not.toContain('iframe-open-media');
  });

  // #6872: tables follow the same gesture as images.
  const tableCell = () => {
    const table = document.createElement('table');
    const cell = document.createElement('td');
    table.appendChild(cell);
    document.body.appendChild(table);
    return cell;
  };

  test('tap: a tap on a table opens the table zoom', async () => {
    const handlers = await importHandlers();
    handlers.setImageViewerGesture('book-1', 'tap');

    click(handlers, false, tableCell());

    const media = postedMessages().find((m) => m['type'] === 'iframe-open-media')!;
    expect(media['elementType']).toBe('table');
  });

  test('long press: a tap on a table is a plain tap', async () => {
    const handlers = await importHandlers();
    handlers.setImageViewerGesture('book-1', 'longPress');

    click(handlers, false, tableCell());

    const messages = postedMessages();
    expect(messages.map((m) => m['type'])).not.toContain('iframe-open-media');
    const single = messages.find((m) => m['type'] === 'iframe-single-click')!;
    expect(single['media']).toBeUndefined();
  });

  test('long press: a held mouse button on blank table space opens the table zoom', async () => {
    const handlers = await importHandlers();
    handlers.setImageViewerGesture('book-1', 'longPress');

    click(handlers, false, tableCell(), 600);

    const messages = postedMessages();
    expect(messages.find((m) => m['type'] === 'iframe-open-media')).toMatchObject({
      elementType: 'table',
    });
    expect(messages.map((m) => m['type'])).not.toContain('iframe-single-click');
  });

  test('long press: a held mouse button on table text opens nothing', async () => {
    vi.doMock('@/app/reader/utils/crossDocSelection', async (importActual) => ({
      ...(await importActual<object>()),
      isTextAtPoint: () => true,
    }));
    const handlers = await importHandlers();
    handlers.setImageViewerGesture('book-1', 'longPress');

    click(handlers, false, tableCell(), 600);

    expect(postedMessages().map((m) => m['type'])).not.toContain('iframe-open-media');
  });

  test('long press: a drag that selects table text opens nothing', async () => {
    const handlers = await importHandlers();
    handlers.setImageViewerGesture('book-1', 'longPress');
    const cell = tableCell();
    cell.textContent = 'Selected text';
    document.getSelection()!.selectAllChildren(cell);

    click(handlers, false, cell, 600);

    expect(postedMessages().map((m) => m['type'])).not.toContain('iframe-open-media');
  });
});
