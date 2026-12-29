// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';

import {
  DEFAULT_BOOK_FONT,
  DEFAULT_BOOK_LAYOUT,
  DEFAULT_BOOK_STYLE,
  DEFAULT_VIEW_CONFIG,
} from '@/services/constants';
import type { ViewSettings } from '@/types/book';

const defaults = {
  ...DEFAULT_BOOK_FONT,
  ...DEFAULT_BOOK_LAYOUT,
  ...DEFAULT_BOOK_STYLE,
  ...DEFAULT_VIEW_CONFIG,
} as ViewSettings;
let viewSettings: ViewSettings;
const saveViewSettings = vi.hoisted(() => vi.fn(() => Promise.resolve()));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { isMobileApp: false } }),
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/hooks/useResetSettings', () => ({ useResetViewSettings: () => vi.fn() }));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => null,
    getViewSettings: () => viewSettings,
    getGridInsets: () => null,
    setViewSettings: vi.fn(),
    recreateViewer: vi.fn(),
  }),
}));
vi.mock('@/store/bookDataStore', () => ({ useBookDataStore: () => ({ getBookData: () => null }) }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: { globalViewSettings: viewSettings } }),
}));
vi.mock('@/helpers/settings', () => ({ saveViewSettings }));

import LayoutPanel from '@/components/settings/LayoutPanel';

const renderPanel = (vertical: boolean, lang: string) => {
  localStorage.setItem('i18nextLng', lang);
  viewSettings = { ...defaults, vertical };
  return render(<LayoutPanel bookKey='book-1' onRegisterReset={() => {}} />);
};

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  localStorage.removeItem('i18nextLng');
});

// Only there does the footer write Chinese numerals (#10012).
it.each([
  [true, 'zh-CN', true],
  [true, 'zh-TW', true],
  [false, 'zh-CN', false],
  [true, 'ja', false],
])('vertical %s with the app in %s: has the switch %s', (vertical, lang, shown) => {
  const { queryByLabelText } = renderPanel(vertical, lang);
  expect(!!queryByLabelText('Chinese Numerals')).toBe(shown);
});

it('is on until it is turned off', async () => {
  const { getByLabelText } = renderPanel(true, 'zh-CN');
  const toggle = getByLabelText('Chinese Numerals') as HTMLInputElement;
  expect(toggle.checked).toBe(true);
  fireEvent.click(toggle);
  await waitFor(() =>
    expect(saveViewSettings).toHaveBeenLastCalledWith(
      {},
      'book-1',
      'chineseNumerals',
      false,
      false,
      false,
    ),
  );
});
