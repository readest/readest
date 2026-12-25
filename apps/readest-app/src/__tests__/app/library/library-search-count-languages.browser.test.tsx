import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { page } from 'vitest/browser';
import { createInstance, type i18n } from 'i18next';
import { DropdownProvider } from '@/context/DropdownContext';
import LibraryHeader from '@/app/library/components/LibraryHeader';
import { DEFAULT_BOOK_SEARCH_CONFIG } from '@/services/constants';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book, LibrarySearchTarget } from '@/types/book';
import translatedLangs from '../../../../i18n-langs.json';

const ui = vi.hoisted(() => ({ i18n: null as i18n | null }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, options?: Record<string, number | string>) =>
    ui.i18n!.t(key, { defaultValue: key, ...options }),
}));
vi.mock('@/hooks/useTrafficLight', () => ({
  useTrafficLight: () => ({ isTrafficLightVisible: false }),
}));
vi.mock('@/hooks/useShortcuts', () => ({ default: () => {} }));
vi.mock('@/app/library/components/SettingsMenu', () => ({ default: () => null }));
vi.mock('@/app/library/components/ImportMenu', () => ({ default: () => null }));
vi.mock('@/app/library/components/ViewMenu', () => ({ default: () => null }));
await import('@/styles/globals.css');

const LANGS = ['en', ...translatedLangs];
const noop = () => {};

const renderHeader = (searchTarget: LibrarySearchTarget) =>
  render(
    <DropdownProvider>
      <div className='relative w-full'>
        <LibraryHeader
          isSelectMode={false}
          isSelectAll={false}
          searchQuery=''
          searchTarget={searchTarget}
          searchConfig={DEFAULT_BOOK_SEARCH_CONFIG}
          onPullLibrary={noop}
          onImportBooksFromFiles={noop}
          onOpenCatalogManager={noop}
          onOpenFeeds={noop}
          onToggleSelectMode={noop}
          onSelectAll={noop}
          onDeselectAll={noop}
          onSearchConfigChange={noop}
          onSearchQueryChange={noop}
          onSearchTargetChange={noop}
        />
      </div>
    </DropdownProvider>,
  );

const setBookCount = (count: number) =>
  useLibraryStore.setState({
    currentBookshelf: Array.from({ length: count }, () => ({}) as Book),
  });

/** What the field shows, when its placeholder is missing the count or cuts into it. */
const cutCount = (input: HTMLInputElement, count: number) => {
  const text = input.placeholder;
  const end = text.indexOf(String(count)) + String(count).length;
  if (!text.includes(String(count))) return `no count: ${text}`;
  const style = getComputedStyle(input);
  const context = document.createElement('canvas').getContext('2d')!;
  context.font = style.font;
  const needed = context.measureText(end < text.length ? `${text.slice(0, end)}…` : text).width;
  const room =
    input.offsetWidth -
    Number.parseFloat(style.paddingLeft) -
    Number.parseFloat(style.paddingRight);
  return needed > room ? `cut: ${text}` : null;
};

describe('library search book count in every language', () => {
  const instances = new Map<string, i18n>();

  beforeAll(async () => {
    await document.fonts.load('300 14px Inter');
    await Promise.all(
      LANGS.map(async (lng) => {
        const translation = await (await fetch(`/locales/${lng}/translation.json`)).json();
        const instance = createInstance();
        await instance.init({
          lng,
          resources: { [lng]: { translation } },
          keySeparator: false,
          nsSeparator: false,
          interpolation: { escapeValue: false },
        });
        instances.set(lng, instance);
      }),
    );
  });

  afterEach(() => {
    cleanup();
    document.documentElement.dir = 'ltr';
    useLibraryStore.setState({ currentBookshelf: [] });
  });

  // 320 is the narrowest phone, 361 has the least room of the common ones, and
  // 481 is where the field gets its wider buttons back.
  for (const width of [320, 344, 361, 390, 481, 640]) {
    for (const target of ['books', 'text'] as const) {
      it(`shows the whole number for ${target} search at ${width}px`, async () => {
        await page.viewport(width, 900);
        const failures: Record<string, string> = {};
        for (const lng of LANGS) {
          ui.i18n = instances.get(lng)!;
          document.documentElement.dir = ui.i18n.dir();
          for (const count of [128, 1280]) {
            setBookCount(count);
            const { getByRole } = renderHeader(target);
            const failure = cutCount(getByRole('textbox') as HTMLInputElement, count);
            if (failure) failures[`${lng} ${count}`] = failure;
            cleanup();
          }
        }
        expect(failures).toEqual({});
      });
    }
  }

  it('says what it searches again once the field is wide enough', async () => {
    ui.i18n = instances.get('fr')!;
    setBookCount(128);
    await page.viewport(390, 900);
    const input = renderHeader('books').getByRole('textbox') as HTMLInputElement;
    expect(input.placeholder).toBe('128 livres');
    await act(() => page.viewport(480, 900));
    await vi.waitFor(() => expect(input.placeholder).toBe('Rechercher dans 128 Livres...'));
    await act(() => page.viewport(390, 900));
    await vi.waitFor(() => expect(input.placeholder).toBe('128 livres'));
  });

  it('keeps the number whole when a wider font arrives late', async () => {
    ui.i18n = instances.get('de')!;
    setBookCount(128);
    await page.viewport(361, 900);
    document.documentElement.style.setProperty('--font-sans', 'LateFont, sans-serif');
    const style = document.createElement('style');
    style.textContent = `@font-face {
      font-family: LateFont;
      src: url('/fonts/InterVariable.woff2');
      font-display: swap;
      size-adjust: 150%;
    }`;
    document.head.append(style);
    try {
      const input = renderHeader('books').getByRole('textbox') as HTMLInputElement;
      expect(getComputedStyle(input).fontFamily).toContain('LateFont');
      expect(input.placeholder).toBe('Suche in 128 Büchern...');
      await vi.waitFor(() => expect(input.placeholder).toBe('128 Bücher'));
      expect(cutCount(input, 128)).toBeNull();
    } finally {
      style.remove();
      document.documentElement.style.removeProperty('--font-sans');
    }
  });
});
