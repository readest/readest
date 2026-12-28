// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PiSelectionAll, PiSelectionAllFill } from 'react-icons/pi';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  drawingBarsFor,
  HandwritingActions,
  HandwritingTools,
  insideDrawingBars,
} from '@/app/reader/components/handwriting/HandwritingBars';
import languages from '../../../../../../i18n-langs.json';
import QuickActionMenu from '@/app/reader/components/annotator/QuickActionMenu';
import { HANDWRITING_COLORS, MARKER_COLORS } from '@/services/handwriting/model';
import { eventDispatcher } from '@/utils/event';

const h = vi.hoisted(() => ({ scrolled: false, dispatch: vi.fn(), look: { isEink: false } }));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, params?: Record<string, string>) =>
    key.replace(/\{\{(\w+)\}\}/g, (_m, name: string) => params?.[name] ?? ''),
}));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (n: number) => n }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: {} }) }));
vi.mock('@/utils/event', async (importOriginal) => {
  const { eventDispatcher } = await importOriginal<typeof import('@/utils/event')>();
  eventDispatcher.dispatch = h.dispatch;
  return { eventDispatcher };
});
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({ getViewSettings: () => ({ scrolled: h.scrolled }) }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: { globalViewSettings: h.look } }),
}));

afterEach(() => {
  cleanup();
  h.dispatch.mockClear();
  h.scrolled = false;
  h.look = { isEink: false };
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

const none = { top: 0, right: 0, bottom: 0, left: 0 };
const TABLET = { width: 820, height: 1180 };
const PHONE = { width: 390, height: 844 };

describe('drawing tools', () => {
  const toolProps = () => ({
    cell: TABLET,
    insets: none,
    tool: 'pen' as const,
    onSelectTool: vi.fn(),
    erasing: false,
    onToggleErase: vi.fn(),
    selecting: false,
    onToggleSelect: vi.fn(),
    penColor: '#1a1a1a',
    penWidth: 0.006,
    onSelectColor: vi.fn(),
    onSelectWidth: vi.fn(),
    onPlace: vi.fn(),
    onLayoutChange: vi.fn(),
  });

  it('offers the pen, marker, eraser and Select side by side', () => {
    const props = toolProps();
    render(<HandwritingTools {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Marker' }));
    expect(props.onSelectTool).toHaveBeenCalledWith('marker');
    fireEvent.click(screen.getByRole('button', { name: 'Eraser' }));
    expect(props.onToggleErase).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Select' }));
    expect(props.onToggleSelect).toHaveBeenCalled();
  });

  it('has the name of every tool in every language', () => {
    render(<HandwritingTools {...toolProps()} />);
    const names = screen
      .getAllByRole('button')
      .map((button) => button.getAttribute('aria-label')!.replace(/ \d$/, ''));
    expect(names).toContain('Marker');
    const missing = languages.flatMap((language) => {
      const file = readFileSync(`public/locales/${language}/translation.json`, 'utf8');
      const translations = JSON.parse(file) as Record<string, string>;
      return names.filter((name) => !translations[name]).map((name) => `${language}: ${name}`);
    });
    expect(missing).toEqual([]);
  });

  it('picks a color or a width in one tap on a tablet', () => {
    const props = toolProps();
    render(<HandwritingTools {...props} />);
    const swatches = screen.getAllByRole('button', { name: 'Ink Color' });
    expect(swatches).toHaveLength(3);
    fireEvent.click(swatches[1]!);
    expect(props.onSelectColor).toHaveBeenCalledWith(HANDWRITING_COLORS[1]);
    const widths = screen.getAllByRole('button', { name: /^Pen Size \d$/ });
    expect(widths.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false']);
    fireEvent.click(widths[2]!);
    expect(props.onSelectWidth).toHaveBeenCalledWith(0.012);
  });

  const COLORS = Array(3).fill('Ink Color');
  it.each([
    ['black and white e-ink, which has no colors', { isEink: true, isColorEink: false }, ['|']],
    ['color e-ink', { isEink: true, isColorEink: true }, ['|', ...COLORS, '|']],
    ['a screen', { isEink: false, isColorEink: false }, ['|', ...COLORS, '|']],
  ])('has one line between each two groups on %s', (_on, look, between) => {
    h.look = look;
    render(<HandwritingTools {...toolProps()} />);
    const row = [...screen.getByRole('toolbar').children].map(
      (part) => part.getAttribute('aria-label')?.replace(/ \d$/, '') ?? '|',
    );
    expect(row.slice(row.indexOf('Select') + 1)).toEqual([
      ...between,
      ...Array(3).fill('Pen Size'),
    ]);
  });

  it('keeps the color in use at hand, whichever it is', () => {
    render(<HandwritingTools {...toolProps()} penColor={HANDWRITING_COLORS.at(-1)!} />);
    const swatches = screen.getAllByRole('button', { name: 'Ink Color' });
    expect(swatches).toHaveLength(3);
    expect(swatches.filter((b) => b.getAttribute('aria-pressed') === 'true')).toHaveLength(1);
  });

  it('has one button for the color and width on a phone, which opens all of them', () => {
    render(<HandwritingTools {...toolProps()} cell={PHONE} />);
    expect(screen.queryAllByRole('button', { name: 'Ink Color' })).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Pen Size' }));
    expect(screen.getAllByRole('button', { name: 'Ink Color' })).toHaveLength(
      HANDWRITING_COLORS.length,
    );
    expect(screen.getByRole('slider', { name: 'Pen Size' })).toBeTruthy();
  });

  it('selects ink with a tool of its own, in place of the pen', () => {
    const props = toolProps();
    render(<HandwritingTools {...props} selecting />);
    expect(screen.getByRole('button', { name: 'Pen' }).getAttribute('aria-pressed')).toBe('false');
    // The pen comes back on a tap instead of opening its options.
    fireEvent.click(screen.getByRole('button', { name: 'Pen' }));
    expect(props.onSelectTool).toHaveBeenCalledWith('pen');
    expect(screen.queryByRole('slider')).toBeNull();
  });

  it('shows whether Select is on in its icon, as the library does', () => {
    const icon = (selecting: boolean) => {
      render(<HandwritingTools {...toolProps()} selecting={selecting} />);
      const button = screen.getByRole('button', { name: 'Select' });
      const found = [button.getAttribute('aria-pressed'), button.innerHTML];
      cleanup();
      return found;
    };
    expect(icon(false)).toEqual(['false', renderToStaticMarkup(<PiSelectionAll />)]);
    expect(icon(true)).toEqual(['true', renderToStaticMarkup(<PiSelectionAllFill />)]);
  });

  it('opens the options of the tool in use, with its own palette', () => {
    render(<HandwritingTools {...toolProps()} cell={PHONE} />);
    fireEvent.click(screen.getByRole('button', { name: 'Pen' }));
    expect(screen.getAllByRole('button', { name: 'Ink Color' })).toHaveLength(
      HANDWRITING_COLORS.length,
    );
    cleanup();

    const marker = { tool: 'marker' as const, penColor: MARKER_COLORS[0]! };
    render(<HandwritingTools {...toolProps()} cell={PHONE} {...marker} />);
    fireEvent.click(screen.getByRole('button', { name: 'Marker' }));
    const swatches = screen.getAllByRole('button', { name: 'Ink Color' });
    expect(swatches).toHaveLength(MARKER_COLORS.length);
    expect(swatches[0]!.getAttribute('aria-pressed')).toBe('true');
  });

  it('puts the options away on Back, and leaves the next Back to the reader', () => {
    render(<HandwritingTools {...toolProps()} />);
    const press = (keyName: string) => {
      let taken = false;
      act(() => {
        taken = eventDispatcher.dispatchSync('native-key-down', { keyName });
      });
      return taken;
    };
    fireEvent.click(screen.getByRole('button', { name: 'Pen' }));
    expect(press('VolumeUp')).toBe(false);
    expect(screen.queryByRole('slider')).not.toBeNull();
    expect(press('Back')).toBe(true);
    expect(screen.queryByRole('slider')).toBeNull();
    expect(press('Back')).toBe(false);
  });

  it('keeps the slider open while a width is chosen, and puts it away for the next stroke', () => {
    const props = toolProps();
    render(<HandwritingTools {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Pen' }));
    const slider = screen.getByRole('slider', { name: 'Pen Size' });
    expect(Number(slider.getAttribute('min'))).toBeLessThan(0.004);
    fireEvent.pointerDown(slider);
    fireEvent.change(slider, { target: { value: '0.001' } });
    expect(props.onSelectWidth).toHaveBeenCalledWith(0.001);
    expect(screen.getByRole('slider', { name: 'Pen Size' })).toBeTruthy();
    // The pen must know where the options are, and that they are gone.
    props.onLayoutChange.mockClear();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('slider')).toBeNull();
    expect(props.onLayoutChange).toHaveBeenCalled();
  });
});

describe('drawing actions', () => {
  const actionProps = () => ({
    insets: none,
    canUndo: true,
    canRedo: true,
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    turnsBySwipe: false,
    rtl: false,
    onTurnLeft: vi.fn(),
    onTurnRight: vi.fn(),
    onDone: vi.fn(),
    onLayoutChange: vi.fn(),
  });

  it('ends with one Done button, in place of Save and Close', () => {
    const props = actionProps();
    render(<HandwritingActions {...props} />);
    expect(screen.getAllByRole('button').at(-1)!.textContent).toBe('Done');
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(props.onDone).toHaveBeenCalled();
  });

  it('turns pages, undoes and redoes', () => {
    const props = actionProps();
    render(<HandwritingActions {...props} />);
    for (const [name, handler] of [
      ['Undo', props.onUndo],
      ['Redo', props.onRedo],
      ['Previous Page', props.onTurnLeft],
      ['Next Page', props.onTurnRight],
    ] as const) {
      fireEvent.click(screen.getByRole('button', { name }));
      expect(handler, name).toHaveBeenCalledTimes(1);
    }
  });

  it('names the page arrows by where a right-to-left book goes', () => {
    const props = actionProps();
    render(<HandwritingActions {...props} rtl />);
    fireEvent.click(screen.getByRole('button', { name: 'Next Page' }));
    expect(props.onTurnLeft).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Previous Page' }));
    expect(props.onTurnRight).toHaveBeenCalledTimes(1);
  });

  it('dims Undo and Redo with nothing to undo or redo', () => {
    render(<HandwritingActions {...actionProps()} canUndo={false} canRedo={false} />);
    for (const name of ['Undo', 'Redo']) {
      expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it('drops the page arrows once fingers turn the page', () => {
    render(<HandwritingActions {...actionProps()} turnsBySwipe />);
    expect(screen.queryByRole('button', { name: 'Next Page' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();
  });
});

describe('where the drawing bars are', () => {
  it('stands the tools at the side of a tablet, and lays them along the bottom of a phone', () => {
    expect(drawingBarsFor(TABLET)).toEqual({ vertical: true, compact: false });
    expect(drawingBarsFor(PHONE)).toEqual({ vertical: false, compact: true });
    // A phone in landscape has no height for all of them.
    expect(drawingBarsFor({ width: 844, height: 390 })).toEqual({ vertical: true, compact: true });
  });

  it('leaves the space inside the bars and the screen insets', () => {
    const insets = { top: 44, right: 0, bottom: 34, left: 0 };
    expect(insideDrawingBars(PHONE, insets)).toEqual({ top: 100, right: 0, bottom: 90, left: 0 });
    expect(insideDrawingBars(TABLET, none)).toEqual({ top: 56, right: 56, bottom: 0, left: 56 });
    // Two rows each beside a wider book.
    const split = { width: 200, height: 700 };
    expect(insideDrawingBars(split, none)).toEqual({ top: 104, right: 0, bottom: 104, left: 0 });
  });
});
