// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import SectionInfo from '@/app/reader/components/SectionInfo';

const h = vi.hoisted(() => ({ marginTopPx: 44 }));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { isAndroidApp: false, isMobile: true } }),
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({
    systemUIVisible: false,
    statusBarHeight: 0,
    isIPhoneDuo: false,
  }),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    hoveredBookKey: '',
    getView: () => null,
    getViewSettings: () => ({ marginTopPx: h.marginTopPx }),
    setHoveredBookKey: vi.fn(),
  }),
}));
vi.mock('@/store/bookDataStore', () => {
  const state = { getBookData: () => undefined };
  return {
    useBookDataStore: <R,>(selector?: (s: typeof state) => R) =>
      selector ? selector(state) : state,
  };
});
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));

vi.mock('@/store/readerProgressStore', () => ({
  useBookProgressValue: () => 'Chapter 1',
  usePagePreview: () => null,
}));

// A 62px corner and a 62px notch, as on an iPhone 18 Pro (#9580). Rendered to a
// string: happy-dom and jsdom drop a `padding-left` with max().
const padding = (marginTopPx: number, cornerRadii = { left: 62, right: 62 }) => {
  h.marginTopPx = marginTopPx;
  const html = renderToStaticMarkup(
    <SectionInfo
      bookKey='book-1'
      showDoubleBorder={false}
      isScrolled={false}
      isVertical={false}
      isEink={false}
      horizontalGap={0}
      contentInsets={{ top: 62, right: 0, bottom: 0, left: 0 }}
      gridInsets={{ top: 62, right: 0, bottom: 0, left: 0 }}
      cornerRadii={cornerRadii}
    />,
  );
  return ['left', 'right'].map((side) => html.match(`padding-${side}:([^;"]+)`)?.[1]);
};

describe('SectionInfo at rounded screen corners', () => {
  it('keeps a title lifted into the notch clear of the corner arc', () => {
    expect(padding(-62)).toEqual(['max(calc(0% + 0px), 50.4px)', 'max(calc(0% + 0px), 50.4px)']);
    expect(padding(0)).toEqual(['max(calc(0% + 0px), 5.6px)', 'max(calc(0% + 0px), 5.6px)']);
  });

  it('keeps the regular padding below the arc, and on a side without a corner', () => {
    expect(padding(44)).toEqual(['calc(0% + 0px)', 'calc(0% + 0px)']);
    expect(padding(-62, { left: 62, right: 0 })).toEqual([
      'max(calc(0% + 0px), 50.4px)',
      'calc(0% + 0px)',
    ]);
  });
});
