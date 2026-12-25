// @vitest-environment happy-dom
import { afterEach, describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';
import HintInfo from '@/app/reader/components/HintInfo';
import SectionInfo from '@/app/reader/components/SectionInfo';

let currentMarginTopPx = 44;
let uiDir = 'ltr';

vi.mock('@/utils/rtl', () => ({ getDirFromUILanguage: () => uiDir }));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { isAndroidApp: false, isMobile: true } }),
}));

vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ systemUIVisible: false, statusBarHeight: 0 }),
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    hoveredBookKey: '',
    getView: () => null,
    getViewSettings: () => ({ marginTopPx: currentMarginTopPx }),
    setHoveredBookKey: vi.fn(),
  }),
}));

vi.mock('@/store/bookDataStore', () => {
  const state = { getBookData: () => ({ isFixedLayout: false }) };
  return {
    useBookDataStore: <R,>(selector?: (s: typeof state) => R) =>
      selector ? selector(state) : state,
  };
});

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

const baseProps = {
  bookKey: 'book-1',
  showDoubleBorder: false,
  isScrolled: false,
  isVertical: false,
  isEink: false,
  horizontalGap: 5,
  contentInsets: { top: 89, right: 10, bottom: 0, left: 10 },
  gridInsets: { top: 45, right: 0, bottom: 0, left: 0 },
};

const renderBands = (marginTopPx: number) => {
  currentMarginTopPx = marginTopPx;
  const contentInsets = { ...baseProps.contentInsets, top: baseProps.gridInsets.top + marginTopPx };
  const props = { ...baseProps, contentInsets };
  const hint = render(<HintInfo {...props} />).container.querySelector('.hintinfo') as HTMLElement;
  const section = render(<SectionInfo {...props} />).container.querySelector(
    '.sectioninfo',
  ) as HTMLElement;
  return { hint, section };
};

describe('HintInfo shares the header title band', () => {
  // The transient hint ("Reading Progress Synced") is rendered opposite the
  // section title in the same header band, so it has to follow the band when
  // the top margin moves it. Pinned to a fixed 44px strip it drifted below the
  // title on any smaller margin.
  it('matches the section title band at the default 44px margin', () => {
    const { hint, section } = renderBands(44);

    expect(hint.style.top).toBe(section.style.top);
    expect(hint.style.height).toBe(section.style.height);
    expect(hint.style.top).toBe('45px');
    expect(hint.style.height).toBe('44px');
  });

  it('follows the band when the top margin shrinks', () => {
    const { hint, section } = renderBands(20);

    expect(hint.style.top).toBe(section.style.top);
    expect(hint.style.height).toBe(section.style.height);
    expect(hint.style.height).toBe('20px');
  });

  it('lifts into the notch with the title on a negative margin', () => {
    const { hint, section } = renderBands(-20);

    expect(hint.style.top).toBe(section.style.top);
    expect(hint.style.height).toBe(section.style.height);
    expect(hint.style.top).toBe('9px');
    expect(hint.style.height).toBe('16px');
  });
});

describe('HintInfo at rounded screen corners (#9580)', () => {
  const CLEAR = 'inset-inline-end: max(calc(0% + 0px), 50.4px)';
  const REGULAR = 'inset-inline-end: calc(0% + 0px)';
  const end = (marginTopPx: number, cornerRadii = { left: 62, right: 62 }) =>
    render(
      <HintInfo
        {...baseProps}
        horizontalGap={0}
        gridInsets={{ top: 62, right: 0, bottom: 0, left: 0 }}
        contentInsets={{ top: 62 + marginTopPx, right: 0, bottom: 0, left: 0 }}
        cornerRadii={cornerRadii}
      />,
    )
      .container.querySelector('.hintinfo')!
      .getAttribute('style');

  afterEach(() => {
    uiDir = 'ltr';
  });

  it('keeps clear of the corner arc once lifted into the notch', () => {
    expect(end(-62)).toContain(CLEAR);
    expect(end(44)).toContain(REGULAR);
  });

  it('follows the corner on its own side only, next to another book', () => {
    expect(end(-62, { left: 62, right: 0 })).toContain(REGULAR);
    expect(end(-62, { left: 0, right: 62 })).toContain(CLEAR);
    uiDir = 'rtl';
    expect(end(-62, { left: 62, right: 0 })).toContain(CLEAR);
    expect(end(-62, { left: 0, right: 62 })).toContain(REGULAR);
  });
});

describe('HintInfo vertical band at large side margins (#7912)', () => {
  // In vertical mode the hint shares the title's band next to the text.
  it('sits against the text with the title in a 144px right margin', () => {
    const props = {
      ...baseProps,
      isVertical: true,
      gridInsets: { top: 0, right: 0, bottom: 0, left: 0 },
      contentInsets: { top: 16, right: 144, bottom: 16, left: 144 },
    };
    const hint = render(<HintInfo {...props} />).container.querySelector(
      '.hintinfo',
    ) as HTMLElement;
    const section = render(<SectionInfo {...props} />).container.querySelector(
      '.sectioninfo',
    ) as HTMLElement;

    expect(hint.style.right).toBe('calc(112px)');
    expect(hint.style.width).toBe('32px');
    expect(hint.style.right).toBe(section.style.right);
    expect(hint.style.width).toBe(section.style.width);
  });
});
