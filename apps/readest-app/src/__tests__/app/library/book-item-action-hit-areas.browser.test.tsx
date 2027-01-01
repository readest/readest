import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { cdp, page } from 'vitest/browser';
import type { Book } from '@/types/book';
import BookItem from '@/app/library/components/BookItem';
import { useSettingsStore } from '@/store/settingsStore';
import type { SystemSettings } from '@/types/settings';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
let isMobile = false;
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: { isMobile } }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/hooks/useMedianPageDurationSecs', () => ({
  useMedianPageDurationSecs: () => undefined,
}));
vi.mock('@/components/BookCover', () => ({ default: () => null }));
await import('@/styles/globals.css');

// The tests run with a mouse; this makes touch the main input.
const setTouch = (enabled: boolean) =>
  cdp().send('Emulation.setTouchEmulationEnabled', { enabled });

afterEach(async () => {
  cleanup();
  isMobile = false;
  await setTouch(false);
  document.documentElement.style.fontSize = '';
  useSettingsStore.setState({ settings: {} as SystemSettings });
});

const book: Book = {
  hash: 'local-only',
  title: 'Moby Dick',
  author: 'Herman Melville',
  format: 'EPUB',
  createdAt: 1,
  updatedAt: 1,
};

// The box a tap lands on: the button, grown by its ::before when it has one.
const hitArea = (button: HTMLElement) => {
  const box = button.getBoundingClientRect();
  const before = getComputedStyle(button, '::before');
  const width = before.content === 'none' ? 0 : Number.parseFloat(before.width) || 0;
  const height = before.content === 'none' ? 0 : Number.parseFloat(before.height) || 0;
  const cx = box.left + box.width / 2 + (Number.parseFloat(before.translate) || 0);
  const w = Math.max(box.width, width);
  const h = Math.max(box.height, height);
  return { left: cx - w / 2, right: cx + w / 2, width: w, height: h };
};

const renderBook = (mode: 'grid' | 'list' = 'grid') =>
  render(
    <div style={{ width: mode === 'grid' ? 160 : 358 }}>
      <BookItem
        book={book}
        mode={mode}
        coverFit='crop'
        isSelectMode={false}
        bookSelected={false}
        transferProgress={null}
        handleBookUpload={vi.fn()}
        handleBookDownload={vi.fn()}
        showBookDetailsModal={vi.fn()}
        showTimeRemaining={false}
      />
    </div>,
  );

describe("the actions under a book's title", () => {
  // A phone grid has no buttons under the title (#8822), so these run wider.
  it('drops the iconless upload button when Readest Cloud is off', async () => {
    await page.viewport(1024, 768);
    useSettingsStore.setState({
      settings: { readestCloud: { enabled: false } } as SystemSettings,
    });
    renderBook();
    expect(screen.queryByRole('button', { name: 'Upload Book' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Show Book Details' })).toBeTruthy();
  });

  it('give each action a 44px hit area that does not reach into the next one on a touch screen', async () => {
    await setTouch(true);
    await page.viewport(1024, 768);
    renderBook();
    const details = hitArea(screen.getByRole('button', { name: 'Show Book Details' }));
    const upload = hitArea(screen.getByRole('button', { name: 'Upload Book' }));

    expect(details.width).toBeGreaterThanOrEqual(44);
    expect(details.height).toBeGreaterThanOrEqual(44);
    expect(upload.width).toBeGreaterThanOrEqual(44);
    expect(upload.height).toBeGreaterThanOrEqual(44);
    expect(details.right, 'details hit area ends before upload starts').toBeLessThanOrEqual(
      upload.left + 0.5,
    );
  });

  // The icons are larger in a window up to 1024px wide.
  it.each([
    ['grid', 1024],
    ['grid', 1536],
    ['list', 1024],
    ['list', 1536],
  ] as const)('sit 8px apart for a mouse, with hit areas that meet (%s, %ipx)', async (mode, width) => {
    await page.viewport(width, 768);
    renderBook(mode);
    const buttons = ['Show Book Details', 'Upload Book'].map((name) =>
      screen.getByRole('button', { name }),
    );
    const [details, upload] = buttons.map((button) => button.getBoundingClientRect());
    const [detailsArea, uploadArea] = buttons.map(hitArea);

    expect(upload!.left - details!.right).toBeCloseTo(8, 1);
    expect(detailsArea!.right, 'the areas meet').toBeCloseTo(uploadArea!.left, 1);
    expect(detailsArea!.right, 'halfway').toBeCloseTo((details!.right + upload!.left) / 2, 1);
    expect(Math.min(detailsArea!.width, uploadArea!.width)).toBeGreaterThanOrEqual(32);
  });

  // Twelve automatic columns in a 1536px window leave a card 94px.
  const renderNarrow = async (props: Partial<Book>) => {
    await page.viewport(1536, 864);
    render(
      <div style={{ width: 94 }}>
        <BookItem
          book={{ ...book, ...props }}
          mode='grid'
          coverFit='crop'
          isSelectMode={false}
          bookSelected={false}
          transferProgress={null}
          handleBookUpload={vi.fn()}
          handleBookDownload={vi.fn()}
          showBookDetailsModal={vi.fn()}
          showTimeRemaining={false}
        />
      </div>,
    );
    return (name: string) =>
      hitArea(document.querySelector<HTMLElement>(`button[aria-label="${name}"].touch-target`)!);
  };

  it('keeps the status of a finished book clear of both actions on a narrow card', async () => {
    const target = await renderNarrow({ readingStatus: 'finished' });
    const details = target('Show Book Details');
    const upload = target('Upload Book');
    const icon = screen.getByRole('button', { name: 'Show Book Details' }).getBoundingClientRect();

    expect(screen.getByRole('status').getBoundingClientRect().right).toBeLessThanOrEqual(icon.left);
    expect(details.right, 'details hit area ends before upload starts').toBeLessThanOrEqual(
      upload.left + 0.5,
    );
    expect(details.right, 'details hit area covers its icon').toBeGreaterThanOrEqual(icon.right);
    expect(Math.min(details.width, upload.width)).toBeGreaterThanOrEqual(32);
  });

  it('keeps both actions apart on a narrow card when the browser font is larger', async () => {
    document.documentElement.style.fontSize = '20px';
    const target = await renderNarrow({ readingStatus: 'finished' });

    expect(target('Show Book Details').right).toBeLessThanOrEqual(target('Upload Book').left + 0.5);
  });

  it('keeps the 44px target of a finished book with one action on a narrow card', async () => {
    let target = await renderNarrow({
      readingStatus: 'finished',
      uploadedAt: 1,
      downloadedAt: 1,
    });
    expect(target('Show Book Details').width).toBeGreaterThanOrEqual(44);

    // The mobile apps have no Show Book Details here.
    cleanup();
    isMobile = true;
    target = await renderNarrow({ readingStatus: 'finished' });
    expect(target('Upload Book').width).toBeGreaterThanOrEqual(44);
  });

  it('keeps On hold on one line and drops a percent that does not fit beside it', async () => {
    await renderNarrow({ readingStatus: 'abandoned', progress: [45, 100] });
    const percent = screen.getByText('45%');
    const line = percent.parentElement!.getBoundingClientRect();
    const icon = screen.getByRole('button', { name: 'Show Book Details' }).getBoundingClientRect();

    expect(screen.getByText('On hold').getBoundingClientRect().height, 'one line').toBeLessThan(10);
    expect(line.right, 'ends before the icon').toBeLessThanOrEqual(icon.left);
    expect(percent.getBoundingClientRect().top, 'out of sight').toBeGreaterThanOrEqual(line.bottom);
  });

  it('keeps the whole 44px targets inside a list row on a phone', async () => {
    await setTouch(true);
    renderBook('list');
    for (const name of ['Show Book Details', 'Upload Book']) {
      const button = screen.getByRole('button', { name });
      const area = hitArea(button);
      const box = button.getBoundingClientRect();
      const top = box.top + box.height / 2 - area.height / 2;
      for (let ancestor = button.parentElement; ancestor; ancestor = ancestor.parentElement) {
        const style = getComputedStyle(ancestor);
        const edge = ancestor.getBoundingClientRect();
        if (style.overflowX !== 'visible') {
          expect(area.right, `${name} end`).toBeLessThanOrEqual(edge.right + 0.5);
        }
        if (style.overflowY !== 'visible') {
          expect(top + area.height, `${name} bottom`).toBeLessThanOrEqual(edge.bottom + 0.5);
        }
      }
    }
  });

  it.each([
    [390, 358],
    [1024, 900],
  ])('keeps a long unbroken title and many tags inside a list row at %ipx', async (viewport, width) => {
    await page.viewport(viewport, 800);
    const long = {
      ...book,
      title: 'M'.repeat(200),
      tags: Array.from({ length: 20 }, (_, i) => `tag${i}`),
    };
    const { container } = render(
      <div style={{ width }}>
        <BookItem
          book={long}
          mode='list'
          coverFit='crop'
          isSelectMode={false}
          bookSelected={false}
          transferProgress={null}
          handleBookUpload={vi.fn()}
          handleBookDownload={vi.fn()}
          showBookDetailsModal={vi.fn()}
          showTimeRemaining={false}
        />
      </div>,
    );
    const edge = container.firstElementChild!.getBoundingClientRect().right + 0.5;
    const title = screen.getByRole('heading', { name: long.title });
    const upload = screen.getByRole('button', { name: 'Upload Book' });
    expect(
      container.querySelector('.book-item')!.getBoundingClientRect().right,
    ).toBeLessThanOrEqual(edge);
    expect(title.getBoundingClientRect().right).toBeLessThanOrEqual(edge);
    expect(upload.getBoundingClientRect().right).toBeLessThanOrEqual(edge);
  });

  // The row no longer clips, so its status line has to fit: an On hold book
  // with a page count at an iPad Slide Over width pushed the icons past the
  // row and scrolled the shelf sideways.
  it("keeps an On hold book's status, page count and icons inside a list row at 320px", async () => {
    await page.viewport(320, 800);
    const { container } = render(
      <div style={{ width: 288 }}>
        <BookItem
          book={{ ...book, readingStatus: 'abandoned', progress: [45, 1234] }}
          mode='list'
          coverFit='crop'
          isSelectMode={false}
          bookSelected={false}
          transferProgress={null}
          handleBookUpload={vi.fn()}
          handleBookDownload={vi.fn()}
          showBookDetailsModal={vi.fn()}
          showTimeRemaining={false}
          pageCount={1234}
        />
      </div>,
    );
    const edge = container.firstElementChild!.getBoundingClientRect().right + 0.5;
    const upload = screen.getByRole('button', { name: 'Upload Book' });
    expect(upload.getBoundingClientRect().right, 'Upload Book end').toBeLessThanOrEqual(edge);
    expect(hitArea(upload).right, 'Upload Book target end').toBeLessThanOrEqual(edge + 16);
  });
});
