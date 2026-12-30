import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, within } from '@testing-library/react';

const h = vi.hoisted(() => ({
  saveViewSettings: vi.fn(),
  viewSettings: {} as Record<string, unknown>,
  customFonts: { fonts: [], folderFonts: {}, getFontFamilies: (): string[] => [] },
}));

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (value: string) => value }));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (size: number) => size }));
vi.mock('@/hooks/useResetSettings', () => ({
  useResetViewSettings: () => (setters: Record<string, (value: unknown) => void>) =>
    setters['textThickness']?.(0),
}));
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

afterEach(cleanup);

it('changes and resets Extra Thickness (#9014)', () => {
  h.viewSettings = { ...DEFAULT_BOOK_FONT };
  const onRegisterReset = vi.fn();
  render(<FontPanel bookKey='book' onRegisterReset={onRegisterReset} />);
  const row = within(
    document.querySelector<HTMLElement>('[data-setting-id="settings.font.textThickness"]')!,
  );
  expect(row.getByText('Extra Thickness')).toBeTruthy();
  expect(row.getByRole<HTMLInputElement>('textbox').value).toBe('0');
  // Opening the panel alone would give one book's value to all of them.
  const saved = h.saveViewSettings.mock.calls.map((call) => call[2]);
  expect(saved).not.toContain('textThickness');

  fireEvent.click(row.getByRole('button', { name: 'Increase' }));
  expect(h.saveViewSettings).toHaveBeenLastCalledWith({}, 'book', 'textThickness', 1);

  onRegisterReset.mock.calls[0]![0]();
  return vi.waitFor(() => {
    expect(row.getByRole<HTMLInputElement>('textbox').value).toBe('0');
    expect(h.saveViewSettings).toHaveBeenLastCalledWith({}, 'book', 'textThickness', 0);
  });
});
