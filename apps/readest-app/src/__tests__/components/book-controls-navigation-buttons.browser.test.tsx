/**
 * What floats at the bottom of a book while another book's toolbar shows
 * Android's navigation buttons (#9231): the buttons are the screen's, so they
 * cover this book too, whichever book was tapped.
 *
 * Needs real layout, so it runs as a browser test.
 */
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { page } from 'vitest/browser';

import '@/styles/globals.css';
import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';

const { reader, view } = vi.hoisted(() => {
  const history = Object.assign(new EventTarget(), { canGoBack: true, canGoForward: false });
  const view = Object.assign(new EventTarget(), { history, renderer: new EventTarget() });
  return {
    view,
    reader: {
      hoveredBookKey: 'other-book' as string | null,
      viewStates: { book: {} },
      getView: () => view,
      getViewState: () => null,
      getProgress: () => null,
      getViewSettings: () => null,
    },
  };
});

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { isMobile: true, isAndroidApp: true, hasSafeAreaInset: true } }),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: (select?: (state: typeof reader) => unknown) =>
    select ? select(reader) : reader,
}));
vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({ getConfig: () => null, getBookData: () => null })),
}));

const { panelRenderers } = await import('@/app/reader/utils/pageOverflow');
const { useVimFindStore } = await import('@/store/vimFindStore');
const { default: JumpReturn } = await import('@/app/reader/components/JumpReturn');
const { default: WholePageButton } = await import('@/app/reader/components/WholePageButton');
const { default: VimCommandLine } = await import('@/app/reader/components/VimCommandLine');
const { default: ContentNavBar } = await import('@/app/reader/components/sidebar/ContentNavBar');

const gridInsets = { top: 0, right: 0, bottom: 0, left: 0 };
const noop = () => {};
const long = 'A very long name that is cut off at the end of its line '.repeat(4);

// Each at the bottom of its book, as wide as its text lets it be.
const controls: Record<string, ReactNode> = {
  'the jump back button': <JumpReturn bookKey='book' gridInsets={gridInsets} />,
  'the whole page button': <WholePageButton bookKey='book' gridInsets={gridInsets} />,
  'the search line': <VimCommandLine bookKey='book' gridInsets={gridInsets} />,
  'the search results bar': (
    <ContentNavBar
      bookKey='book'
      gridInsets={gridInsets}
      title={long}
      section={long}
      hasPrevious
      hasNext
      onClose={noop}
      onPrevious={noop}
      onNext={noop}
    />
  ),
};

const CELL = { width: 400, height: 380 };
const edges = (control: ReactNode) => {
  // Closing the reader ends the search, so each render starts one.
  useVimFindStore.setState({ bookKey: 'book', typing: false, term: long });
  const { container } = render(
    <div
      style={
        {
          position: 'fixed',
          left: 0,
          top: 0,
          ...CELL,
          '--cell-navigation-bar-right': '48px',
          '--cell-navigation-bar-bottom': '40px',
          '--cell-navigation-bar-left': '0px',
        } as React.CSSProperties
      }
    >
      {control}
    </div>,
  );
  act(() => {
    view.dispatchEvent(new CustomEvent('reader-jump', { detail: { from: long, to: 'Two' } }));
  });
  const root = container.firstElementChild!.firstElementChild!;
  for (const animation of root.getAnimations({ subtree: true })) animation.finish();
  const boxes = [root, ...root.querySelectorAll('button, span')]
    .filter((element) => getComputedStyle(element).pointerEvents !== 'none')
    .map((element) => element.getBoundingClientRect())
    .filter((rect) => rect.width);
  const found = {
    right: Math.max(...boxes.map((rect) => rect.right)),
    bottom: Math.max(...boxes.map((rect) => rect.bottom)),
  };
  cleanup();
  return found;
};

beforeEach(async () => {
  panelRenderers.add(view.renderer);
  await page.viewport(800, 380);
  reader.hoveredBookKey = 'other-book';
});
afterEach(() => {
  cleanup();
  delete document.documentElement.dataset['navigationBar'];
});

describe('controls at the bottom of a book while another shows the buttons', () => {
  it.each(Object.keys(controls))('moves %s clear of them', (name) => {
    const hidden = edges(controls[name]);
    document.documentElement.dataset['navigationBar'] = 'over';
    const shown = edges(controls[name]);
    expect(shown.bottom).toBeCloseTo(hidden.bottom - 40, 1);
    expect(shown.right).toBeLessThanOrEqual(CELL.width - 48);
  });
});
