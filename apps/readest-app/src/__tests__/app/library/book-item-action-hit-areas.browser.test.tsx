import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { Book } from '@/types/book';
import BookItem from '@/app/library/components/BookItem';
import { useSettingsStore } from '@/store/settingsStore';
import type { SystemSettings } from '@/types/settings';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/hooks/useMedianPageDurationSecs', () => ({
  useMedianPageDurationSecs: () => undefined,
}));
vi.mock('@/components/BookCover', () => ({ default: () => null }));
await import('@/styles/globals.css');

afterEach(() => {
  cleanup();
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
  const cx = box.left + box.width / 2;
  const w = Math.max(box.width, width);
  const h = Math.max(box.height, height);
  return { left: cx - w / 2, right: cx + w / 2, width: w, height: h };
};

const renderBook = () =>
  render(
    <div style={{ width: 160 }}>
      <BookItem
        book={book}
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

describe("the actions under a book's title", () => {
  it('drops the iconless upload button when Readest Cloud is off', () => {
    useSettingsStore.setState({
      settings: { readestCloud: { enabled: false } } as SystemSettings,
    });
    renderBook();
    expect(screen.queryByRole('button', { name: 'Upload Book' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Show Book Details' })).toBeTruthy();
  });

  it('give each action a 44px hit area that does not reach into the next one', () => {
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
});
