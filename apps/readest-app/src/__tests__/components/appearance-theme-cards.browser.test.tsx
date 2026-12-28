import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';

import AppearancePanel from '@/app/reader/components/AppearancePanel';
import { useSettingsStore } from '@/store/settingsStore';
import type { SystemSettings } from '@/types/settings';
import '@/styles/globals.css';

const { storeHook, theme } = vi.hoisted(() => ({
  storeHook:
    <T extends object>(state: () => T) =>
    (select?: (s: T) => unknown) =>
      select ? select(state()) : state(),
  theme: { themeMode: 'light', themeColor: 'default', isDarkMode: false },
}));

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {}, appService: null }) }));
vi.mock('@/helpers/settings', () => ({ saveViewSettings: vi.fn() }));
vi.mock('@/store/themeStore', () => ({ useThemeStore: storeHook(() => theme) }));
vi.mock('@/store/customFontStore', () => ({
  useCustomFontStore: storeHook(() => ({ getFontFamilies: () => [] })),
}));
vi.mock('@/store/bookDataStore', () => ({ useBookData: () => ({ isFixedLayout: true }) }));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: storeHook(() => ({
    viewStates: {},
    getView: () => null,
    getViewSettings: () => ({}),
  })),
}));

const openPanel = async (width: number, themeColor = 'default') => {
  theme.themeColor = themeColor;
  await page.viewport(width, 800);
  render(<AppearancePanel bookKey='book-1' onClose={vi.fn()} />);
  return within(screen.getByRole('radiogroup', { name: 'Theme Color' }))
    .getAllByRole('radio')
    .map((radio) => ({ radio, card: radio.closest('label')!.getBoundingClientRect() }));
};

beforeEach(() => {
  document.body.style.margin = '0';
  useSettingsStore.setState({
    settings: { globalReadSettings: { customThemes: [] } } as unknown as SystemSettings,
  });
});

afterEach(async () => {
  cleanup();
  document.body.style.margin = '';
  await page.viewport(1920, 1080);
});

describe('theme cards in the Appearance sheet (#5296)', () => {
  // Five whole cards filled a 414px iPhone, and nothing told of the other six.
  it.each([
    320, 360, 375, 390, 393, 402, 412, 414, 430, 440,
  ])('cuts a card at the edge of a %ipx phone, so the row is seen to scroll', async (width) => {
    const cut = (await openPanel(width)).find(({ card }) => card.right > width)!.card;
    const shown = (width - cut.left) / cut.width;
    expect(shown).toBeGreaterThan(0.2);
    expect(shown).toBeLessThan(0.8);
  });

  // iOS 18 keeps a radio at 16px between its insets, and scrolled to that corner.
  // Neither Chromium nor the current WebKit does, so only a device shows it fail.
  it('covers the card with its radio, and opens with the selected card in the middle', async () => {
    const cards = await openPanel(414, 'nord');
    for (const { radio, card } of cards) {
      expect(radio.getBoundingClientRect().width).toBeGreaterThan(card.width - 5);
      expect(radio.getBoundingClientRect().height).toBeGreaterThan(card.height - 5);
    }
    const selected = cards.find(({ radio }) => (radio as HTMLInputElement).checked)!.card;
    expect(Math.abs((selected.left + selected.right) / 2 - 207)).toBeLessThan(2);
  });
});
