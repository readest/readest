import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';

// A selection made by vim find, and the keys that extend it, never run the instant quick
// action (#7281). Going back past the start of the match, the selection can be the lone
// space before it: nothing to show the toolbar for, but not a new selection after it.

const h = vi.hoisted(() => ({
  view: {
    renderer: { containerPosition: 0, scrollLocked: false, getContents: () => [] },
    getCFI: () => 'epubcfi(/6/2!/4/2/1:0)',
  },
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { isMobile: false } }),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => h.view,
    getViewSettings: () => ({ scrolled: false }),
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
    isInstantAnnotationEnabled: () => false,
    handleInstantAnnotationPointerDown: vi.fn(),
    handleInstantAnnotationPointerMove: vi.fn(),
    handleInstantAnnotationPointerCancel: vi.fn(),
    handleInstantAnnotationPointerUp: vi.fn(),
    reapplyInstantAnnotation: vi.fn(),
    cancelInstantAnnotation: vi.fn(),
  }),
}));
vi.mock('@/utils/misc', async (importActual) => {
  const actual = await importActual<typeof import('@/utils/misc')>();
  return { ...actual, getOSPlatform: () => 'linux' };
});

import { useTextSelector } from '@/app/reader/hooks/useTextSelector';

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('a selection made by find', () => {
  const setup = () => {
    const setSelection = vi.fn();
    const noop = vi.fn();
    const { result } = renderHook(() =>
      useTextSelector(
        'book-1',
        { top: 0, right: 0, bottom: 0, left: 0 },
        setSelection,
        noop,
        noop,
        vi.fn(async (range: Range) => range.toString()),
        noop,
      ),
    );
    const iframe = document.createElement('iframe');
    document.body.appendChild(iframe);
    const doc = iframe.contentDocument!;
    doc.body.innerHTML = '<p>Hello world</p>';
    const text = doc.querySelector('p')!.firstChild!;
    const select = (anchor: number, focus: number) => {
      doc.getSelection()!.setBaseAndExtent(text, anchor, text, focus);
      result.current.handleSelectionchange(doc, 0);
    };
    result.current.handleRendererRelocate(
      new CustomEvent('relocate', { detail: { reason: 'selection' } }),
    );
    select(6, 11);
    return { setSelection, select };
  };
  const published = async (setSelection: ReturnType<typeof vi.fn>, text: string) => {
    await waitFor(() => expect(setSelection.mock.lastCall?.[0].text).toBe(text));
    return !!setSelection.mock.lastCall![0].quickActionHandled;
  };

  test('runs no quick action once the keys go back over the space before it', async () => {
    const { setSelection, select } = setup();
    expect(await published(setSelection, 'world')).toBe(true);

    select(6, 5); // " "
    select(6, 4); // "o "
    expect(await published(setSelection, 'o ')).toBe(true);
  });

  test('ends when the selection is cleared', async () => {
    const { setSelection, select } = setup();
    expect(await published(setSelection, 'world')).toBe(true);

    select(6, 6);
    select(0, 5);
    expect(await published(setSelection, 'Hello')).toBe(false);
  });
});
