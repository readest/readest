// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import BookDetailPanel, { BookDetailHeader } from '@/components/metadata/BookDetailPanel';

/**
 * #7908: pinned, Book Details runs the window's full height beside the library
 * header, so its title bar moves the window as the header does.
 */

const startDragging = vi.fn().mockResolvedValue(undefined);

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { hasWindowBar: true } }),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));
vi.mock('@/hooks/useResponsiveSize', () => ({
  useResponsiveSize: (size: number) => size,
}));
vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => true,
  needsPointerWindowControls: () => false,
}));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    startDragging,
    toggleMaximize: vi.fn().mockResolvedValue(undefined),
  }),
}));

const press = async (el: Element) => {
  await act(async () => {
    fireEvent.mouseDown(el, { buttons: 1, detail: 1 });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

describe('Book Details title bar window drag (#7908)', () => {
  afterEach(() => {
    cleanup();
    startDragging.mockClear();
  });

  it('drags the window from the pinned title bar', async () => {
    render(
      <BookDetailPanel title='Book Details' onTogglePin={vi.fn()}>
        body
      </BookDetailPanel>,
    );

    await press(screen.getByText('Book Details'));

    expect(startDragging).toHaveBeenCalledTimes(1);
  });

  it('unpins from the pin without dragging the window', async () => {
    const onTogglePin = vi.fn();
    render(
      <BookDetailPanel title='Book Details' onTogglePin={onTogglePin}>
        body
      </BookDetailPanel>,
    );
    const pin = screen.getByRole('button', { name: 'Unpin Book Details' });

    await press(pin);
    fireEvent.click(pin);

    expect(startDragging).not.toHaveBeenCalled();
    expect(onTogglePin).toHaveBeenCalledTimes(1);
  });

  it('leaves the window alone from the dialog title bar', async () => {
    render(
      <BookDetailHeader
        title='Book Details'
        isPinned={false}
        onTogglePin={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    await press(screen.getByText('Book Details'));

    expect(startDragging).not.toHaveBeenCalled();
  });
});
