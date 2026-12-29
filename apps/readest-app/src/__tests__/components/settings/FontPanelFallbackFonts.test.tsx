/**
 * Fallback Fonts: an ordered list of fonts for the characters that the selected
 * ones lack, such as the font files that together cover all Chinese characters.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

const h = vi.hoisted(() => ({
  // The other open books, each with its settings; `book` has `viewSettings`.
  others: {} as Record<string, Record<string, unknown>>,
  saveViewSettings: vi.fn(async (..._args: unknown[]) => {}),
  recreateViewer: vi.fn(),
  viewSettings: {} as Record<string, unknown>,
  customFonts: { fonts: [], getFontFamilies: () => ['Plane 2', 'Plane 3'] },
  reset: undefined as (() => void) | undefined,
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (value: string, options?: Record<string, string>) =>
    value.replace(/{{(\w+)}}/g, (_, name) => options?.[name] ?? ''),
}));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (size: number) => size }));
vi.mock('@/helpers/settings', () => ({ saveViewSettings: h.saveViewSettings }));
vi.mock('@/styles/fonts', () => ({ mountAdditionalFonts: vi.fn() }));
vi.mock('@/components/settings/CustomFonts', () => ({ default: () => null }));
vi.mock('@/context/EnvContext', () => {
  const env = {
    envConfig: {},
    appService: { getDefaultViewSettings: () => ({ fallbackFonts: [] }) },
  };
  return { useEnv: () => env };
});
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => ({ language: { isCJK: true } }),
    getViewSettings: (key: string) => h.others[key] ?? h.viewSettings,
    bookKeys: ['book', ...Object.keys(h.others)],
    recreateViewer: h.recreateViewer,
  }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: { globalViewSettings: h.viewSettings },
    fontPanelView: 'main-fonts',
    setFontPanelView: vi.fn(),
  }),
}));
vi.mock('@/store/customFontStore', () => ({ useCustomFontStore: () => h.customFonts }));

import FontPanel from '@/components/settings/FontPanel';
import { DEFAULT_BOOK_FONT } from '@/services/constants';

const renderPanel = (settings: Record<string, unknown> = {}) => {
  h.viewSettings = { ...DEFAULT_BOOK_FONT, ...settings };
  render(<FontPanel bookKey='book' onRegisterReset={(reset) => (h.reset = reset)} />);
  h.saveViewSettings.mockClear();
  // As the real one does: for every open book, or for this one when its settings are its own.
  h.saveViewSettings.mockImplementation(async (...[, , key, value]: unknown[]) => {
    const others = h.viewSettings['isGlobal'] === false ? [] : Object.values(h.others);
    for (const settings of [h.viewSettings, ...others]) settings[key as string] = value;
  });
};
// By label: looking for a role works out the name of every button in the panel,
// which took seconds on a busy machine (#9876).
const rows = () =>
  screen
    .queryAllByLabelText(/^Remove /, { selector: 'button' })
    .map((button) => button.getAttribute('aria-label')!.replace('Remove ', ''));
const menu = () =>
  within(document.querySelector<HTMLElement>('[data-setting-id="settings.font.fallbackFonts"]')!);
const option = (font: string) => menu().queryByLabelText(font, { selector: '[role="button"]' });
const add = (font: string) => act(async () => fireEvent.click(option(font)!));
const saved = () => h.saveViewSettings.mock.calls.map((call) => (call as unknown[]).slice(2));

beforeEach(() => {
  h.recreateViewer.mockClear();
  h.others = {};
});
afterEach(cleanup);

describe('Fallback Fonts', () => {
  it('adds fonts to the end of the list, each once', async () => {
    renderPanel();
    expect(rows()).toEqual([]);
    await add('Plane 3');
    await add('Plane 2');
    expect(rows()).toEqual(['Plane 3', 'Plane 2']);
    expect(saved()).toEqual([
      ['fallbackFonts', ['Plane 3']],
      ['fallbackFonts', ['Plane 3', 'Plane 2']],
    ]);
    expect(option('Plane 2')).toBeNull();
  });

  it('lays the book out again for the first one only', async () => {
    renderPanel();
    await add('Plane 3');
    expect(h.recreateViewer).toHaveBeenCalledTimes(1);
    await add('Plane 2');
    fireEvent.click(screen.getByLabelText('Remove Plane 3', { selector: 'button' }));
    expect(h.recreateViewer).toHaveBeenCalledTimes(1);
  });

  it('lays out every open book that gets its first one', async () => {
    h.others = {
      same: { fallbackFonts: [] },
      before: { fallbackFonts: ['Plane 2'] },
    };
    renderPanel();
    await add('Plane 3');
    expect(h.recreateViewer.mock.calls.map(([, key]) => key)).toEqual(['book', 'same']);
  });

  it('lays out only its own book when the settings are for that book', async () => {
    h.others = { other: { fallbackFonts: [] } };
    renderPanel({ isGlobal: false });
    await add('Plane 3');
    expect(h.recreateViewer.mock.calls.map(([, key]) => key)).toEqual(['book']);
  });

  it('removes a font', async () => {
    renderPanel({ fallbackFonts: ['Plane 3', 'Plane 2'] });
    await act(async () =>
      fireEvent.click(screen.getByLabelText('Remove Plane 3', { selector: 'button' })),
    );
    expect(rows()).toEqual(['Plane 2']);
    expect(saved()).toEqual([['fallbackFonts', ['Plane 2']]]);
  });

  it('saves nothing until the list is changed', () => {
    h.saveViewSettings.mockClear();
    h.viewSettings = { ...DEFAULT_BOOK_FONT, fallbackFonts: undefined };
    render(<FontPanel bookKey='book' onRegisterReset={vi.fn()} />);
    expect(saved().map(([key]) => key)).not.toContain('fallbackFonts');
  });

  it('is emptied by a reset', async () => {
    renderPanel({ fallbackFonts: ['Plane 3'] });
    await act(async () => h.reset!());
    expect(rows()).toEqual([]);
    expect(saved()).toContainEqual(['fallbackFonts', []]);
  });
});
