// @vitest-environment happy-dom
import { render, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BookDoc, TOCItem } from '@/libs/document';
import type { TOCListItem } from '@/app/reader/components/sidebar/TOCItem';
import { useBookDataStore, type BookData } from '@/store/bookDataStore';

let mockViewSettings: { isEink: boolean; showTOCThumbnails?: boolean };
let renderedRowCount: number | undefined;
let renderedRows: TOCListItem[];

vi.mock('@/store/readerStore', () => {
  const state = {
    getView: () => undefined,
    getViewSettings: () => mockViewSettings,
    getProgress: () => null,
  };
  return {
    useReaderStore: <R,>(selector?: (s: typeof state) => R) => (selector ? selector(state) : state),
  };
});

vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: () => ({ sideBarBookKey: 'book1', isSideBarVisible: true }),
}));

vi.mock('@/services/nav', () => ({ findParentPath: () => [] }));

vi.mock('@/utils/event', () => ({
  eventDispatcher: { dispatch: vi.fn(), on: vi.fn(), off: vi.fn() },
}));

vi.mock('@/utils/misc', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getContentMd5: (s: string) => s,
}));

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));

vi.mock('@/app/reader/hooks/useTextTranslation', () => ({
  useTextTranslation: () => {},
}));

vi.mock('react-virtuoso', async () => {
  const ReactMod = await import('react');
  return {
    Virtuoso: ReactMod.forwardRef((props: { data: TOCListItem[] }, _ref: React.Ref<unknown>) => {
      renderedRowCount = props.data.length;
      renderedRows = props.data;
      return null;
    }),
  };
});

vi.mock('overlayscrollbars-react', () => ({
  useOverlayScrollbars: () => [vi.fn(), () => undefined],
}));

// eslint-disable-next-line import/first
import TOCView from '@/app/reader/components/sidebar/TOCView';

// A 6-page PDF without an outline: the TOC lists every page as a thumbnail.
const pdfDoc = {
  sections: Array.from({ length: 6 }, (_, i) => ({ id: i })),
  rendition: { layout: 'pre-paginated' },
  getPageThumbnail: vi.fn(),
} as unknown as BookDoc;
const noToc: TOCItem[] = [];

beforeEach(() => {
  mockViewSettings = { isEink: false };
  renderedRowCount = undefined;
});

afterEach(() => {
  cleanup();
  useBookDataStore.setState({ booksData: {} });
});

describe('TOCView page thumbnails toggle', () => {
  it('shows page thumbnails by default', () => {
    render(<TOCView bookKey='book1' bookDoc={pdfDoc} toc={noToc} />);
    expect(renderedRowCount).toBeGreaterThan(0);
  });

  it('hides page thumbnails when showTOCThumbnails is off', () => {
    mockViewSettings = { isEink: false, showTOCThumbnails: false };
    render(<TOCView bookKey='book1' bookDoc={pdfDoc} toc={noToc} />);
    expect(renderedRowCount).toBe(0);
  });
});

describe('TOCView of a comic', () => {
  const setFormat = (format: string, docFormat = format) =>
    useBookDataStore.setState({
      booksData: { book1: { id: 'book1', book: { format }, docFormat } as unknown as BookData },
    });
  const summarize = () =>
    renderedRows.map((row) => ('item' in row ? row.item.label : row.pages.join(',')));

  // A cover, then a folder of three pages and one of two.
  const page = (index: number) => ({ label: `${index}.jpg`, href: `${index}.jpg`, index });
  const folder = (id: number, index: number, count: number) => ({
    id,
    label: `Chapter ${id}`,
    href: `Chapter ${id}/`,
    index,
    subitems: Array.from({ length: count }, (_, i) => page(index + i)),
  });
  const chapters = [page(0), folder(1, 1, 3), folder(2, 4, 2)] as TOCItem[];
  // Without folders the TOC lists every image.
  const images = Array.from({ length: 6 }, (_, i) => page(i));

  it('lists the pages of a flat comic as thumbnails instead of file names', () => {
    setFormat('CBZ');
    render(<TOCView bookKey='book1' bookDoc={pdfDoc} toc={images as TOCItem[]} />);
    expect(summarize()).toEqual(['0,1,2', '3,4,5']);
  });

  it('keeps the chapter folders, folded, between the loose pages', () => {
    setFormat('CBZ');
    render(<TOCView bookKey='book1' bookDoc={pdfDoc} toc={chapters} />);
    expect(summarize()).toEqual(['0', 'Chapter 1', 'Chapter 2']);
  });

  it('goes back to the file names when thumbnails are off', () => {
    mockViewSettings = { isEink: false, showTOCThumbnails: false };
    setFormat('CBZ');
    render(<TOCView bookKey='book1' bookDoc={pdfDoc} toc={images as TOCItem[]} />);
    expect(summarize()).toEqual(images.map(({ label }) => label));
  });

  it('shows thumbnails for a comic whose library format is its source', () => {
    setFormat('ABS', 'CBZ');
    render(<TOCView bookKey='book1' bookDoc={pdfDoc} toc={images as TOCItem[]} />);
    expect(summarize()).toEqual(['0,1,2', '3,4,5']);
  });
});
