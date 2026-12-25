import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { page } from 'vitest/browser';
import type { Book } from '@/types/book';
import type { LibraryCoverFitType, LibraryViewModeType } from '@/types/settings';

vi.mock('@tauri-apps/api/menu', () => ({ Menu: { new: vi.fn() }, MenuItem: { new: vi.fn() } }));
vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: vi.fn(), openUrl: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {}, appService: null }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
const settings = vi.hoisted(() => ({ globalViewSettings: { isEink: true } }));
vi.mock('@/store/settingsStore', () => ({ useSettingsStore: () => ({ settings }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/hooks/useMedianPageDurationSecs', () => ({
  useMedianPageDurationSecs: () => undefined,
}));
const openBook = vi.hoisted(() => vi.fn<(book: Book) => Promise<boolean>>());
vi.mock('@/app/library/hooks/useOpenBook', () => ({ useOpenBook: () => ({ openBook }) }));

const { default: BookshelfItem } = await import('@/app/library/components/BookshelfItem');
const { default: RecentShelf } = await import('@/app/library/components/RecentShelf');
await import('@/styles/globals.css');

const book: Book = {
  hash: 'moby',
  title: 'Moby Dick',
  author: 'Herman Melville',
  format: 'EPUB',
  createdAt: 1,
  updatedAt: 1,
  progress: [12, 300],
};

const renderItem = (
  mode: LibraryViewModeType,
  coverFit: LibraryCoverFitType = 'crop',
  item: Book = book,
) =>
  render(
    <div style={{ width: mode === 'grid' ? 160 : 600 }}>
      <BookshelfItem
        mode={mode}
        item={item}
        coverFit={coverFit}
        isSelectMode={false}
        itemSelected={false}
        transferProgress={null}
        setLoading={vi.fn()}
        toggleSelection={vi.fn()}
        handleGroupBooks={vi.fn()}
        handleBookUpload={vi.fn()}
        handleBookDownload={vi.fn()}
        handleBookDelete={vi.fn()}
        handleSetSelectMode={vi.fn()}
        handleShowDetailsBook={vi.fn()}
        handleLibraryNavigation={vi.fn()}
        handleUpdateReadingStatus={vi.fn()}
        showTimeRemaining={false}
      />
    </div>,
  );

const renderRecentShelf = () =>
  render(
    <RecentShelf
      books={[book]}
      coverFit='crop'
      autoColumns
      fixedColumns={6}
      handleBookUpload={vi.fn()}
      handleBookDownload={vi.fn()}
      showBookDetailsModal={vi.fn()}
      showTimeRemaining={false}
      isSelectMode={false}
      selectedBooks={new Set<string>()}
      toggleSelection={vi.fn()}
      handleSetSelectMode={vi.fn()}
      transferProgress={{}}
      onOpenBook={openBook}
    />,
  );

const tap = () => {
  const item = screen.getByRole('button', { name: 'Moby Dick' });
  const point = { pointerId: 1, clientX: 50, clientY: 50, pointerType: 'touch' };
  fireEvent.pointerDown(item, point);
  fireEvent.pointerUp(item, point);
};
const badge = () => screen.queryByText('Opening');
const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
const themeColor = (name: string) => {
  const probe = document.createElement('div');
  probe.style.color = `var(--color-${name})`;
  document.body.append(probe);
  const { color } = getComputedStyle(probe);
  probe.remove();
  return color;
};

const setEink = (on: boolean) => {
  settings.globalViewSettings.isEink = on;
  document.documentElement.dataset['eink'] = String(on);
};

beforeEach(async () => {
  await page.viewport(1024, 768);
  openBook.mockReset();
  // Leaving for the reader: the shelf stays up until the reader replaces it.
  openBook.mockResolvedValue(true);
  setEink(true);
});

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset['eink'];
  delete document.documentElement.dataset['theme'];
});

describe.each([
  { name: 'shelf', renderShelf: () => renderItem('grid') },
  { name: 'recently read strip', renderShelf: renderRecentShelf },
])('opening a book from the $name on e-ink', ({ renderShelf }) => {
  it('says so on the book before the reader starts to load, and until it shows', async () => {
    renderShelf();
    expect(badge()).toBeNull();
    // A timer set in a frame runs once that frame is painted. This frame is asked for before the
    // tap's, so its timer is first, unless the tap doesn't wait for the paint.
    let painted = false;
    requestAnimationFrame(() => setTimeout(() => (painted = badge() !== null)));
    let paintedFirst = false;
    openBook.mockImplementation(async () => {
      paintedFirst = painted;
      return true;
    });

    tap();

    await waitFor(() => expect(openBook).toHaveBeenCalledExactlyOnceWith(book));
    expect(paintedFirst, 'the badge was painted before the book opened').toBe(true);
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(badge()).not.toBeNull();
  });

  it('takes it away when the book does not open', async () => {
    openBook.mockResolvedValue(false);
    renderShelf();

    tap();

    expect(badge()).not.toBeNull();
    await waitFor(() => expect(openBook).toHaveBeenCalled());
    await waitFor(() => expect(badge()).toBeNull());
  });

  it('opens it once for repeated taps, and again after it did not open', async () => {
    let settle = (_leaving: boolean) => {};
    openBook.mockImplementation(() => new Promise((resolve) => (settle = resolve)));
    renderShelf();

    tap();
    await waitFor(() => expect(openBook).toHaveBeenCalledTimes(1));
    // The shelf takes no more than one tap in 100 ms.
    await new Promise((resolve) => setTimeout(resolve, 150));
    tap();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(openBook).toHaveBeenCalledTimes(1);
    expect(badge()).not.toBeNull();

    await act(async () => settle(false));
    expect(badge()).toBeNull();
    tap();
    await waitFor(() => expect(openBook).toHaveBeenCalledTimes(2));
  });

  it('opens at once with no badge outside e-ink mode', async () => {
    setEink(false);
    renderShelf();

    tap();

    expect(openBook).toHaveBeenCalledExactlyOnceWith(book);
    expect(badge()).toBeNull();
  });
});

describe('the Opening badge', () => {
  const openIn = async (mode: LibraryViewModeType, coverFit?: LibraryCoverFitType) => {
    renderItem(mode, coverFit);
    tap();
    await waitFor(() => expect(openBook).toHaveBeenCalled());
    return badge()!.getBoundingClientRect();
  };

  const shapes = { portrait: [400, 600], square: [400, 400], wide: [600, 400], narrow: [300, 600] };
  const covers = Object.entries(shapes).flatMap(([shape, [width, height]]) =>
    (['grid', 'list'] as const).flatMap((mode) =>
      (['crop', 'fit'] as const).map((coverFit) => ({
        shape,
        mode,
        coverFit,
        width: width!,
        height: height!,
      })),
    ),
  );

  it.each(covers)('spans the bottom of a $shape cover ($mode, $coverFit)', async (cover) => {
    const picture = document.createElement('canvas');
    picture.width = cover.width;
    picture.height = cover.height;
    renderItem(cover.mode, cover.coverFit, { ...book, coverImageUrl: picture.toDataURL() });
    // Grid (Fit) gives the cover its picture's shape; elsewhere all covers are alike.
    const ratio =
      cover.mode === 'grid' && cover.coverFit === 'fit' ? cover.width / cover.height : 28 / 41;
    // Close enough to tell a portrait picture from the shape a cover has before it loads.
    await waitFor(() => {
      const { width, height } = box('.bookitem-main');
      expect(width / height).toBeCloseTo(ratio, 2);
    });
    const before = box('.bookitem-main');

    tap();
    await waitFor(() => expect(badge()).not.toBeNull());

    const band = badge()!.getBoundingClientRect();
    // The cover has a 1px border in e-ink mode.
    expect(band.left).toBeCloseTo(before.left + 1, 0);
    expect(band.right).toBeCloseTo(before.right - 1, 0);
    expect(band.bottom).toBeCloseTo(before.bottom - 1, 0);
    expect(band.height).toBeLessThan(before.height / 4);
    expect(box('.bookitem-main').toJSON()).toEqual(before.toJSON());
  });

  // The button is taller than the band, so its top edge would show above it.
  it('takes the place of the cloud button on a phone cover', async () => {
    await page.viewport(390, 844);
    renderItem('grid', 'crop', { ...book, uploadedAt: 1 });
    const cloudButtons = () => document.querySelectorAll('.book-cloud-badge').length;
    expect(cloudButtons()).toBe(1);
    tap();
    await waitFor(() => expect(badge()).not.toBeNull());
    expect(cloudButtons()).toBe(0);
  });

  it.each(['default-light', 'default-dark'])('is ink with paper text (%s)', async (theme) => {
    document.documentElement.dataset['theme'] = theme;
    await openIn('grid');
    const style = getComputedStyle(badge()!);
    expect(style.backgroundColor).toBe(themeColor('base-content'));
    expect(style.color).toBe(themeColor('base-100'));
    expect(style.color).not.toBe(style.backgroundColor);
  });
});
