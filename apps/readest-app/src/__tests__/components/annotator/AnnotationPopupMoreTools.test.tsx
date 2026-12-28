// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The toolbar's More button opens a panel of the tools kept off the toolbar. It
// takes the style/color strip's place, and Escape closes it before the toolbar.

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: null }),
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (n: number) => n }));
vi.mock('@/app/reader/components/annotator/HighlightOptions', () => ({
  default: () => <div data-testid='strip' />,
}));

import AnnotationPopup from '@/app/reader/components/annotator/AnnotationPopup';

const Icon = () => <svg />;

const renderToolbar = (open: boolean) => {
  const calls = {
    copy: vi.fn(),
    search: vi.fn(),
    speak: vi.fn(),
    toggle: vi.fn(),
    close: vi.fn(),
    dismiss: vi.fn(),
  };
  render(
    <AnnotationPopup
      bookKey='test'
      isVertical={false}
      buttons={[
        { tooltipText: 'Copy', Icon, onClick: calls.copy },
        { tooltipText: 'More', Icon, onClick: calls.toggle, expanded: open },
      ]}
      moreTools={
        open
          ? {
              buttons: [
                { tooltipText: 'Search', Icon, onClick: calls.search },
                { tooltipText: 'Speak', Icon, onClick: calls.speak, disabled: true },
              ],
              bounds: { left: 0, top: 0, right: 800, bottom: 600 },
              onClose: calls.close,
            }
          : null
      }
      notes={[]}
      position={{ dir: 'down', point: { x: 100, y: 100 } }}
      trianglePosition={{ dir: 'down', point: { x: 200, y: 94 } }}
      highlightOptionsVisible
      selectedStyle='highlight'
      selectedColor='yellow'
      popupWidth={202}
      popupHeight={44}
      onHighlight={vi.fn()}
      onDismiss={calls.dismiss}
    />,
  );
  return calls;
};

afterEach(cleanup);

describe('the More panel of the selection toolbar', () => {
  it('keeps the colors until More opens, and tells whether it is open', () => {
    renderToolbar(false);
    expect(screen.queryByRole('group', { name: 'More' })).toBeNull();
    expect(screen.getByTestId('strip')).toBeTruthy();
    const more = screen.getByRole('button', { name: 'More' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByRole('button', { name: 'Copy' }).hasAttribute('aria-expanded')).toBe(false);
  });

  it('names its tools and takes the place of the colors', () => {
    renderToolbar(true);
    const panel = within(screen.getByRole('group', { name: 'More' }));
    expect(panel.getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Search',
      'Speak',
    ]);
    expect(screen.queryByTestId('strip')).toBeNull();
    expect(screen.getByRole('button', { name: 'More' }).getAttribute('aria-expanded')).toBe('true');
  });

  it('runs a tool and closes', () => {
    const calls = renderToolbar(true);
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(calls.search).toHaveBeenCalledTimes(1);
    expect(calls.close).toHaveBeenCalledTimes(1);
    expect(calls.dismiss).not.toHaveBeenCalled();
  });

  it('leaves a tool that is off alone', () => {
    const calls = renderToolbar(true);
    fireEvent.click(screen.getByRole('button', { name: 'Speak' }));
    expect(calls.speak).not.toHaveBeenCalled();
    expect(calls.close).not.toHaveBeenCalled();
  });

  it('closes on Escape before the toolbar does', () => {
    const open = renderToolbar(true);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(open.close).toHaveBeenCalledTimes(1);
    expect(open.dismiss).not.toHaveBeenCalled();
    cleanup();
    const closed = renderToolbar(false);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(closed.dismiss).toHaveBeenCalledTimes(1);
  });
});
