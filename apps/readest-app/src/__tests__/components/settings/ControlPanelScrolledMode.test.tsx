// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/react';

/**
 * Scrolled mode is supported for fixed-layout books: the view menu's Zoom Mode
 * row turns it on (vertical / horizontal scrolling, Webtoon Mode forces it),
 * and the renderer has a whole scrolled-FXL path behind it (#4795 preload
 * scheduler, #4817 pinch-zoom). Settings > Behavior > Scroll kept the original
 * `disabled={bookData?.isFixedLayout}` from before that support landed, so the
 * one place a reader looks for the toggle was the one place it was dead.
 */

let currentIsFixedLayout = false;

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { isMobileApp: false } }),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));

const stubView = {
  renderer: {
    setAttribute: vi.fn(),
    removeAttribute: vi.fn(),
    hasAttribute: () => false,
    setStyles: vi.fn(),
  },
};

vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => stubView,
    getViews: () => [],
    getViewSettings: () => ({ scrolled: false, noContinuousScroll: false }),
    recreateViewer: vi.fn(),
  }),
}));

vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: () => ({
    getBookData: () => ({ isFixedLayout: currentIsFixedLayout, book: { format: 'PDF' } }),
  }),
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: { globalViewSettings: {} } }),
}));

vi.mock('@/hooks/useResetSettings', () => ({
  useResetViewSettings: () => vi.fn(),
}));

vi.mock('@/hooks/useEinkMode', () => ({
  useEinkMode: () => ({ applyEinkMode: vi.fn() }),
}));

vi.mock('@/helpers/settings', () => ({
  saveViewSettings: vi.fn(),
  saveSysSettings: vi.fn(),
}));

vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => false,
  getInitializedAppService: () => null,
}));

vi.mock('@/utils/share', () => ({
  canShareText: () => true,
}));

vi.mock('@/utils/telemetry', () => ({
  optInTelemetry: vi.fn(),
  optOutTelemetry: vi.fn(),
}));

// Unrelated to the Scroll section and pulls in the device-control store.
vi.mock('@/components/settings/PageTurnerSettings', () => ({
  default: () => null,
}));

vi.mock('@/utils/style', () => ({ getStyles: () => '' }));
vi.mock('@/utils/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/config')>()),
  getMaxInlineSize: () => 720,
}));

const applyPageTurnAttributes = vi.fn();
vi.mock('@/app/reader/hooks/useCapturedTurn', () => ({
  applyPageTurnAttributes: (...args: unknown[]) => applyPageTurnAttributes(...args),
}));

import ControlPanel from '@/components/settings/ControlPanel';
import { saveViewSettings } from '@/helpers/settings';

const scrolledModeSwitch = () =>
  screen.getByText('Scrolled Mode').closest('label')?.querySelector('input') ??
  (screen.getByText('Scrolled Mode').closest('div')?.querySelector('input') as HTMLInputElement);

afterEach(() => {
  cleanup();
  currentIsFixedLayout = false;
  applyPageTurnAttributes.mockClear();
});

describe('Settings > Behavior > Scroll', () => {
  it('names both page-number modes and preserves the existing preference', () => {
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);
    const select = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Page Numbering' });
    expect(select.value).toBe('locations');
    expect(screen.getByRole('option', { name: 'Device Screens' })).toBeTruthy();
    fireEvent.change(select, { target: { value: 'screens' } });
    expect(saveViewSettings).toHaveBeenCalledWith(
      {},
      'test',
      'stablePageNumbers',
      false,
      false,
      false,
    );
  });

  it('saves the pull-down bookmark preference when toggled', () => {
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);
    const toggle = screen.getByRole('checkbox', { name: 'Pull-Down to Bookmark' });
    expect((toggle as HTMLInputElement).checked).toBe(true);
    fireEvent.click(toggle);
    expect(saveViewSettings).toHaveBeenCalledWith(
      {},
      'test',
      'disablePullDownToBookmark',
      true,
      false,
      false,
    );
    fireEvent.click(toggle);
    expect(saveViewSettings).toHaveBeenLastCalledWith(
      {},
      'test',
      'disablePullDownToBookmark',
      false,
      false,
      false,
    );
  });

  it('offers Scrolled Mode for a fixed-layout book (PDF / CBZ)', () => {
    currentIsFixedLayout = true;
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);

    expect(scrolledModeSwitch()?.disabled).toBe(false);
  });

  it('offers Scrolled Mode for a reflowable book', () => {
    currentIsFixedLayout = false;
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);

    expect(scrolledModeSwitch()?.disabled).toBe(false);
  });

  // Reflowable scrolled turns snap to whole lines, which overrides any overlap,
  // so the setting only exists for fixed-layout books.
  it('shows Overlap Pixels only for a fixed-layout book', () => {
    currentIsFixedLayout = true;
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);
    expect(screen.queryByText('Overlap Pixels')).not.toBeNull();
    cleanup();

    currentIsFixedLayout = false;
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);
    expect(screen.queryByText('Overlap Pixels')).toBeNull();
  });
});

describe('Scrolled Mode and the page-turn attributes', () => {
  // `scrolled` is an input to getCapturedTurnStyle, so it decides which engine
  // owns a swipe: the app's captured turn (turn-style removed, no-swipe set,
  // captured-turn-style set) or the paginator's own View Transition
  // (turn-style set, no-swipe cleared). Every other input to that decision —
  // animated, pageTurnStyle, disableSwipe — re-applies the attributes when it
  // changes; `scrolled` did not.
  //
  // Left stale, the renderer keeps the scrolled configuration back in
  // paginated mode: the paginator animates the swipe itself AND the touch
  // interceptor, which recomputes eligibility live rather than reading the
  // attribute, runs a captured turn over the top. Device-reproduced on a
  // Xiaomi 13 — one frame held three page numbers, 59 / 59 / 60.
  it('re-applies the turn attributes when Scrolled Mode is toggled', () => {
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);
    applyPageTurnAttributes.mockClear();

    fireEvent.click(scrolledModeSwitch()!);

    expect(applyPageTurnAttributes).toHaveBeenCalled();
  });
});

// #6872: Open Images follows the global/book scope like the other behavior
// settings, so a choice made with global settings on reaches every book.
describe('Settings > Behavior > Open Images', () => {
  it('saves the gesture with the global scope, with no per-book note', () => {
    render(<ControlPanel bookKey='test' onRegisterReset={() => {}} />);
    expect(screen.queryByText('For this book only')).toBeNull();

    fireEvent.change(screen.getByRole('combobox', { name: 'Open Images' }), {
      target: { value: 'longPress' },
    });

    expect(saveViewSettings).toHaveBeenLastCalledWith(
      {},
      'test',
      'imageViewerGesture',
      'longPress',
      false,
      false,
    );
  });
});
