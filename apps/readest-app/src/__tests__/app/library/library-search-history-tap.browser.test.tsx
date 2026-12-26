import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { page } from 'vitest/browser';
import { useState } from 'react';
import LibraryHeader from '@/app/library/components/LibraryHeader';
import { DEFAULT_BOOK_SEARCH_CONFIG } from '@/services/constants';
import {
  addLibrarySearchHistory,
  loadLibrarySearchHistory,
} from '@/app/library/utils/searchHistory';

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, values?: Record<string, string>) =>
    Object.entries(values ?? {}).reduce(
      (text, [name, value]) => text.replace(`{{${name}}}`, value),
      key,
    ),
}));
vi.mock('@/hooks/useShortcuts', () => ({ default: () => {} }));
vi.mock('@/app/library/components/SettingsMenu', () => ({ default: () => null }));
vi.mock('@/app/library/components/ImportMenu', () => ({ default: () => null }));
vi.mock('@/app/library/components/ViewMenu', () => ({ default: () => null }));
await import('@/styles/globals.css');

const apply = vi.fn();
const noop = () => {};
let blurs = 0;

const Header = () => {
  const [query, setQuery] = useState('');
  return (
    <LibraryHeader
      isSelectMode={false}
      isSelectAll={false}
      searchQuery={query}
      searchTarget='books'
      searchConfig={DEFAULT_BOOK_SEARCH_CONFIG}
      onPullLibrary={noop}
      onImportBooksFromFiles={noop}
      onOpenCatalogManager={noop}
      onOpenFeeds={noop}
      onToggleSelectMode={noop}
      onSelectAll={noop}
      onDeselectAll={noop}
      onSearchConfigChange={noop}
      onSearchQueryChange={setQuery}
      onSearchQueryApply={(term) => {
        apply(term);
        setQuery(term);
      }}
      onSearchTargetChange={noop}
    />
  );
};

beforeEach(async () => {
  await page.viewport(390, 844);
  addLibrarySearchHistory('Earthsea', 'books');
  addLibrarySearchHistory('Dune', 'books');
  render(<Header />);
  await page.getByRole('textbox').click();
  blurs = 0;
  screen.getByRole('textbox').addEventListener('blur', () => blurs++);
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  apply.mockReset();
});

// WebKit, the engine of the iOS and macOS apps, doesn't focus a button on a
// press, so the field blurs to nothing and its blur closed the history before
// the click (#8494). Real clicks here. A press must also keep focus in the
// field, so the keyboard stays up on a phone; that check fails without the
// fix in Chromium too, where the pressed button takes focus.
describe('library search history presses', () => {
  it('applies a pressed history item', async () => {
    await page.getByRole('button', { name: 'Dune', exact: true }).click();
    expect(apply).toHaveBeenCalledWith('Dune');
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('Dune');
    expect(blurs).toBe(0);
  });

  it('removes a history item with its remove button', async () => {
    await page.getByRole('button', { name: 'Remove Dune from search history' }).click();
    expect(loadLibrarySearchHistory('books')).toEqual(['Earthsea']);
    expect(screen.getByRole('button', { name: 'Earthsea' })).toBeTruthy();
    expect(blurs).toBe(0);
  });

  it('clears the history with Clear All', async () => {
    await page.getByRole('button', { name: 'Clear search history' }).click();
    expect(loadLibrarySearchHistory('books')).toEqual([]);
    expect(screen.queryByRole('region', { name: 'Search history' })).toBeNull();
    expect(blurs).toBe(0);
  });
});
