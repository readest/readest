import { cleanup, render, screen } from '@testing-library/react';
import { page } from 'vitest/browser';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Book, BooksGroup } from '@/types/book';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: { librarySkeuomorphicCovers: false } }),
}));
vi.mock('@/components/BookCover', () => ({ default: () => null }));
vi.mock('@/utils/rtl', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/rtl')>()),
  getDirFromUILanguage: () => 'rtl',
}));
const { default: GroupItem } = await import('@/app/library/components/GroupItem');
await import('@/styles/globals.css');
afterEach(cleanup);

const group: BooksGroup = {
  id: 'g1',
  name: 'Series',
  displayName: 'Series',
  books: Array.from(
    { length: 12 },
    (_, i) => ({ hash: `h${i}`, format: 'EPUB', title: `Book ${i}`, updatedAt: 1 }) as Book,
  ),
  updatedAt: 1,
};

// A list-view group row in an RTL UI starts at the right edge, and its
// scrollLeft runs from 0 down to negative values toward the end.
describe('GroupItem list row in an RTL UI', () => {
  it('scrolls toward the end and back with arrows named by the side they sit on', async () => {
    await page.viewport(800, 600);
    const { container } = render(
      <div dir='rtl' style={{ width: 600 }}>
        <GroupItem mode='list' group={group} isSelectMode={false} groupSelected={false} />
      </div>,
    );
    const row = container.querySelector<HTMLElement>('.library-list-item')!;
    const middle = row.getBoundingClientRect().left + row.getBoundingClientRect().width / 2;

    // At the start only the end arrow shows, on the left.
    const toEnd = await screen.findByRole('button', { name: 'Scroll left' });
    expect(screen.queryByRole('button', { name: 'Scroll right' })).toBeNull();
    expect(toEnd.getBoundingClientRect().left).toBeLessThan(middle);

    toEnd.click();
    await expect.poll(() => row.scrollLeft).toBeLessThan(-100);

    const toStart = await screen.findByRole('button', { name: 'Scroll right' });
    expect(toStart.getBoundingClientRect().left).toBeGreaterThan(middle);

    // Back at the start, give or take the sub-pixel the browser rounds to.
    toStart.click();
    await expect.poll(() => Math.abs(row.scrollLeft)).toBeLessThanOrEqual(1);
  });
});
