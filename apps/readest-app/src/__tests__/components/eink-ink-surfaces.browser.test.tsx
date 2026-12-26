/**
 * More e-ink surfaces drawn in ink (#8115).
 *
 * The delete confirmation (and every Alert) kept a grey box, a blue icon, a
 * grey Cancel and a yellow or red confirm button, all grey on a mono panel.
 * The footer's page field, the Paragraph Mode "Following audio" pill and the
 * BookDrop badges carry `eink-bordered` beside a `bg-base-content/N` fill, and
 * e-ink paints any unprefixed `bg-base-content*` fill solid, so they turned
 * into black boxes with their text or icon lost in them.
 *
 * Assert resolved colors in Chromium with the real stylesheet, on e-ink and
 * off it, where nothing changes.
 */

import { bookDataStoreHooks } from '@/__tests__/helpers/book-data-store-mock';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';

// Stable across renders, as the real stores are.
const h = vi.hoisted(() => ({
  progress: {
    pageinfo: { current: 146, next: 147, total: 210 },
    section: { current: 4, total: 30 },
  },
  view: { goTo: () => {}, goToFraction: () => {} },
  viewSettings: { progressStyle: 'fraction' },
  bookData: { isFixedLayout: false, bookDoc: {} },
  insets: { top: 0, right: 0, bottom: 0, left: 0 },
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: null }),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));
vi.mock('@/store/readerProgressStore', () => ({
  useBookProgress: () => h.progress,
}));
// The reader reads the store through selectors.
vi.mock('@/store/readerStore', () => {
  const state = {
    viewStates: {},
    hoveredBookKey: 'book-1',
    getView: () => h.view,
    getViewSettings: () => h.viewSettings,
  };
  return {
    useReaderStore: (select?: (s: typeof state) => unknown) => (select ? select(state) : state),
  };
});
vi.mock('@/store/bookDataStore', () => ({
  ...bookDataStoreHooks(() => ({
    getBookData: () => h.bookData,
  })),
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ safeAreaInsets: h.insets }),
}));
vi.mock('@/services/localsend/service', () => ({
  announceLocalSend: vi.fn(),
  cancelLocalSendSend: vi.fn(),
  listLocalSendDevices: vi.fn(async () => []),
  sendLocalSendFiles: vi.fn(),
}));

const { default: DeleteConfirmAlert } = await import('@/components/DeleteConfirmAlert');
const { default: PageJumpInput } = await import('@/app/reader/components/footerbar/PageJumpInput');
const { default: TTSFollowIndicator } = await import(
  '@/app/reader/components/tts/TTSFollowIndicator'
);
const { default: DevicePickerDialog } = await import('@/components/localsend/DevicePickerDialog');
await import('@/styles/globals.css');

beforeAll(async () => {
  await page.viewport(1024, 768);
  // daisyUI eases a button's fill, so read colors without waiting on it.
  const noTransitions = document.createElement('style');
  noTransitions.textContent = '* { transition: none !important; }';
  document.head.appendChild(noTransitions);
});
afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-eink');
  document.documentElement.removeAttribute('data-theme');
});

const TRANSPARENT = 'rgba(0, 0, 0, 0)';

const setMode = (eink: boolean) => {
  document.documentElement.setAttribute('data-theme', 'default-light');
  if (eink) document.documentElement.setAttribute('data-eink', 'true');
};

// Colors resolved the same way as the elements under test.
const resolve = (classes: string[]) => {
  const { container, unmount } = render(
    <>
      {classes.map((c) => (
        <div key={c} className={c} />
      ))}
    </>,
  );
  const colors = Object.fromEntries(
    classes.map((c, i) => [c, getComputedStyle(container.children[i]!).backgroundColor]),
  );
  unmount();
  return colors;
};

const style = (el: Element) => getComputedStyle(el);
const button = (name: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === name)!;

const renderDeleteAlert = () =>
  render(
    <DeleteConfirmAlert
      title='Confirm Deletion'
      message='Are you sure to delete the selected book?'
      showPurgeToggle
      onCancel={() => {}}
      onConfirm={() => {}}
    />,
  );

const turnOnPurge = () => {
  act(() => {
    fireEvent.click(document.querySelector('input[aria-label="Purge all reading data"]')!);
  });
};

const editPageJump = () => {
  render(<PageJumpInput bookKey='book-1' />);
  const input = document.querySelector('input[aria-label="Go to Page"]') as HTMLInputElement;
  act(() => {
    input.focus();
  });
  return input.parentElement!;
};

describe('e-ink ink surfaces (#8115)', () => {
  it('draws the delete confirmation on paper with a ghost Cancel and an ink confirm', () => {
    setMode(true);
    const { 'bg-base-100': paper, 'bg-base-content': ink } = resolve([
      'bg-base-100',
      'bg-base-content',
    ]);
    renderDeleteAlert();
    const surface = document.querySelector('[role="alert"]')!;

    expect(style(surface).backgroundColor).toBe(paper);
    expect(style(surface).borderTopWidth).toBe('1px');
    expect(style(surface).borderTopColor).toBe(ink);
    expect(style(surface.querySelector('.labels svg')!).stroke).toBe(ink);

    expect(style(button('Cancel')).backgroundColor).toBe(TRANSPARENT);
    expect(style(button('Cancel')).color).toBe(ink);
    expect(style(button('Delete')).backgroundColor).toBe(ink);
    expect(style(button('Delete')).color).toBe(paper);

    turnOnPurge();
    expect(style(button('Purge & Delete')).backgroundColor).toBe(ink);
    expect(style(button('Purge & Delete')).color).toBe(paper);
  });

  it('drops the ink fill on e-ink while the confirm button is working', () => {
    // Off e-ink `btn-disabled` greys the button out while onConfirm runs;
    // `eink-contrast` must not paint over that state.
    setMode(true);
    const { 'bg-base-content': ink } = resolve(['bg-base-content']);
    renderDeleteAlert();
    act(() => {
      fireEvent.click(button('Delete'));
    });

    expect(style(button('Delete')).backgroundColor).not.toBe(ink);
    expect(style(button('Delete')).color).toBe(ink);
  });

  it('keeps the delete confirmation colors off e-ink', () => {
    setMode(false);
    const colors = resolve(['bg-base-300', 'bg-neutral', 'bg-warning', 'bg-error']);
    renderDeleteAlert();

    expect(style(document.querySelector('[role="alert"]')!).backgroundColor).toBe(
      colors['bg-base-300'],
    );
    expect(style(button('Cancel')).backgroundColor).toBe(colors['bg-neutral']);
    expect(style(button('Delete')).backgroundColor).toBe(colors['bg-warning']);
    turnOnPurge();
    expect(style(button('Purge & Delete')).backgroundColor).toBe(colors['bg-error']);
  });

  it('draws the page field on paper with an ink border while editing', () => {
    setMode(true);
    const { 'bg-base-100': paper, 'bg-base-content': ink } = resolve([
      'bg-base-100',
      'bg-base-content',
    ]);
    const field = editPageJump();

    expect(style(field).backgroundColor).toBe(paper);
    expect(style(field).borderTopWidth).toBe('1px');
    expect(style(field).borderTopColor).toBe(ink);
  });

  it('keeps the page field tint off e-ink', () => {
    setMode(false);
    const { 'bg-base-content/10': tint } = resolve(['bg-base-content/10']);

    expect(style(editPageJump()).backgroundColor).toBe(tint);
  });

  it('draws the Following audio pill on paper', () => {
    setMode(true);
    const { 'bg-base-100': paper, 'bg-base-content': ink } = resolve([
      'bg-base-100',
      'bg-base-content',
    ]);
    render(<TTSFollowIndicator status='following' />);
    const pill = document.querySelector('[role="status"]')!;

    expect(style(pill).backgroundColor).toBe(paper);
    expect(style(pill).borderTopColor).toBe(ink);
    expect(style(pill).color).toBe(ink);
  });

  it('keeps the Following audio pill tint off e-ink', () => {
    setMode(false);
    const { 'bg-base-content/10': tint } = resolve(['bg-base-content/10']);
    render(<TTSFollowIndicator status='following' />);

    expect(style(document.querySelector('[role="status"]')!).backgroundColor).toBe(tint);
  });

  it('draws every bordered BookDrop badge on paper', () => {
    setMode(true);
    const { 'bg-base-100': paper } = resolve(['bg-base-100']);
    render(
      <DevicePickerDialog
        files={[{ path: '/books/a.epub', fileName: 'a.epub', mimeType: 'application/epub+zip' }]}
        onClose={() => {}}
      />,
    );
    const bordered = [...document.querySelectorAll('.localsend-device-picker .eink-bordered')];

    // The sheet, this device's badge and the book badge.
    expect(bordered.length).toBe(3);
    expect(bordered.map((el) => style(el).backgroundColor)).toEqual(bordered.map(() => paper));
  });

  it('keeps the BookDrop badge tint off e-ink', () => {
    setMode(false);
    const { 'bg-base-content/10': tint } = resolve(['bg-base-content/10']);
    render(
      <DevicePickerDialog
        files={[{ path: '/books/a.epub', fileName: 'a.epub', mimeType: 'application/epub+zip' }]}
        onClose={() => {}}
      />,
    );
    const badges = [...document.querySelectorAll('.localsend-device-picker span.eink-bordered')];

    expect(badges.length).toBe(2);
    expect(badges.map((el) => style(el).backgroundColor)).toEqual([tint, tint]);
  });
});
