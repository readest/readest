// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PiSelectionAll, PiSelectionAllFill } from 'react-icons/pi';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { HandwritingDock } from '@/app/reader/components/handwriting/HandwritingBars';
import QuickActionMenu from '@/app/reader/components/annotator/QuickActionMenu';
import { HANDWRITING_COLORS, MARKER_COLORS } from '@/services/handwriting/model';

const h = vi.hoisted(() => ({ scrolled: false, dispatch: vi.fn() }));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, params?: Record<string, string>) =>
    key.replace(/\{\{(\w+)\}\}/g, (_m, name: string) => params?.[name] ?? ''),
}));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (n: number) => n }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: {} }) }));
vi.mock('@/utils/event', () => ({
  eventDispatcher: { dispatch: h.dispatch, onSync: () => {}, offSync: () => {} },
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({ getViewSettings: () => ({ scrolled: h.scrolled }) }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: { globalViewSettings: { isEink: false } } }),
}));

afterEach(() => {
  cleanup();
  h.dispatch.mockClear();
  h.scrolled = false;
});

describe('Draw in the instant annotation tools', () => {
  it('starts drawing on this book', () => {
    render(<QuickActionMenu bookKey='book-1' onActionSelect={vi.fn()} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Instant Draw' }));
    expect(h.dispatch).toHaveBeenCalledWith('handwriting', { action: 'toggle', bookKey: 'book-1' });
  });

  it('works in scrolled mode too', () => {
    h.scrolled = true;
    render(<QuickActionMenu bookKey='book-1' onActionSelect={vi.fn()} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Instant Draw' }));
    expect(h.dispatch).toHaveBeenCalledWith('handwriting', { action: 'toggle', bookKey: 'book-1' });
  });
});

describe('drawing bars', () => {
  const dockProps = () => ({
    erasing: false,
    onToggleErase: vi.fn(),
    selecting: false,
    onToggleSelect: vi.fn(),
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    onTurnLeft: vi.fn(),
    onTurnRight: vi.fn(),
    penColor: '#1a1a1a',
    penWidth: 0.004,
    onSelectColor: vi.fn(),
    onSelectWidth: vi.fn(),
    onSave: vi.fn(),
    onClose: vi.fn(),
    tool: 'pen' as const,
    onSelectTool: vi.fn(),
  });

  it('saves the drawing, then closes from its last button', () => {
    const props = dockProps();
    render(<HandwritingDock {...props} />);
    const labels = screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'));
    expect(labels.slice(-2)).toEqual(['Save', 'Close']);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(props.onSave).toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(props.onClose).toHaveBeenCalled();
  });

  it('fills the bottom safe area with its own background instead of floating above it', () => {
    const { container } = render(<HandwritingDock {...dockProps()} bottomInset={34} />);
    const dock = container.firstElementChild as HTMLElement;
    expect(dock.className).toContain('bottom-0');
    expect(dock.className).toContain('box-content');
    expect(dock.style.bottom).toBe('');
    expect(dock.style.paddingBottom).toBe('34px');
  });

  it('offers the pen, marker and eraser side by side', () => {
    const props = dockProps();
    render(<HandwritingDock {...props} />);
    expect(screen.getByRole('button', { name: 'Pen' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Eraser' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Marker' }));
    expect(props.onSelectTool).toHaveBeenCalledWith('marker');
  });

  it('selects ink with a tool of its own, in place of the pen', () => {
    const props = dockProps();
    render(<HandwritingDock {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    expect(props.onToggleSelect).toHaveBeenCalled();
    cleanup();

    render(<HandwritingDock {...props} selecting />);
    expect(screen.getByRole('button', { name: 'Pen' }).getAttribute('aria-pressed')).toBe('false');
    // The pen comes back on a tap instead of opening its options.
    fireEvent.click(screen.getByRole('button', { name: 'Pen' }));
    expect(props.onSelectTool).toHaveBeenCalledWith('pen');
    expect(screen.queryByRole('slider')).toBeNull();
  });

  it('shows whether Select is on in its icon, as the library does', () => {
    const icon = (selecting: boolean) => {
      render(<HandwritingDock {...dockProps()} selecting={selecting} />);
      const button = screen.getByRole('button', { name: 'Select' });
      const found = [button.getAttribute('aria-pressed'), button.innerHTML];
      cleanup();
      return found;
    };
    expect(icon(false)).toEqual(['false', renderToStaticMarkup(<PiSelectionAll />)]);
    expect(icon(true)).toEqual(['true', renderToStaticMarkup(<PiSelectionAllFill />)]);
  });

  it('opens the active tool options with its own palette', () => {
    render(<HandwritingDock {...dockProps()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Pen' }));
    expect(screen.getAllByRole('button', { name: 'Ink Color' })).toHaveLength(
      HANDWRITING_COLORS.length,
    );
    cleanup();

    render(<HandwritingDock {...dockProps()} tool='marker' penColor={MARKER_COLORS[0]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Marker' }));
    const swatches = screen.getAllByRole('button', { name: 'Ink Color' });
    expect(swatches).toHaveLength(MARKER_COLORS.length);
    expect(swatches[0]!.getAttribute('aria-pressed')).toBe('true');
  });

  it('draws every dock button in the same square, tools included', () => {
    render(<HandwritingDock {...dockProps()} />);
    for (const button of screen.getAllByRole('button')) {
      expect(button.className).toContain('h-8');
      expect(button.className).toContain('w-8');
    }
  });

  it('wires the dock tools', () => {
    const props = dockProps();
    render(<HandwritingDock {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Eraser' }));
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Redo' }));
    fireEvent.click(screen.getByRole('button', { name: 'Previous Page' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next Page' }));
    expect(props.onToggleErase).toHaveBeenCalled();
    expect(props.onUndo).toHaveBeenCalled();
    expect(props.onRedo).toHaveBeenCalled();
    expect(props.onTurnLeft).toHaveBeenCalled();
    expect(props.onTurnRight).toHaveBeenCalled();
  });

  it('keeps the width slider open while choosing a fine pen width', () => {
    const props = dockProps();
    render(<HandwritingDock {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Pen' }));
    const slider = screen.getByRole('slider', { name: 'Pen Size' });
    expect(Number(slider.getAttribute('min'))).toBeLessThan(0.004);
    fireEvent.change(slider, { target: { value: '0.001' } });
    expect(props.onSelectWidth).toHaveBeenCalledWith(0.001);
    expect(screen.getByRole('slider', { name: 'Pen Size' })).toBeTruthy();
  });
});
