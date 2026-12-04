// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

import SectionInfo from '@/app/reader/components/SectionInfo';
import { DEFAULT_VIEW_CONFIG } from '@/services/constants';
import type { ViewSettings } from '@/types/book';

const mocks = vi.hoisted(() => ({
  viewSettings: null as unknown,
  topInset: 0,
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { isAndroidApp: false } }),
}));

vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ systemUIVisible: false, statusBarHeight: 0, isIPhoneDuo: false }),
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    hoveredBookKey: null,
    getView: () => null,
    getViewSettings: () => mocks.viewSettings,
    setHoveredBookKey: () => {},
  }),
}));

vi.mock('@/store/readerProgressStore', () => ({
  useBookProgressValue: () => 'Chapter 1',
  usePagePreview: () => null,
}));

vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: (selector: (s: { getBookData: () => null }) => unknown) =>
    selector({ getBookData: () => null }),
}));

vi.mock('@/utils/event', () => ({
  eventDispatcher: { dispatchSync: () => false },
}));

const settings = (overrides: Partial<ViewSettings> = {}): ViewSettings =>
  ({ ...DEFAULT_VIEW_CONFIG, ...overrides }) as ViewSettings;

const renderSectionInfo = () =>
  render(
    <SectionInfo
      bookKey='book-1'
      showDoubleBorder={false}
      isScrolled={false}
      isVertical={false}
      isEink={false}
      horizontalGap={0}
      contentInsets={{ top: 44, right: 44, bottom: 44, left: 44 }}
      gridInsets={{ top: mocks.topInset, right: 0, bottom: 0, left: 0 }}
    />,
  );

afterEach(() => cleanup());

describe('SectionInfo over the reading ruler', () => {
  // ReadingRuler paints its dim panels and band at z-[5]. The running header is
  // page chrome like the footer (ProgressBar z-10), so it must not be veiled by
  // the ruler; it also has to stay below the notch mask and the hover HeaderBar
  // (z-10), which would otherwise become unclickable.
  it('stays above the reading ruler layer in normal margins', () => {
    mocks.viewSettings = settings({ marginTopPx: 44 });
    mocks.topInset = 0;

    const { container } = renderSectionInfo();

    const sectionInfo = container.querySelector('.sectioninfo');
    expect(sectionInfo?.classList.contains('z-[6]')).toBe(true);
    expect(sectionInfo?.classList.contains('z-10')).toBe(false);
  });

  it('still wins over the notch mask when the header band is lifted', () => {
    mocks.viewSettings = settings({ marginTopPx: 8 });
    mocks.topInset = 44;

    const { container } = renderSectionInfo();

    expect(container.querySelector('.sectioninfo')?.classList.contains('z-10')).toBe(true);
  });
});
