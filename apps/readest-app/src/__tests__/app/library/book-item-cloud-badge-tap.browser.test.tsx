import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { page, userEvent } from 'vitest/browser';
import type { Book } from '@/types/book';
import type { LibraryViewModeType } from '@/types/settings';

const openBook = vi.hoisted(() => vi.fn());

vi.mock('@tauri-apps/api/menu', () => ({ Menu: { new: vi.fn() }, MenuItem: { new: vi.fn() } }));
vi.mock('@tauri-apps/plugin-opener', () => ({ revealItemInDir: vi.fn(), openUrl: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {}, appService: null }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'reader' } }) }));
vi.mock('@/store/settingsStore', () => ({ useSettingsStore: () => ({ settings: {} }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/hooks/useMedianPageDurationSecs', () => ({
  useMedianPageDurationSecs: () => undefined,
}));
vi.mock('@/app/library/hooks/useOpenBook', () => ({ useOpenBook: () => ({ openBook }) }));
vi.mock('@/components/BookCover', () => ({ default: () => null }));

const { default: BookshelfItem } = await import('@/app/library/components/BookshelfItem');
const { default: RecentShelf } = await import('@/app/library/components/RecentShelf');
await import('@/styles/globals.css');

const upload = vi.fn();
const download = vi.fn();
const showDetails = vi.fn();

const localBook: Book = {
  hash: 'local-only',
  title: 'Emma',
  author: 'Jane Austen',
  format: 'EPUB',
  createdAt: 1,
  updatedAt: 1,
};
const cloudBook: Book = { ...localBook, hash: 'cloud-only', uploadedAt: 1 };

const renderCard = (book: Book, mode: LibraryViewModeType = 'grid', width = 110) =>
  render(
    <div style={{ width }}>
      <BookshelfItem
        mode={mode}
        item={book}
        coverFit='crop'
        isSelectMode={false}
        itemSelected={false}
        transferProgress={null}
        setLoading={vi.fn()}
        toggleSelection={vi.fn()}
        handleGroupBooks={vi.fn()}
        handleBookUpload={upload}
        handleBookDownload={download}
        handleBookDelete={vi.fn()}
        handleSetSelectMode={vi.fn()}
        handleShowDetailsBook={showDetails}
        handleLibraryNavigation={vi.fn()}
        handleUpdateReadingStatus={vi.fn()}
        showTimeRemaining={false}
      />
    </div>,
  );

const renderRecent = (book: Book) =>
  render(
    <RecentShelf
      books={[book]}
      coverFit='crop'
      autoColumns
      fixedColumns={3}
      isSelectMode={false}
      selectedBooks={new Set()}
      onOpenBook={openBook}
      toggleSelection={vi.fn()}
      handleSetSelectMode={vi.fn()}
      handleBookUpload={upload}
      handleBookDownload={download}
      showBookDetailsModal={vi.fn()}
      showTimeRemaining={false}
      transferProgress={{}}
    />,
  );

const cover = () => document.querySelector<HTMLElement>('.bookitem-main')!;
// A real click, `x` and `y` px in from the cover's bottom right corner.
const tapCover = (x: number, y: number) => {
  const { width, height } = cover().getBoundingClientRect();
  return userEvent.click(cover(), { position: { x: width - x, y: height - y } });
};
// The card opens a book through a 100ms throttle, so an open can trail the tap.
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

beforeEach(async () => {
  await page.viewport(390, 844);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

// The badge that replaced the cloud button on phone cards (#8867) was only a
// picture: a tap on it reached the card, which opened the book.
describe('the cloud badge on a phone grid card', () => {
  it.each([
    ['on the badge', 14, 14],
    ['at the far corner of its 44px target', 42, 42],
    ['at the very corner of the cover', 3, 3],
  ])('uploads and does not open the book when tapped %s', async (_label, x, y) => {
    renderCard(localBook);
    await tapCover(x, y);
    await settle();

    expect(openBook, 'book opened').not.toHaveBeenCalled();
    expect(upload).toHaveBeenCalledExactlyOnceWith(localBook);
    expect(download).not.toHaveBeenCalled();
  });

  it('downloads a book that is only in the cloud and does not open it', async () => {
    renderCard(cloudBook);
    await tapCover(14, 14);
    await settle();

    expect(openBook, 'book opened').not.toHaveBeenCalled();
    expect(download).toHaveBeenCalledExactlyOnceWith(cloudBook, { queued: true });
    expect(upload).not.toHaveBeenCalled();
  });

  it('leaves the rest of the cover opening the book', async () => {
    renderCard(localBook);
    await tapCover(60, 60);
    await settle();

    expect(openBook).toHaveBeenCalledExactlyOnceWith(localBook);
    expect(upload).not.toHaveBeenCalled();
  });

  // Six columns on a phone: a full 44px target would take the whole cover width.
  it('leaves half of a narrow cover opening the book', async () => {
    renderCard(localBook, 'grid', 48);
    await tapCover(40, 14);
    await settle();
    expect(openBook).toHaveBeenCalledExactlyOnceWith(localBook);

    await tapCover(14, 14);
    await settle();
    expect(upload).toHaveBeenCalledOnce();
    expect(openBook).toHaveBeenCalledOnce();
  });
});

describe('the cloud button in a phone list row', () => {
  it('uploads and does not open the book', async () => {
    renderCard(localBook, 'list', 390);
    await userEvent.click(screen.getByRole('button', { name: 'Upload Book' }));
    await settle();

    expect(openBook, 'book opened').not.toHaveBeenCalled();
    expect(upload).toHaveBeenCalledExactlyOnceWith(localBook);
  });
});

// The card opens its book on Enter and Space, and used to take those keys from
// the buttons inside it too.
describe.each([
  ['a phone grid card', () => renderCard(localBook)],
  ['a phone list row', () => renderCard(localBook, 'list', 390)],
  ['a recently read card', () => renderRecent(localBook)],
])('the keyboard on %s', (_label, renderIt) => {
  it.each(['{Enter}', ' '])('presses the focused cloud button with "%s"', async (key) => {
    renderIt();
    screen.getByRole('button', { name: 'Upload Book' }).focus();
    await userEvent.keyboard(key);
    await settle();

    expect(openBook, 'book opened').not.toHaveBeenCalled();
    expect(upload).toHaveBeenCalledExactlyOnceWith(localBook);
  });

  it.each(['{Enter}', ' '])('opens the book with "%s" on the card itself', async (key) => {
    renderIt();
    screen.getByRole('button', { name: 'Emma' }).focus();
    await userEvent.keyboard(key);
    await settle();

    expect(openBook).toHaveBeenCalledExactlyOnceWith(localBook);
    expect(upload).not.toHaveBeenCalled();
  });
});

it.each(['{Enter}', ' '])('presses Show Book Details in a list row with "%s"', async (key) => {
  renderCard(localBook, 'list', 390);
  screen.getByRole('button', { name: 'Show Book Details' }).focus();
  await userEvent.keyboard(key);
  await settle();

  expect(openBook, 'book opened').not.toHaveBeenCalled();
  expect(showDetails).toHaveBeenCalledExactlyOnceWith(localBook);
});
