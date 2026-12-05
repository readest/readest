// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const h = vi.hoisted(() => ({
  bookViewSettings: {} as Record<string, unknown>,
  globalViewSettings: {} as Record<string, unknown>,
  setViewSettings: vi.fn(),
  saveViewSettings: vi.fn(),
}));

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: {}, envConfig: {} }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/hooks/useResetSettings', () => ({ useResetViewSettings: () => vi.fn() }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: { globalViewSettings: h.globalViewSettings } }),
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => null,
    getViewSettings: (key: string) => (key ? h.bookViewSettings : null),
    setViewSettings: h.setViewSettings,
  }),
}));
vi.mock('@/helpers/settings', () => ({ saveViewSettings: h.saveViewSettings }));
vi.mock('@/utils/style', () => ({ getStyles: () => '' }));

const { default: MiscPanel } = await import('@/components/settings/MiscPanel');

const applyContentCSS = (css: string) => {
  const editor = screen.getByPlaceholderText('Enter CSS for book content styling...');
  fireEvent.change(editor, { target: { value: css } });
  fireEvent.click(editor.parentElement!.querySelector('button')!);
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(5000);
  h.bookViewSettings = { userStylesheet: '', userUIStylesheet: '' };
  h.globalViewSettings = { userStylesheet: '', userUIStylesheet: '' };
  h.setViewSettings.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

// Issue #8245: a book's own custom CSS syncs on its own clock, stamped when the
// user applies it. The config's updatedAt moves on every page turn, so it can't
// tell which device changed the CSS last.
describe('MiscPanel stylesheet clock (#8245)', () => {
  test('applying CSS to this book only stamps that book’s stylesheet clock', () => {
    h.bookViewSettings = { ...h.bookViewSettings, isGlobal: false };
    render(<MiscPanel bookKey='h1-view1' onRegisterReset={() => {}} />);
    applyContentCSS('img { display: none; }');

    expect(h.setViewSettings).toHaveBeenCalledWith(
      'h1-view1',
      expect.objectContaining({ userStylesheetsUpdatedAt: 5000 }),
    );
  });

  test('applying CSS to all books from a book leaves the book without a clock', () => {
    // Global CSS syncs with the settings. A clock here would send it to file
    // sync peers as this book's own CSS, which they would then keep for it.
    h.bookViewSettings = { ...h.bookViewSettings, isGlobal: true };
    render(<MiscPanel bookKey='h1-view1' onRegisterReset={() => {}} />);
    applyContentCSS('img { display: none; }');

    expect(h.setViewSettings).toHaveBeenCalledTimes(1);
    expect(h.setViewSettings.mock.calls[0]![1]).not.toHaveProperty('userStylesheetsUpdatedAt');
  });

  test('applying CSS outside a book leaves the global settings without a clock', () => {
    render(<MiscPanel bookKey='' onRegisterReset={() => {}} />);
    applyContentCSS('img { display: none; }');

    // A clock in the global settings would be inherited by every book that
    // has none of its own.
    expect(h.globalViewSettings).not.toHaveProperty('userStylesheetsUpdatedAt');
  });
});
