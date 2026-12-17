import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';

import SectionInfo from '@/app/reader/components/SectionInfo';
import { DEFAULT_VIEW_CONFIG } from '@/services/constants';
import '@/styles/globals.css';

const state = vi.hoisted(() => ({ isFixedLayout: false, readingRulerEnabled: true }));

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { isAndroidApp: false, isMobile: true } }),
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ systemUIVisible: false, statusBarHeight: 0, isIPhoneDuo: false }),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    hoveredBookKey: null,
    getView: () => null,
    getViewSettings: () => ({
      ...DEFAULT_VIEW_CONFIG,
      marginTopPx: 44,
      readingRulerEnabled: state.readingRulerEnabled,
    }),
    setHoveredBookKey: () => {},
  }),
}));
vi.mock('@/store/readerProgressStore', () => ({
  useBookProgressValue: () => 'Chapter 1',
  usePagePreview: () => null,
}));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: (selector: (s: { getBookData: () => unknown }) => unknown) =>
    selector({ getBookData: () => ({ isFixedLayout: state.isFixedLayout }) }),
}));

const insets = { top: 0, right: 0, bottom: 0, left: 0 };

// The grid cell as BooksGrid lays it out: the header, then ReadingRuler's
// z-[5] layer (a dim panel over the top of the page and a resize handle
// reaching into the header band), then, while drawing, the handwriting canvas
// as a later z-auto sibling.
const renderCell = (drawing = false) =>
  render(
    <div className='relative h-screen w-full overflow-hidden'>
      <div className='absolute inset-0'>
        <SectionInfo
          bookKey='book-1'
          showDoubleBorder={false}
          isScrolled={false}
          isVertical={false}
          isEink={false}
          horizontalGap={5}
          contentInsets={{ top: 44, right: 44, bottom: 44, left: 44 }}
          gridInsets={insets}
        />
        <div className='pointer-events-none absolute inset-0 z-[5]'>
          <div data-testid='dim' className='absolute inset-x-0 top-0 h-[120px]' />
          <div data-testid='handle' className='pointer-events-auto absolute inset-x-0 top-8 h-4' />
        </div>
      </div>
      {drawing && <canvas data-testid='pen' className='pointer-events-auto absolute inset-0' />}
    </div>,
  );

const centerOf = (el: Element) => {
  const r = el.getBoundingClientRect();
  return [r.x + r.width / 2, r.y + r.height / 2] as const;
};

beforeEach(async () => {
  state.isFixedLayout = false;
  state.readingRulerEnabled = true;
  await page.viewport(800, 1200);
});

afterEach(() => cleanup());

describe('the running header with the reading ruler on (#5174)', () => {
  // Hit-testing follows paint order, so let both layers take the probe.
  const topLayerOverTitle = () => {
    const { container, getByTestId } = renderCell();
    const title = container.querySelector('.sectioninfo span') as HTMLElement;
    getByTestId('dim').style.pointerEvents = 'auto';
    title.style.pointerEvents = 'auto';
    return document.elementFromPoint(...centerOf(title))?.getAttribute('data-testid') ?? 'title';
  };

  it('paints the title above the ruler', () => {
    expect(topLayerOverTitle()).toBe('title');
  });

  it('leaves a blended fixed-layout title dimmed with the page', () => {
    state.isFixedLayout = true;
    expect(topLayerOverTitle()).toBe('dim');
  });

  it("leaves the ruler's resize handle its input in the header band", () => {
    const { container, getByTestId } = renderCell();
    const handle = getByTestId('handle');
    expect(document.elementFromPoint(400, 40)).toBe(handle);
    // Above the handle the band still takes the tap that shows the toolbar.
    expect(document.elementFromPoint(10, 20)).toBe(container.querySelector('.sectioninfo'));
  });

  it('leaves pen strokes in the header band to the drawing canvas', () => {
    const { container, getByTestId } = renderCell(true);
    const pen = getByTestId('pen');
    const title = container.querySelector('.sectioninfo span') as HTMLElement;
    expect(document.elementFromPoint(10, 20)).toBe(pen);
    expect(document.elementFromPoint(...centerOf(title))).toBe(pen);
  });

  it('keeps ink painted over the title with the ruler off, as before', () => {
    state.readingRulerEnabled = false;
    const { container, getByTestId } = renderCell(true);
    const title = container.querySelector('.sectioninfo span') as HTMLElement;
    title.style.pointerEvents = 'auto';
    expect(document.elementFromPoint(...centerOf(title))).toBe(getByTestId('pen'));
  });
});
