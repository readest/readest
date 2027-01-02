// @vitest-environment happy-dom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_BOOK_FONT,
  DEFAULT_BOOK_LANGUAGE,
  DEFAULT_BOOK_LAYOUT,
  DEFAULT_BOOK_STYLE,
  DEFAULT_VIEW_CONFIG,
} from '@/services/constants';
import type { ViewSettings } from '@/types/book';

/**
 * With the header off, the top margin counts from the edge of the screen, and 16px put the
 * first lines behind the Dynamic Island (#10249).
 */

const makeSettings = () =>
  ({
    ...DEFAULT_BOOK_FONT,
    ...DEFAULT_BOOK_LAYOUT,
    ...DEFAULT_BOOK_LANGUAGE,
    ...DEFAULT_BOOK_STYLE,
    ...DEFAULT_VIEW_CONFIG,
  }) as ViewSettings;
const state = vi.hoisted(() => ({ viewSettings: {} as ViewSettings, top: 62 }));
const none = { top: 0, right: 0, bottom: 0, left: 0 };

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { isMobileApp: true } }),
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/hooks/useResetSettings', () => ({ useResetViewSettings: () => vi.fn() }));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => null,
    getViewSettings: (key: string) => (key ? state.viewSettings : null),
    getGridInsets: (key: string) => (key ? { ...none, top: state.top } : none),
    setViewSettings: vi.fn(),
    recreateViewer: vi.fn(),
  }),
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: (select: (s: unknown) => unknown) =>
    select({ safeAreaInsets: { ...none, top: state.top } }),
}));
vi.mock('@/store/bookDataStore', () => ({ useBookDataStore: () => ({ getBookData: () => null }) }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: { globalViewSettings: state.viewSettings } }),
}));
vi.mock('@/helpers/settings', () => ({
  saveViewSettings: vi.fn(async (_env, _key, name: keyof ViewSettings, value) => {
    Object.assign(state.viewSettings, { [name]: value });
  }),
}));

import LayoutPanel from '@/components/settings/LayoutPanel';

/** Turn the header off, and return the top margin that leaves. */
const turnHeaderOff = async (bookKey: string) => {
  const { getByRole } = render(<LayoutPanel bookKey={bookKey} onRegisterReset={() => {}} />);
  fireEvent.click(getByRole('checkbox', { name: 'Show Header' }));
  await waitFor(() => expect(state.viewSettings.showHeader).toBe(false));
  return state.viewSettings.compactMarginTopPx;
};

describe('LayoutPanel with the header turned off', () => {
  beforeEach(() => {
    state.viewSettings = makeSettings();
    state.top = 62;
  });
  afterEach(cleanup);

  it.each([
    ['in a book', 'book-1'],
    ['from the library', ''],
  ])('starts the page below the Dynamic Island, %s', async (_where, bookKey) => {
    expect(await turnHeaderOff(bookKey)).toBe(64);
  });

  it('keeps a margin that is larger already', async () => {
    state.viewSettings.compactMarginTopPx = 80;
    expect(await turnHeaderOff('book-1')).toBe(80);
  });

  it('keeps the margin on a screen without one', async () => {
    state.top = 0;
    expect(await turnHeaderOff('book-1')).toBe(16);
  });

  it('keeps the margin of vertical text, which counts from below it', async () => {
    state.viewSettings.vertical = true;
    expect(await turnHeaderOff('book-1')).toBe(16);
  });
});
