// @vitest-environment happy-dom
/**
 * With several books open the side panel shows one of them. A control that
 * belongs to a book opened the panel on whichever book it last showed, so the
 * second book's Table of Contents listed, and moved, the first (#9309).
 */
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import AnnotationNoteItem from '@/app/reader/components/annotator/AnnotationNoteItem';
import FooterBar from '@/app/reader/components/footerbar/FooterBar';
import { useBooknotesNav } from '@/app/reader/hooks/useBooknotesNav';
import { useSearchNav } from '@/app/reader/hooks/useSearchNav';
import { useSidebarStore } from '@/store/sidebarStore';
import type { BookNote } from '@/types/book';

dayjs.extend(relativeTime);

const { config, reader } = vi.hoisted(() => ({
  config: { booknotes: [], viewSettings: { sideBarTab: 'toc' } },
  reader: {
    viewStates: {},
    hoveredBookKey: 'book-2',
    setHoveredBookKey: () => {},
    bottomBarTab: '',
    setBottomBarTab: () => {},
    getView: () => null,
    getViewState: () => null,
    getProgress: () => null,
    getViewSettings: () => null,
  },
}));

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { isMobile: true }, envConfig: {} }),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: (select?: (state: typeof reader) => unknown) =>
    select ? select(reader) : reader,
}));
vi.mock('@/store/bookDataStore', () => {
  const state = {
    getConfig: () => config,
    setConfig: (_key: string, partial: Partial<typeof config>) => Object.assign(config, partial),
    getBookData: () => null,
  };
  return bookDataStoreHooks((select?: (store: typeof state) => unknown) =>
    select ? select(state) : state,
  );
});
vi.mock('@/app/reader/components/tts/TTSControl', () => ({ default: () => null }));
vi.mock('@/app/reader/components/rsvp', () => ({ RSVPControl: () => null }));

const insets = { top: 0, right: 0, bottom: 0, left: 0 };
const note = {
  id: 'n1',
  type: 'annotation',
  cfi: 'epubcfi(/6/2!/4/1:0)',
  note: 'A note',
  text: 'Text',
  createdAt: 1000,
  updatedAt: 1000,
} as BookNote;

beforeEach(() => {
  useSidebarStore.setState({ sideBarBookKey: 'book-1', isSideBarVisible: false });
  config.viewSettings = { sideBarTab: 'toc' };
});
afterEach(cleanup);

it.each<[string, () => void]>([
  [
    'Table of Contents in the toolbar',
    () => {
      render(
        <FooterBar bookKey='book-2' bookFormat='EPUB' isHoveredAnim={false} gridInsets={insets} />,
      );
      fireEvent.click(screen.getByLabelText('Table of Contents'));
    },
  ],
  [
    'the results of a search',
    () => {
      const { result } = renderHook(() => useSearchNav('book-2'));
      act(() => result.current.handleShowResults());
    },
  ],
  [
    'the list of annotations',
    () => {
      const { result } = renderHook(() => useBooknotesNav('book-2', []));
      act(() => result.current.handleShowResults());
    },
  ],
  [
    'the note in a popup',
    () => {
      render(
        <AnnotationNoteItem
          bookKey='book-2'
          note={note}
          isVertical={false}
          popupHeight={120}
          onDismiss={() => {}}
        />,
      );
      fireEvent.click(screen.getByText('A note'));
    },
  ],
])('opens the panel for the book of %s', (_name, open) => {
  open();

  const { isSideBarVisible, sideBarBookKey } = useSidebarStore.getState();
  expect({ isSideBarVisible, sideBarBookKey }).toEqual({
    isSideBarVisible: true,
    sideBarBookKey: 'book-2',
  });
});

// Using the other book's panel leaves the search view, which all books share.
it('shows the search results after the panel was used for another book', () => {
  useSidebarStore.setState({ isSearchBarVisible: false });
  const { result } = renderHook(() => useSearchNav('book-2'));

  act(() => result.current.handleShowResults());

  expect(useSidebarStore.getState().isSearchBarVisible).toBe(true);
});

// The annotations tab has a search of its own, which would show in their place.
it('leaves the annotations tab to show the search results', () => {
  config.viewSettings = { sideBarTab: 'annotations' };
  const { result } = renderHook(() => useSearchNav('book-2'));

  act(() => result.current.handleShowResults());

  expect(config.viewSettings.sideBarTab).toBe('toc');
});

it.each([
  ['annotation', 'annotations'],
  ['bookmark', 'bookmarks'],
] as const)('shows the tab the %s bar pages through', (type, tab) => {
  act(() => useSidebarStore.getState().setActiveBooknoteType('book-2', type));
  const { result } = renderHook(() => useBooknotesNav('book-2', []));

  act(() => result.current.handleShowResults());

  expect(config.viewSettings.sideBarTab).toBe(tab);
});

// A search left open would show its results in place of the contents.
it('leaves an open search to show the contents', () => {
  useSidebarStore.setState({ isSearchBarVisible: true });
  render(
    <FooterBar bookKey='book-2' bookFormat='EPUB' isHoveredAnim={false} gridInsets={insets} />,
  );

  fireEvent.click(screen.getByLabelText('Table of Contents'));

  expect(useSidebarStore.getState().isSearchBarVisible).toBe(false);
});

// Search results take the place of the bookmarks. The annotations tab has a
// search of its own, which narrows the list its bar pages through.
it.each([
  ['bookmark', false],
  ['annotation', true],
] as const)('opens the list of the %s bar with the search open: %s', (type, isOpen) => {
  useSidebarStore.setState({ isSearchBarVisible: true });
  act(() => useSidebarStore.getState().setActiveBooknoteType('book-2', type));
  const { result } = renderHook(() => useBooknotesNav('book-2', []));

  act(() => result.current.handleShowResults());

  expect(useSidebarStore.getState().isSearchBarVisible).toBe(isOpen);
});
