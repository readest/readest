// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import WindowButtons from '@/components/WindowButtons';

const startDragging = vi.fn().mockResolvedValue(undefined);
const startPointerWindowMove = vi.fn().mockResolvedValue(undefined);
let hasWindowBar = false;
let isSingleWindow = false;
let pointerWindowControls = false;
let windowState = { maximized: false, fullscreen: false };
let onWindowResized: (() => void) | undefined;

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { hasWindowBar, hasWindow: hasWindowBar && !isSingleWindow } }),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => true,
  needsPointerWindowControls: () => pointerWindowControls,
}));

vi.mock('@/utils/windowPointerDrag', () => ({
  startPointerWindowMove: (e: MouseEvent) => startPointerWindowMove(e),
}));

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    startDragging,
    toggleMaximize: vi.fn().mockResolvedValue(undefined),
    isMaximized: async () => windowState.maximized,
    isFullscreen: async () => windowState.fullscreen,
    onResized: async (handler: () => void) => {
      onWindowResized = handler;
      return () => {
        onWindowResized = undefined;
      };
    },
  }),
}));

const WindowButtonsHarness = () => {
  const headerRef = useRef<HTMLDivElement>(null);
  return (
    <>
      <div ref={headerRef} data-testid='header' />
      <WindowButtons headerRef={headerRef} />
    </>
  );
};

const SearchFieldHarness = () => {
  const headerRef = useRef<HTMLDivElement>(null);
  return (
    <>
      <div ref={headerRef} data-testid='header'>
        <div className='exclude-title-bar-mousedown'>
          <input type='text' aria-label='Search' className='window-drag-input' />
        </div>
      </div>
      <WindowButtons headerRef={headerRef} />
    </>
  );
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('WindowButtons', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    hasWindowBar = false;
    isSingleWindow = false;
    pointerWindowControls = false;
    windowState = { maximized: false, fullscreen: false };
  });

  it('does not register desktop title-bar gestures when the platform has no window bar', async () => {
    render(<WindowButtonsHarness />);

    await act(async () => {
      fireEvent.mouseDown(screen.getByTestId('header'), { buttons: 1, detail: 1 });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(startDragging).not.toHaveBeenCalled();
  });

  it('keeps a caller-provided close action available when the platform has no window bar', () => {
    const onClose = vi.fn();
    render(<WindowButtons onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(onClose).toHaveBeenCalledOnce();
  });

  it('offers only to close the one window of Readest Lite, which fills a Kindle', async () => {
    const labels = () => screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'));
    hasWindowBar = true;
    const { unmount } = render(<WindowButtons />);
    await act(flush);
    expect(labels()).toEqual(['Minimize', 'Maximize or Restore', 'Close']);
    unmount();

    isSingleWindow = true;
    render(<WindowButtons />);
    expect(labels()).toEqual(['Close']);
  });

  it('keeps title-bar dragging enabled on desktop platforms', async () => {
    hasWindowBar = true;
    render(<WindowButtonsHarness />);

    await act(async () => {
      fireEvent.mouseDown(screen.getByTestId('header'), { buttons: 1, detail: 1 });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(startDragging).toHaveBeenCalledOnce();
  });

  it('drives the drag from pointer events where the runtime cannot (Linux CEF)', async () => {
    hasWindowBar = true;
    pointerWindowControls = true;
    startDragging.mockClear();
    render(<WindowButtonsHarness />);

    await act(async () => {
      fireEvent.mouseDown(screen.getByTestId('header'), { buttons: 1, detail: 1 });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(startPointerWindowMove).toHaveBeenCalledOnce();
    expect(startDragging).not.toHaveBeenCalled();
  });

  it('shows on the maximize button whether it will maximize or restore (#8637)', async () => {
    hasWindowBar = true;
    render(<WindowButtonsHarness />);
    const icon = () => screen.getByRole('button', { name: 'Maximize or Restore' }).innerHTML;
    const setWindowState = async (state: typeof windowState) => {
      windowState = state;
      await act(async () => {
        onWindowResized?.();
        await flush();
      });
    };
    await act(flush);
    const maximizeIcon = icon();

    await setWindowState({ maximized: true, fullscreen: false });
    const restoreIcon = icon();
    expect(restoreIcon).not.toBe(maximizeIcon);

    // The button also leaves fullscreen, so it restores there too.
    await setWindowState({ maximized: false, fullscreen: true });
    expect(icon()).toBe(restoreIcon);

    await setWindowState({ maximized: false, fullscreen: false });
    expect(icon()).toBe(maximizeIcon);
  });

  describe('search field in the title bar', () => {
    it('marks the header as draggable only while its drag listener is installed', () => {
      render(<SearchFieldHarness />);
      expect(screen.getByTestId('header').hasAttribute('data-window-drag')).toBe(false);
      cleanup();

      hasWindowBar = true;
      const Toggle = ({ mounted }: { mounted: boolean }) => {
        const headerRef = useRef<HTMLDivElement>(null);
        return (
          <>
            <div ref={headerRef} data-testid='header' />
            {mounted && <WindowButtons headerRef={headerRef} />}
          </>
        );
      };
      const { rerender } = render(<Toggle mounted />);
      expect(screen.getByTestId('header').hasAttribute('data-window-drag')).toBe(true);

      // Library select mode unmounts WindowButtons while the search field stays.
      rerender(<Toggle mounted={false} />);
      expect(screen.getByTestId('header').hasAttribute('data-window-drag')).toBe(false);
    });

    it('drops a press on the search field whose release was missed', async () => {
      hasWindowBar = true;
      render(<SearchFieldHarness />);
      const input = screen.getByRole('textbox', { name: 'Search' });

      await act(async () => {
        fireEvent.mouseDown(input, { buttons: 1, detail: 1, screenX: 100, screenY: 10 });
        // The mouseup happened outside the window; the next move has no button down.
        fireEvent.mouseMove(window, { buttons: 0, screenX: 140, screenY: 10 });
        fireEvent.mouseMove(window, { buttons: 1, screenX: 180, screenY: 10 });
        await flush();
      });

      expect(startDragging).not.toHaveBeenCalled();
    });

    it('does not drag the window from the search field while the window is unfocused', async () => {
      hasWindowBar = true;
      render(<SearchFieldHarness />);
      const input = screen.getByRole('textbox', { name: 'Search' });

      await act(async () => {
        fireEvent.mouseDown(input, { buttons: 1, detail: 1, screenX: 100, screenY: 10 });
        // e.g. Alt+Tab mid-press; a later press elsewhere comes back with the button down.
        fireEvent.blur(window);
        fireEvent.mouseMove(window, { buttons: 1, screenX: 180, screenY: 10 });
        await flush();
      });

      expect(startDragging).not.toHaveBeenCalled();
    });

    // Some Linux window managers blur and refocus the window on every press (#8479).
    it('focuses the search field when the window blurs and refocuses during the click', async () => {
      hasWindowBar = true;
      render(<SearchFieldHarness />);
      const input = screen.getByRole('textbox', { name: 'Search' });

      await act(async () => {
        fireEvent.mouseDown(input, { buttons: 1, detail: 1, screenX: 100, screenY: 10 });
        fireEvent.blur(window);
        fireEvent.focus(window);
        fireEvent.mouseUp(window, { screenX: 100, screenY: 10 });
        await flush();
      });

      expect(document.activeElement).toBe(input);
    });

    it('drags the window when the window blurs and refocuses during the press', async () => {
      hasWindowBar = true;
      render(<SearchFieldHarness />);
      const input = screen.getByRole('textbox', { name: 'Search' });

      await act(async () => {
        fireEvent.mouseDown(input, { buttons: 1, detail: 1, screenX: 100, screenY: 10 });
        fireEvent.blur(window);
        fireEvent.focus(window);
        fireEvent.mouseMove(window, { buttons: 1, screenX: 112, screenY: 10 });
        await flush();
      });

      expect(startDragging).toHaveBeenCalledOnce();
    });

    it('drops a pending search-field press when a new press starts', async () => {
      hasWindowBar = true;
      render(<SearchFieldHarness />);
      const input = screen.getByRole('textbox', { name: 'Search' });

      await act(async () => {
        fireEvent.mouseDown(input, { buttons: 1, detail: 1, screenX: 100, screenY: 10 });
        // Alt+Tab away mid-press, then a click back into the window.
        fireEvent.blur(window);
        fireEvent.focus(window);
        fireEvent.mouseDown(document.body, { buttons: 1, detail: 1, screenX: 300, screenY: 200 });
        fireEvent.mouseMove(window, { buttons: 1, screenX: 340, screenY: 200 });
        fireEvent.mouseUp(window, { screenX: 340, screenY: 200 });
        await flush();
      });

      expect(startDragging).not.toHaveBeenCalled();
      expect(document.activeElement).not.toBe(input);
    });

    it('drags the window from an unfocused search field once the pointer moves', async () => {
      hasWindowBar = true;
      render(<SearchFieldHarness />);
      const input = screen.getByRole('textbox', { name: 'Search' });

      let notCancelled = true;
      await act(async () => {
        notCancelled = fireEvent.mouseDown(input, {
          buttons: 1,
          detail: 1,
          screenX: 100,
          screenY: 10,
        });
        fireEvent.mouseMove(window, { buttons: 1, screenX: 112, screenY: 10 });
        await flush();
      });

      expect(notCancelled).toBe(false);
      expect(startDragging).toHaveBeenCalledOnce();
      expect(document.activeElement).not.toBe(input);
    });

    it('does not drag for a press that barely moves', async () => {
      hasWindowBar = true;
      render(<SearchFieldHarness />);
      const input = screen.getByRole('textbox', { name: 'Search' });

      await act(async () => {
        fireEvent.mouseDown(input, { buttons: 1, detail: 1, screenX: 100, screenY: 10 });
        fireEvent.mouseMove(window, { buttons: 1, screenX: 102, screenY: 11 });
        await flush();
      });

      expect(startDragging).not.toHaveBeenCalled();
    });

    it('focuses an unfocused search field on a click without dragging', async () => {
      hasWindowBar = true;
      render(<SearchFieldHarness />);
      const input = screen.getByRole('textbox', { name: 'Search' });

      await act(async () => {
        fireEvent.mouseDown(input, { buttons: 1, detail: 1, screenX: 100, screenY: 10 });
        fireEvent.mouseUp(window, { screenX: 100, screenY: 10 });
        await flush();
      });

      expect(document.activeElement).toBe(input);
      expect(startDragging).not.toHaveBeenCalled();
    });

    it('leaves a focused search field to select text', async () => {
      hasWindowBar = true;
      render(<SearchFieldHarness />);
      const input = screen.getByRole('textbox', { name: 'Search' });
      input.focus();

      let notCancelled = false;
      await act(async () => {
        notCancelled = fireEvent.mouseDown(input, {
          buttons: 1,
          detail: 1,
          screenX: 100,
          screenY: 10,
        });
        fireEvent.mouseMove(window, { buttons: 1, screenX: 140, screenY: 10 });
        await flush();
      });

      expect(notCancelled).toBe(true);
      expect(startDragging).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(input);
    });

    it('moves the window by pointer from the search field on Linux CEF', async () => {
      hasWindowBar = true;
      pointerWindowControls = true;
      render(<SearchFieldHarness />);
      const input = screen.getByRole('textbox', { name: 'Search' });

      await act(async () => {
        fireEvent.mouseDown(input, { buttons: 1, detail: 1, screenX: 100, screenY: 10 });
        fireEvent.mouseMove(window, { buttons: 1, screenX: 100, screenY: 22 });
        await flush();
      });

      expect(startPointerWindowMove).toHaveBeenCalledOnce();
      expect(startPointerWindowMove.mock.calls[0]![0]).toMatchObject({ screenX: 100, screenY: 10 });
      expect(startDragging).not.toHaveBeenCalled();
    });
  });
});
