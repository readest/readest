import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';

// Someone who turns pages with buttons rests a thumb on the page, and the long
// press selected text (#10174). Behavior has a switch for it. Android sends a
// cancelable `selectstart` for a long press; iOS doesn't, and is told natively
// (FoliateViewer).

const h = vi.hoisted(() => ({
  view: {
    renderer: { containerPosition: 0, scrollLocked: false, getContents: () => [] },
  },
  appService: { isAndroidApp: true, isMobile: true, isMobileApp: true },
  osPlatform: 'android',
  viewSettings: { scrolled: false } as Record<string, boolean>,
  instantHighlight: false,
  instantDown: vi.fn(() => true),
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: h.appService }),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => h.view,
    getViewSettings: () => h.viewSettings,
    getProgress: () => null,
  }),
}));
vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({ getBookData: () => ({ isFixedLayout: false }) })),
}));
vi.mock('@/utils/event', () => ({
  eventDispatcher: { onSync: vi.fn(), offSync: vi.fn(), on: vi.fn(), off: vi.fn() },
}));
vi.mock('@/utils/bridge', () => ({
  setSelectionSuppressed: vi.fn(async () => {}),
}));
vi.mock('@/app/reader/hooks/useInstantAnnotation', () => ({
  useInstantAnnotation: () => ({
    isInstantAnnotationEnabled: () => h.instantHighlight,
    handleInstantAnnotationPointerDown: h.instantDown,
    handleInstantAnnotationPointerMove: vi.fn(),
    handleInstantAnnotationPointerCancel: vi.fn(),
    handleInstantAnnotationPointerUp: vi.fn(),
    reapplyInstantAnnotation: vi.fn(),
    cancelInstantAnnotation: vi.fn(),
  }),
}));
vi.mock('@/utils/misc', async (importActual) => {
  const actual = await importActual<typeof import('@/utils/misc')>();
  return { ...actual, getOSPlatform: () => h.osPlatform };
});

import { useTextSelector } from '@/app/reader/hooks/useTextSelector';

const setup = () => {
  const noop = vi.fn();
  return renderHook(() =>
    useTextSelector(
      'book-1',
      { top: 0, right: 0, bottom: 0, left: 0 },
      noop,
      noop,
      noop,
      vi.fn(async (range: Range) => range.toString()),
      noop,
    ),
  );
};

const makeDoc = () => {
  const iframe = document.createElement('iframe');
  document.body.appendChild(iframe);
  const doc = iframe.contentDocument!;
  doc.body.innerHTML = '<p>a close friend</p>';
  return doc;
};

const pointer = (type: string, pointerType: string) =>
  ({
    type,
    pointerType,
    button: 0,
    clientX: 10,
    clientY: 10,
    target: null,
  }) as unknown as PointerEvent;

// The event the webview sends before a gesture selects text. Returns whether the
// page let it.
const select = (result: ReturnType<typeof setup>['result'], doc: Document) => {
  const event = new (doc.defaultView as Window & typeof globalThis).Event('selectstart', {
    bubbles: true,
    cancelable: true,
  });
  result.current.handleSelectStart(event);
  return !event.defaultPrevented;
};

beforeEach(() => {
  document.body.innerHTML = '';
  h.appService = { isAndroidApp: true, isMobile: true, isMobileApp: true };
  h.osPlatform = 'android';
  h.viewSettings = { scrolled: false, disableLongPressSelect: true };
  h.instantHighlight = false;
  h.instantDown.mockClear();
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('Long Press to Select Text turned off', () => {
  test('a finger resting on the page selects nothing', () => {
    const { result } = setup();
    const doc = makeDoc();
    result.current.handlePointerDown(doc, 0, pointer('pointerdown', 'touch'));
    expect(select(result, doc)).toBe(false);
  });

  test('it selects as before with the switch on', () => {
    h.viewSettings = { scrolled: false, disableLongPressSelect: false };
    const { result } = setup();
    const doc = makeDoc();
    result.current.handlePointerDown(doc, 0, pointer('pointerdown', 'touch'));
    expect(select(result, doc)).toBe(true);
  });

  test.each(['pen', 'mouse'])('a %s still selects', (pointerType) => {
    const { result } = setup();
    const doc = makeDoc();
    result.current.handlePointerDown(doc, 0, pointer('pointerdown', pointerType));
    // A pen sends the touch events of a finger as well.
    if (pointerType === 'pen') result.current.handleTouchStart();
    expect(select(result, doc)).toBe(true);
  });

  test('keys still select once the finger is up', async () => {
    const { result } = setup();
    const doc = makeDoc();
    result.current.handlePointerDown(doc, 0, pointer('pointerdown', 'touch'));
    await result.current.handlePointerUp(doc, 0, pointer('pointerup', 'touch'));
    expect(select(result, doc)).toBe(true);
  });

  test('a resting finger does not highlight with the instant highlighter either', () => {
    h.instantHighlight = true;
    const { result } = setup();
    const doc = makeDoc();
    result.current.handlePointerDown(doc, 0, pointer('pointerdown', 'touch'));
    expect(h.instantDown).not.toHaveBeenCalled();
    result.current.handlePointerDown(doc, 0, pointer('pointerdown', 'pen'));
    expect(h.instantDown).toHaveBeenCalledTimes(1);
  });

  // The switch is only shown in the mobile apps.
  test('the web app is left alone', () => {
    h.appService = { isAndroidApp: false, isMobile: true, isMobileApp: false };
    const { result } = setup();
    const doc = makeDoc();
    result.current.handlePointerDown(doc, 0, pointer('pointerdown', 'touch'));
    expect(select(result, doc)).toBe(true);
  });
});
