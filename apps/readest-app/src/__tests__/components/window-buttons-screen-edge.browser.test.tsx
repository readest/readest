/**
 * In a maximized window a pointer pushed into the screen's corner has to be on
 * the close button (#9902). Real headers and real layout: the gap between the
 * buttons and the window's edge is the header's own padding.
 */
import { cleanup, render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import '@/styles/globals.css';

let maximized = false;

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { hasWindowBar: true, hasWindow: true } }),
}));
vi.mock('@/services/environment', () => ({
  isWebAppPlatform: vi.fn(),
  default: {},
  isTauriAppPlatform: () => true,
  needsPointerWindowControls: () => false,
}));
vi.mock('@/utils/window', () => ({
  tauriHandleMinimize: vi.fn(),
  tauriHandleToggleMaximize: vi.fn(),
  tauriHandleClose: vi.fn(),
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (size: number) => size }));
vi.mock('@/hooks/useTrafficLight', () => ({
  useTrafficLight: () => ({ isTrafficLightVisible: false }),
}));
vi.mock('@/store/trafficLightStore', () => ({
  useTrafficLightStore: () => ({ isTrafficLightVisible: false }),
}));
vi.mock('@/store/settingsStore', () => ({ useSettingsStore: () => ({ settings: {} }) }));
vi.mock('@/app/opds/utils/opdsClose', () => ({ closeOPDSBrowser: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@tauri-apps/api/window', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getCurrentWindow: () => ({
    isMaximized: async () => maximized,
    isFullscreen: async () => false,
    onResized: async () => () => {},
  }),
}));

import { Navigation } from '@/app/opds/components/Navigation';
import PlayerHeader from '@/app/player/components/PlayerHeader';
import ProfileHeader from '@/app/user/components/Header';
import WindowButtons from '@/components/WindowButtons';

// The reader's and the library's headers have this height and padding.
const PlainHeader = ({ showMaximize = true }: { showMaximize?: boolean }) => {
  const headerRef = useRef<HTMLDivElement>(null);
  return (
    <div ref={headerRef} className='flex h-11 w-full items-center justify-end pe-4'>
      <WindowButtons headerRef={headerRef} showMaximize={showMaximize} />
    </div>
  );
};

const noop = () => {};
const HEADERS = {
  'reader and library': <PlainHeader />,
  account: <ProfileHeader onGoBack={noop} title='Account' />,
  'audiobook player': <PlayerHeader title='Title' subtitle='Author' onGoBack={noop} />,
  OPDS: (
    <Navigation
      onGoStart={noop}
      onSearch={noop}
      canGoBack={false}
      canGoForward={false}
      hasSearch={false}
    />
  ),
};

const W = 1280;
const buttonAt = (x: number, y: number) =>
  document.elementFromPoint(x, y)?.closest('button')?.id ?? null;
const middleOf = (id: string) => {
  const { left, width } = document.getElementById(id)!.getBoundingClientRect();
  return left + width / 2;
};

const show = async (header: React.ReactNode, dir: 'ltr' | 'rtl') => {
  document.documentElement.dir = dir;
  render(<div className='h-screen w-full overflow-y-auto'>{header}</div>);
  await new Promise((resolve) => setTimeout(resolve, 50));
};

beforeEach(async () => {
  await page.viewport(W, 720);
  document.body.style.margin = '0';
});

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('dir');
});

describe.each(Object.entries(HEADERS))('%s header', (_name, header) => {
  test.each([
    ['ltr', W - 1],
    ['rtl', 0],
  ] as const)('maximized, the buttons reach the edge of the screen (%s)', async (dir, corner) => {
    maximized = true;
    await show(header, dir);
    const close = document.getElementById('titlebar-close')!.getBoundingClientRect();
    expect(buttonAt(corner, 0)).toBe('titlebar-close');
    expect(buttonAt(corner, close.top + close.height / 2)).toBe('titlebar-close');
    for (const id of ['titlebar-minimize', 'titlebar-maximize', 'titlebar-close']) {
      expect(buttonAt(middleOf(id), 0)).toBe(id);
    }
    // Reaching further would make the page scroll sideways.
    const scroller = document.querySelector('.overflow-y-auto')!;
    expect(scroller.scrollWidth).toBe(scroller.clientWidth);
  });

  test('maximized on a narrow screen, the corner is on close', async () => {
    maximized = true;
    await page.viewport(600, 720);
    await show(header, 'ltr');
    expect(buttonAt(599, 0)).toBe('titlebar-close');
  });

  test('not maximized, the edge is left for resizing the window', async () => {
    maximized = false;
    await show(header, 'ltr');
    expect(buttonAt(middleOf('titlebar-close'), 0)).toBeNull();
    expect(buttonAt(W - 1, 0)).toBeNull();
  });
});

test('close keeps its size once a second book hides the maximize button', async () => {
  maximized = true;
  const { rerender } = render(<PlainHeader />);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(buttonAt(W - 1, 0)).toBe('titlebar-close');
  rerender(<PlainHeader showMaximize={false} />);
  expect(buttonAt(W - 1, 0)).toBeNull();
});
