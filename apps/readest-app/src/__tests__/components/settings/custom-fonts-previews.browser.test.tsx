// A font is asked for once its text is laid out, which jsdom doesn't do.
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '@/styles/globals.css';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (value: string) => value }));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (size: number) => size }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null, envConfig: {} }) }));
vi.mock('@/hooks/useFileSelector', () => ({ useFileSelector: () => ({ selectFiles: vi.fn() }) }));

import CustomFonts from '@/components/settings/CustomFonts';
import { getFontNameFamily } from '@/hooks/useFontPreviews';
import { useCustomFontStore } from '@/store/customFontStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { SystemSettings } from '@/types/settings';

const names = Array.from({ length: 100 }, (_, i) => `Many ${String(i).padStart(3, '0')}`);
const getAsked = () =>
  Array.from(document.fonts).filter(
    ({ family, status }) => family.includes('preview Many') && status !== 'unloaded',
  ).length;

afterEach(cleanup);

it('asks for the previews of the fonts in view only', async () => {
  const style = document.createElement('style');
  style.textContent = names
    .map((name) => {
      const [family] = getFontNameFamily(name, 'serif').split(',');
      return `@font-face { font-family: ${family}; src: url("data:font/ttf;base64,AAAA") }`;
    })
    .join('');
  document.head.append(style);
  useSettingsStore.setState({
    settings: {
      customFonts: [],
      globalViewSettings: { defaultFont: 'Serif', serifFont: 'Bitter' },
    } as unknown as SystemSettings,
  });
  useCustomFontStore.setState({
    fonts: names.map((name) => ({ id: name, name, family: name, path: `${name}.ttf` })),
  });
  render(
    <div style={{ height: 400, width: 400, overflowY: 'auto' }}>
      <CustomFonts bookKey='' onBack={() => {}} />
    </div>,
  );
  await vi.waitFor(() => expect(getAsked()).toBeGreaterThan(0));
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(getAsked()).toBeLessThan(names.length);

  screen.getByText(names.at(-1)!).scrollIntoView();
  const last = Array.from(document.fonts).find(({ family }) => family.includes(names.at(-1)!))!;
  await vi.waitFor(() => expect(last.status).not.toBe('unloaded'));
  style.remove();
});
