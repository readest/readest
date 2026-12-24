import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, fireEvent } from '@testing-library/react';
import { page } from 'vitest/browser';
import { useState } from 'react';
import { DropdownProvider } from '@/context/DropdownContext';
import Menu from '@/components/Menu';
import LibraryHeader from '@/app/library/components/LibraryHeader';
import { DEFAULT_BOOK_SEARCH_CONFIG } from '@/services/constants';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book } from '@/types/book';
import { addLibrarySearchHistory } from '@/app/library/utils/searchHistory';

const platform = vi.hoisted(() => ({ trafficLightVisible: false }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, values?: Record<string, string>) =>
    Object.entries(values ?? {}).reduce(
      (text, [name, value]) => text.replace(`{{${name}}}`, value),
      key,
    ),
}));
vi.mock('@/hooks/useTrafficLight', () => ({
  useTrafficLight: () => ({ isTrafficLightVisible: platform.trafficLightVisible }),
}));
vi.mock('@/hooks/useShortcuts', () => ({ default: () => {} }));
vi.mock('@/app/library/components/SettingsMenu', () => ({
  default: () => <Menu className='settings-menu dropdown-content no-triangle mt-2'>Settings</Menu>,
}));
vi.mock('@/app/library/components/ImportMenu', () => ({ default: () => null }));
vi.mock('@/app/library/components/ViewMenu', () => ({
  default: () => (
    <Menu
      className='view-menu dropdown-content no-triangle mt-2'
      style={{ marginRight: window.innerWidth < 640 ? '-40px' : 0 }}
    >
      View
    </Menu>
  ),
}));
await import('@/styles/globals.css');
const noop = () => {};
afterEach(() => {
  cleanup();
  platform.trafficLightVisible = false;
  document.documentElement.dir = 'ltr';
  document.documentElement.removeAttribute('data-eink');
  document.documentElement.removeAttribute('data-theme');
  localStorage.clear();
  useLibraryStore.setState({ currentBookshelf: [] });
});

const renderHeader = (
  searchQuery = '',
  searchTarget: 'books' | 'text' = 'books',
  onSearchQueryChange: (query: string) => void = noop,
  onToggleSelectMode = noop,
) => {
  const Header = () => {
    const [query, setQuery] = useState(searchQuery);
    return (
      <DropdownProvider>
        <div className='relative w-full'>
          <LibraryHeader
            isSelectMode={false}
            isSelectAll={false}
            searchQuery={query}
            searchTarget={searchTarget}
            searchConfig={DEFAULT_BOOK_SEARCH_CONFIG}
            onPullLibrary={noop}
            onImportBooksFromFiles={noop}
            onOpenCatalogManager={noop}
            onOpenFeeds={noop}
            onToggleSelectMode={onToggleSelectMode}
            onSelectAll={noop}
            onDeselectAll={noop}
            onSearchConfigChange={noop}
            onSearchQueryChange={(next) => {
              setQuery(next);
              onSearchQueryChange(next);
            }}
            onSearchTargetChange={noop}
          />
        </div>
      </DropdownProvider>
    );
  };
  return render(<Header />);
};

describe('library search history layout', () => {
  for (const width of [320, 390, 768, 1200]) {
    for (const dir of ['ltr', 'rtl']) {
      for (const eink of [false, true]) {
        it(`fits the search field at ${width}px in ${dir}, e-ink ${eink}`, async () => {
          await page.viewport(width, 900);
          document.documentElement.dir = dir;
          document.documentElement.dataset['eink'] = String(eink);
          document.documentElement.dataset['theme'] = eink ? 'light' : 'dark';
          const longTerm = 'A very long search query for a whole series of books '.repeat(4).trim();
          addLibrarySearchHistory(longTerm, 'books');
          addLibrarySearchHistory('Dune', 'books');
          const { getByRole, getByText } = renderHeader();
          const input = getByRole('textbox');
          fireEvent.focus(input);
          const history = getByRole('region', { name: 'Search history' });
          const bounds = history.getBoundingClientRect();
          const inputBounds = input.getBoundingClientRect();
          expect(bounds.left).toBeCloseTo(inputBounds.left, 0);
          expect(bounds.right).toBeCloseTo(inputBounds.right, 0);
          expect(bounds.top).toBeGreaterThanOrEqual(inputBounds.bottom);
          expect(bounds.left).toBeGreaterThanOrEqual(0);
          expect(bounds.right).toBeLessThanOrEqual(width);
          const remove = getByRole('button', { name: `Remove ${longTerm} from search history` });
          expect(remove.getBoundingClientRect().width).toBeGreaterThanOrEqual(44);
          expect(remove.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
          const label = getByText(longTerm);
          expect(label.scrollWidth).toBeGreaterThan(label.clientWidth);
          const card = history.querySelector('.eink-bordered')!;
          if (eink) {
            expect(getComputedStyle(card).borderTopWidth).toBe('1px');
            expect(getComputedStyle(card).borderTopColor).toBe(getComputedStyle(card).color);
          }
          fireEvent.click(remove);
          expect(getByRole('button', { name: 'Dune' })).toBeTruthy();
        });
      }
    }
  }
});

describe('library search book count', () => {
  for (const width of [320, 344, 360, 375, 390, 393, 402, 420, 430, 440, 466]) {
    for (const [dir, target] of [
      ['ltr', 'books'],
      ['rtl', 'books'],
      ['ltr', 'text'],
      ['rtl', 'text'],
    ] as const) {
      it(`shows the whole number for ${target} search at ${width}px in ${dir}`, async () => {
        await page.viewport(width, 900);
        document.documentElement.dir = dir;
        useLibraryStore.setState({
          currentBookshelf: Array.from({ length: 128 }, () => ({}) as Book),
        });
        const { getByRole } = renderHeader('', target);
        const input = getByRole('textbox') as HTMLInputElement;
        const upToNumber = input.placeholder.slice(0, input.placeholder.indexOf('128') + 3);
        expect(upToNumber).toContain('128');
        const style = getComputedStyle(input);
        const start = Number.parseFloat(style.paddingInlineStart);
        const end = Number.parseFloat(style.paddingInlineEnd);
        const context = document.createElement('canvas').getContext('2d')!;
        context.font = style.font;
        // The placeholder may end in an ellipsis, but never inside the number.
        expect(context.measureText(`${upToNumber}…`).width).toBeLessThanOrEqual(
          input.clientWidth - start - end,
        );
        if (target === 'text') return;
        const field = input.getBoundingClientRect();
        const plus = getByRole('button', { name: 'Import Books' }).getBoundingClientRect();
        if (dir === 'ltr') expect(field.right - end).toBeLessThanOrEqual(plus.left);
        else expect(field.left + end).toBeGreaterThanOrEqual(plus.right);
      });
    }
  }
});

describe('library search actions', () => {
  for (const width of [390, 1200]) {
    it(`keeps native window button clearance and the start padding at ${width}px in RTL`, async () => {
      await page.viewport(width, 900);
      document.documentElement.dir = 'rtl';
      const start = getComputedStyle(renderHeader().container.querySelector('.titlebar')!);
      const startPadding = start.paddingRight;
      cleanup();
      platform.trafficLightVisible = true;
      const header = getComputedStyle(renderHeader().container.querySelector('.titlebar')!);
      expect(header.paddingLeft).toBe('64px');
      // The traffic lights take the left (end) side; the right (start) side
      // keeps the padding it has without them.
      expect(header.paddingRight).toBe(startPadding);
    });
  }
  for (const width of [320, 360]) {
    for (const dir of ['ltr', 'rtl']) {
      it(`keeps narrow search actions reachable at ${width}px in ${dir}`, async () => {
        await page.viewport(width, 900);
        document.documentElement.dir = dir;
        const clear = vi.fn();
        const select = vi.fn();
        const { queryByRole, getByRole } = renderHeader('Dune', 'books', clear, select);
        expect(queryByRole('button', { name: 'Import Books' })).toBeNull();
        const clearBounds = getByRole('button', { name: 'Clear Search' }).getBoundingClientRect();
        const selectBounds = getByRole('button', { name: 'Select Books' }).getBoundingClientRect();
        const distance = Math.abs(
          (clearBounds.left + clearBounds.right - selectBounds.left - selectBounds.right) / 2,
        );
        expect(distance).toBeGreaterThanOrEqual(clearBounds.width / 2 + 22);
        await page.getByRole('button', { name: 'Select Books' }).click();
        expect(select).toHaveBeenCalledOnce();
        await page.getByRole('button', { name: 'Clear Search' }).click();
        expect(clear).toHaveBeenCalledWith('');
        await page.getByRole('button', { name: 'Import Books' }).click();
        expect(getByRole('button', { name: 'Import Books' }).getAttribute('aria-expanded')).toBe(
          'true',
        );
      });
    }
  }
  for (const width of [320, 390, 768, 1200]) {
    for (const dir of ['ltr', 'rtl']) {
      for (const target of ['books', 'text'] as const) {
        it(`keeps ${target} query text clear of actions at ${width}px in ${dir}`, async () => {
          await page.viewport(width, 900);
          document.documentElement.dir = dir;
          const { getByRole } = renderHeader('A long book title to search for', target);
          const input = getByRole('textbox');
          const bounds = input.getBoundingClientRect();
          const style = getComputedStyle(input);
          const textLeft = bounds.left + Number.parseFloat(style.paddingLeft);
          const textRight = bounds.right - Number.parseFloat(style.paddingRight);
          const clear = getByRole('button', { name: 'Clear Search' }).getBoundingClientRect();
          if (dir === 'ltr') expect(textRight).toBeLessThanOrEqual(clear.left - 4);
          else expect(textLeft).toBeGreaterThanOrEqual(clear.right + 4);
          expect(textRight - textLeft).toBeGreaterThanOrEqual(width === 320 ? 48 : 24);
          expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
        });
      }
      if (width <= 480) continue;
      it(`centers Select Books between Import and the input end at ${width}px in ${dir}`, async () => {
        await page.viewport(width, 900);
        document.documentElement.dir = dir;
        const { getByRole } = renderHeader();
        const input = getByRole('textbox').getBoundingClientRect();
        const plusButton = getByRole('button', { name: 'Import Books' });
        const selectButton = getByRole('button', { name: 'Select Books' });
        const plus = plusButton.getBoundingClientRect();
        const select = selectButton.getBoundingClientRect();
        const plusCenter = (plus.left + plus.right) / 2;
        const selectCenter = (select.left + select.right) / 2;
        expect(selectCenter).toBeCloseTo(
          (plusCenter + (dir === 'ltr' ? input.right : input.left)) / 2,
          0,
        );
        const plusHitWidth = Number.parseFloat(getComputedStyle(plusButton, '::before').width);
        const selectHitWidth = Number.parseFloat(getComputedStyle(selectButton, '::before').width);
        expect(selectHitWidth).toBeGreaterThanOrEqual(44);
        expect(Math.abs(selectCenter - plusCenter)).toBeGreaterThanOrEqual(
          (plusHitWidth + selectHitWidth) / 2,
        );
      });
    }
  }
  for (const dir of ['ltr', 'rtl']) {
    it(`narrows the space around the Select Books icon on a phone in ${dir}`, async () => {
      document.documentElement.dir = dir;
      for (const width of [320, 390, 440]) {
        await page.viewport(width, 900);
        const { getByRole } = renderHeader();
        const field = getByRole('textbox').getBoundingClientRect();
        const iconOf = (name: string) =>
          getByRole('button', { name }).querySelector('svg')!.getBoundingClientRect();
        const plus = iconOf('Import Books');
        const select = iconOf('Select Books');
        const [before, after] =
          dir === 'ltr'
            ? [select.left - plus.right, field.right - select.right]
            : [plus.left - select.right, select.left - field.left];
        expect(before).toBeLessThanOrEqual(13);
        expect(after).toBeLessThanOrEqual(10);
        cleanup();
      }
    });
    it(`brings Select Books closer to Import on a phone in ${dir}`, async () => {
      document.documentElement.dir = dir;
      const distanceAt = async (width: number) => {
        await page.viewport(width, 900);
        const { getByRole } = renderHeader();
        const plusButton = getByRole('button', { name: 'Import Books' });
        const selectButton = getByRole('button', { name: 'Select Books' });
        const plus = plusButton.getBoundingClientRect();
        const select = selectButton.getBoundingClientRect();
        // A tap anywhere on either button still lands on that button.
        for (const button of [plusButton, selectButton]) {
          const box = button.getBoundingClientRect();
          const y = (box.top + box.bottom) / 2;
          for (let x = box.left + 0.5; x < box.right; x += 1) {
            expect(document.elementFromPoint(x, y)?.closest('button')).toBe(button);
          }
        }
        cleanup();
        return Math.abs((select.left + select.right - plus.left - plus.right) / 2);
      };
      const wide = await distanceAt(768);
      for (const width of [320, 390]) {
        expect(await distanceAt(width)).toBeLessThan(wide);
      }
    });
  }
});

it.each([
  390, 627,
])('matches mobile menu gaps and dismisses outside taps at %ipx', async (width) => {
  await page.viewport(width, 900);
  const { container, getByRole } = renderHeader();
  const gaps: number[] = [];
  for (const [label, selector] of [
    ['View Menu', '.view-menu'],
    ['Settings Menu', '.settings-menu'],
  ]) {
    const toggle = getByRole('button', { name: label });
    fireEvent.click(toggle);
    const menu = container.querySelector(selector!) as HTMLElement;
    const overlay = container.querySelector('.overlay') as HTMLElement;
    gaps.push(menu.getBoundingClientRect().top - toggle.getBoundingClientRect().bottom);
    expect(menu.getBoundingClientRect().right).toBeCloseTo(width - 16, 0);
    expect(getComputedStyle(overlay).position).toBe('fixed');
    const outside = document.elementFromPoint(16, 880) as HTMLElement;
    expect(outside).toBe(overlay);
    fireEvent.click(outside);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  }
  expect(gaps[0]).toBe(gaps[1]);
});
