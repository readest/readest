/**
 * The /link page in the app on a phone: Back and the title share one bar, and
 * the arrow is drawn on the margin the page's content starts at. The arrow sat
 * alone above the title, 15px in from the text's edge.
 *
 * Needs real layout and real Tailwind, so it runs as a browser test.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { page } from 'vitest/browser';

import '@/styles/globals.css';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams('code=RQGF-WDCF'),
}));
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ user: { email: 'reader@example.com' } }),
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { hasWindowBar: false, hasTrafficLight: false } }),
}));
vi.mock('@/hooks/useAppUrlIngress', () => ({ useAppUrlIngress: vi.fn() }));
vi.mock('@/hooks/useOpenDeviceLink', () => ({ useOpenDeviceLink: vi.fn() }));
vi.mock('@/hooks/useTheme', () => ({ useTheme: vi.fn() }));
const translations = vi.hoisted(() => ({}) as Record<string, string>);
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => translations[key] ?? key,
}));
vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => true,
  getAPIBaseUrl: () => 'https://web.readest.com/api',
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ safeAreaInsets: { top: 44, right: 0, bottom: 34, left: 0 } }),
}));
vi.mock('@/store/trafficLightStore', () => ({
  useTrafficLightStore: () => ({ isTrafficLightVisible: false }),
}));
vi.mock('@/utils/fetch', () => ({ fetchWithAuth: vi.fn() }));
vi.mock('@/utils/nav', () => ({ navigateToLibrary: vi.fn(), navigateToLogin: vi.fn() }));
vi.mock('@/components/WindowButtons', () => ({ default: () => null }));

import LinkDevice from '@/app/link/LinkDevice';

const renderPage = () =>
  render(
    <>
      {/* Providers.tsx draws icons at 25px on phones. */}
      <style>{'svg { width: 25px; height: 25px; }'}</style>
      <LinkDevice />
    </>,
  );

const centerY = (el: Element) => {
  const r = el.getBoundingClientRect();
  return r.top + r.height / 2;
};

/** The arrow as drawn: its paths, not the svg box or the button around them. */
const drawnArrow = () => {
  const paths = [...screen.getByLabelText('Go Back').querySelectorAll('svg > *')];
  const rects = paths.map((path) => path.getBoundingClientRect());
  return {
    left: Math.min(...rects.map((r) => r.left)),
    right: Math.max(...rects.map((r) => r.right)),
  };
};

beforeEach(async () => {
  await page.viewport(414, 896);
});

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('dir');
  delete translations['Link a Reader'];
});

describe('link page layout', () => {
  it('puts the title in line with the Back arrow, centred on the page', () => {
    renderPage();
    const title = screen.getByRole('heading', { name: 'Link a Reader' });
    expect(Math.abs(centerY(title) - centerY(screen.getByLabelText('Go Back')))).toBeLessThan(1);
    const { left, right } = title.getBoundingClientRect();
    expect((left + right) / 2).toBeCloseTo(207, 0);
  });

  it('draws the Back arrow on the margin the content starts at', () => {
    renderPage();
    const field = screen.getByLabelText('Code').getBoundingClientRect();
    expect(Math.abs(drawnArrow().left - field.left)).toBeLessThan(2);
  });

  it('draws the Back arrow on the content margin in a right-to-left language', () => {
    document.documentElement.dir = 'rtl';
    renderPage();
    const field = screen.getByLabelText('Code').getBoundingClientRect();
    expect(Math.abs(drawnArrow().right - field.right)).toBeLessThan(2);
  });

  // The longest translation, Russian, lost its last letters at 360px.
  it.each([320, 360])('shows a long title whole at %ipx', async (width) => {
    await page.viewport(width, 740);
    translations['Link a Reader'] = 'Привязать устройство для чтения';
    renderPage();
    const title = screen.getByRole('heading');
    expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth);
    expect(title.scrollHeight).toBeLessThanOrEqual(title.clientHeight);
    const back = screen.getByLabelText('Go Back').getBoundingClientRect();
    expect(title.getBoundingClientRect().left).toBeGreaterThanOrEqual(back.right);
    expect(Math.abs(centerY(title) - centerY(screen.getByLabelText('Go Back')))).toBeLessThan(1);
  });

  // A phone held sideways, or with its keyboard up.
  it('scrolls the content below the bar, not behind it', async () => {
    await page.viewport(667, 200);
    renderPage();
    const submit = screen.getByRole('button', { name: 'Link Reader' });
    submit.scrollIntoView({ block: 'end' });
    const title = screen.getByRole('heading', { name: 'Link a Reader' });
    const r = title.getBoundingClientRect();
    expect(r.top).toBeGreaterThanOrEqual(44);
    const behind = document
      .elementsFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      .filter((el) => el.matches('p, input, form'));
    expect(behind).toEqual([]);
  });
});
