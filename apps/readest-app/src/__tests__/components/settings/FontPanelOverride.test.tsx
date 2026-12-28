/**
 * Each Preferred Font menu ends with its own "Override Book Font" entry, which
 * covers only that font category. The switch at the top of the panel covers the
 * whole book, so while it is on the entries read as on and locked.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

const h = vi.hoisted(() => ({
  saveViewSettings: vi.fn(),
  viewSettings: {} as Record<string, unknown>,
  customFonts: { fonts: [], folderFonts: {}, getFontFamilies: (): string[] => [] },
}));

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (value: string) => value }));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (size: number) => size }));
vi.mock('@/hooks/useResetSettings', () => ({ useResetViewSettings: () => vi.fn() }));
vi.mock('@/helpers/settings', () => ({ saveViewSettings: h.saveViewSettings }));
vi.mock('@/styles/fonts', () => ({ mountAdditionalFonts: vi.fn() }));
vi.mock('@/components/settings/CustomFonts', () => ({ default: () => null }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {}, appService: null }) }));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({ getView: () => null, getViewSettings: () => h.viewSettings }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: { globalViewSettings: h.viewSettings },
    fontPanelView: 'main',
    setFontPanelView: vi.fn(),
  }),
}));
vi.mock('@/store/customFontStore', () => ({ useCustomFontStore: () => h.customFonts }));

import FontPanel from '@/components/settings/FontPanel';
import { DEFAULT_BOOK_FONT } from '@/services/constants';

const renderPanel = (settings: Record<string, unknown> = {}) => {
  h.viewSettings = { ...DEFAULT_BOOK_FONT, ...settings };
  render(<FontPanel bookKey='book' onRegisterReset={vi.fn()} />);
};
const menuEntry = (font: string) => {
  const row = document.querySelector<HTMLElement>(`[data-setting-id="settings.font.${font}"]`)!;
  return within(row).getByRole('checkbox', { name: 'Override Book Font' });
};

afterEach(() => {
  cleanup();
  h.saveViewSettings.mockClear();
});

describe('Override Book Font in the font menus', () => {
  it('overrides one font category from its own menu', () => {
    renderPanel();
    expect(menuEntry('serifFont').ariaChecked).toBe('false');

    fireEvent.click(menuEntry('serifFont'));

    expect(h.saveViewSettings).toHaveBeenLastCalledWith({}, 'book', 'ignorePublisherFonts', [
      'serif',
    ]);
    expect(menuEntry('serifFont').ariaChecked).toBe('true');
    expect(menuEntry('sansSerifFont').ariaChecked).toBe('false');
    expect(menuEntry('monospaceFont').ariaChecked).toBe('false');
  });

  it('reads as on and locked while the whole book is overridden', () => {
    renderPanel({ overrideFont: true, ignorePublisherFonts: ['serif'] });
    h.saveViewSettings.mockClear();
    for (const font of ['serifFont', 'sansSerifFont', 'monospaceFont']) {
      expect(menuEntry(font).ariaChecked).toBe('true');
      expect(menuEntry(font).ariaDisabled).toBe('true');
      fireEvent.click(menuEntry(font));
    }
    expect(h.saveViewSettings).not.toHaveBeenCalled();
  });

  it('leaves the other font menus without one', () => {
    renderPanel();
    // The panel's own switch, plus Serif, Sans-Serif and Monospace.
    expect(screen.getAllByRole('checkbox')).toHaveLength(4);
  });
});

it('follows a CJK family of a font folder that another one replaced', () => {
  vi.stubGlobal('navigator', { language: 'zh-CN', userAgent: '', platform: '' });
  h.viewSettings = { ...DEFAULT_BOOK_FONT };
  h.customFonts = { ...h.customFonts, getFontFamilies: () => ['一号书宋'] };
  const panel = <FontPanel bookKey='book' onRegisterReset={vi.fn()} />;
  const { rerender } = render(panel);
  // The other menus list the custom fonts too.
  const cjkMenu = () =>
    within(document.querySelector<HTMLElement>('[data-setting-id="settings.font.cjkFont"]')!);
  expect(cjkMenu().queryAllByText('一号书宋')).not.toEqual([]);

  h.customFonts = { ...h.customFonts, folderFonts: {}, getFontFamilies: () => ['一号黑体'] };
  rerender(<FontPanel bookKey='book' onRegisterReset={vi.fn()} />);
  expect(cjkMenu().queryAllByText('一号书宋')).toEqual([]);
  expect(cjkMenu().queryAllByText('一号黑体')).not.toEqual([]);
  vi.unstubAllGlobals();
});
