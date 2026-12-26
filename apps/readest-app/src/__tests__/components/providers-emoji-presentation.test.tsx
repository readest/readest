import { render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import Providers from '@/components/Providers';
import { getOSPlatform } from '@/utils/misc';

vi.mock('@/utils/misc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/misc')>()),
  getOSPlatform: vi.fn(() => 'linux' as const),
}));

vi.mock('@/i18n/i18n', () => ({ default: { on: vi.fn(), off: vi.fn() } }));

// Without an appService, Providers skips settings loading and renders nothing.
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: null }),
}));

afterEach(() => {
  document.documentElement.style.removeProperty('font-variant-emoji');
});

// Linux fonts such as DejaVu Sans carry black-and-white glyphs for emoji like
// 😭, and Chromium drew them in the app UI (a note's text) in place of the
// color emoji font (#8690).
it('renders default-emoji characters with Unicode presentation on Linux', () => {
  vi.mocked(getOSPlatform).mockReturnValue('linux');
  render(<Providers>{null}</Providers>);
  expect(document.documentElement.style.getPropertyValue('font-variant-emoji')).toBe('unicode');
});

it('leaves emoji presentation alone on other platforms', () => {
  for (const platform of ['macos', 'windows', 'ios', 'android'] as const) {
    vi.mocked(getOSPlatform).mockReturnValue(platform);
    const { unmount } = render(<Providers>{null}</Providers>);
    expect(document.documentElement.style.getPropertyValue('font-variant-emoji')).toBe('');
    unmount();
  }
});
