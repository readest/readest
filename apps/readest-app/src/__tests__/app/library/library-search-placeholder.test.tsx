// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import LibraryHeader from '@/app/library/components/LibraryHeader';
import type { LibrarySearchTarget } from '@/types/book';

const media = vi.hoisted(() => ({ isPhone: false }));

vi.mock('react-responsive', () => ({
  useMediaQuery: () => media.isPhone,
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
    media.isPhone = false;
  });

  it('keeps the book count in the placeholder on wider screens', () => {
    const { getByRole } = renderHeader('books');
    expect(getByRole('textbox').getAttribute('placeholder')).toBe('Search in 6 Book(s)...');
  });

  it('uses a placeholder that fits beside the field buttons on a phone', () => {
    media.isPhone = true;
    const { getByRole } = renderHeader('books');
    expect(getByRole('textbox').getAttribute('placeholder')).toBe('Search...');
  });

  it('uses the short placeholder for full-text search on a phone too', () => {
    media.isPhone = true;
    const { getByRole } = renderHeader('text');
    expect(getByRole('textbox').getAttribute('placeholder')).toBe('Search...');
  });
});
