// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import LibraryHeader from '@/app/library/components/LibraryHeader';
import type { LibrarySearchTarget } from '@/types/book';

const media = vi.hoisted(() => ({ width: 1200 }));

vi.mock('react-responsive', () => ({
  useMediaQuery: ({ maxWidth }: { maxWidth: number }) => media.width <= maxWidth,
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { hasWindowBar: false } }),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, options?: { count?: number }) =>
    options?.count === undefined ? key : key.replace('{{count}}', String(options.count)),
}));

vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({
    systemUIVisible: false,
    statusBarHeight: 0,
    safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
    isIPhoneDuo: false,
  }),
}));

vi.mock('@/store/libraryStore', () => ({
  useLibraryStore: (select: (s: { currentBookshelf: unknown[] }) => unknown) =>
    select({ currentBookshelf: [{}, {}, {}, {}, {}, {}] }),
}));

vi.mock('@/hooks/useTrafficLight', () => ({
  useTrafficLight: () => ({ isTrafficLightVisible: false }),
}));

vi.mock('@/hooks/useShortcuts', () => ({ default: () => {} }));

vi.mock('@/app/library/components/SettingsMenu', () => ({ default: () => null }));
vi.mock('@/app/library/components/ImportMenu', () => ({ default: () => null }));
vi.mock('@/app/library/components/LibrarySearchOptionsMenu', () => ({ default: () => null }));
vi.mock('@/app/library/components/ViewMenu', () => ({ default: () => null }));

const renderHeader = (searchTarget: LibrarySearchTarget) =>
  render(
    <LibraryHeader
      isSelectMode={false}
      isSelectAll={false}
      onPullLibrary={vi.fn()}
      onImportBooksFromFiles={vi.fn()}
      onOpenCatalogManager={vi.fn()}
      onOpenFeeds={vi.fn()}
      onToggleSelectMode={vi.fn()}
      onSelectAll={vi.fn()}
      onDeselectAll={vi.fn()}
      searchQuery=''
      searchTarget={searchTarget}
      searchConfig={{} as never}
      onSearchConfigChange={vi.fn()}
      onSearchQueryChange={vi.fn()}
      onSearchTargetChange={vi.fn()}
    />,
  );

describe('Library search placeholder', () => {
  afterEach(() => {
    cleanup();
    media.width = 1200;
  });

  it('keeps the book count in the placeholder on wider screens', () => {
    const { getByRole } = renderHeader('books');
    expect(getByRole('textbox').getAttribute('placeholder')).toBe('Search in 6 Book(s)...');
  });

  it('says it searches contents on wider screens', () => {
    const { getByRole } = renderHeader('text');
    expect(getByRole('textbox').getAttribute('placeholder')).toBe(
      'Search contents in 6 Book(s)...',
    );
  });

  // Recent iPhones, 375 (13 mini) to 466 (iPhone Duo's cover); 360 is common on Android.
  it.each([
    360, 375, 390, 393, 402, 420, 430, 440, 466,
  ])('keeps the book count on a %ipx phone', (width) => {
    media.width = width;
    expect(renderHeader('books').getByRole('textbox').getAttribute('placeholder')).toBe(
      'Search in 6 Book(s)...',
    );
    cleanup();
    expect(renderHeader('text').getByRole('textbox').getAttribute('placeholder')).toBe(
      'Search in 6 Book(s)...',
    );
  });

  it.each([
    'books',
    'text',
  ] as const)('drops the count for %s search on an extremely narrow screen', (target) => {
    media.width = 344;
    const { getByRole } = renderHeader(target);
    expect(getByRole('textbox').getAttribute('placeholder')).toBe('Search...');
  });
});
