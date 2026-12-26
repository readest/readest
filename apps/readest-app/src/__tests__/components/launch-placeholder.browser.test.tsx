/**
 * An e-ink Android launch shows native loading dots behind the page (#9654), so
 * the page's surfaces are see-through until its first screen is up. Only then:
 * E-ink mode is a setting on every platform, and a reader window on Windows is
 * itself transparent, so the desktop would show through it.
 *
 * Needs the real stylesheet, so it runs as a browser test.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

import '@/styles/globals.css';

vi.mock('next/navigation', () => ({ useRouter: () => ({ back: vi.fn() }) }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { appPlatform: 'tauri' } }),
}));
vi.mock('@/hooks/useTheme', () => ({ useTheme: () => ({}) }));
vi.mock('@/hooks/useLibrary', () => ({ useLibrary: () => ({ libraryLoaded: false }) }));
vi.mock('@/hooks/useScreenWakeLock', () => ({ useScreenWakeLock: vi.fn() }));
vi.mock('@/hooks/useTransferQueue', () => ({ useTransferManager: vi.fn() }));
vi.mock('@/hooks/useReplicaPull', () => ({ useReplicaPull: vi.fn() }));
vi.mock('@/app/reader/hooks/useScreenBrightness', () => ({ useScreenBrightness: vi.fn() }));
vi.mock('@/app/reader/components/ReaderContent', () => ({ default: () => null }));

const { default: Reader } = await import('@/app/reader/components/Reader');

const root = document.documentElement;
const CLEAR = 'rgba(0, 0, 0, 0)';
const background = (el: Element) => getComputedStyle(el).backgroundColor;

afterEach(() => {
  cleanup();
  for (const name of ['data-eink', 'data-launching', 'data-navigation-bar', 'style']) {
    root.removeAttribute(name);
  }
});

describe('the page over the native loading dots', () => {
  it.each(['true', 'false'])('loads a book on a solid page outside a launch (eink=%s)', (eink) => {
    root.setAttribute('data-eink', eink);
    const { container } = render(<Reader />);
    expect(background(container.firstElementChild!)).not.toBe(CLEAR);
  });

  // The device's E-ink mode can be off while its launch still shows the dots.
  it.each(['true', 'false'])('lets the dots through during a launch (eink=%s)', (eink) => {
    root.setAttribute('data-eink', eink);
    root.setAttribute('data-launching', '');
    const { container } = render(<Reader />);
    expect(background(container.firstElementChild!)).toBe(CLEAR);
  });

  it('paints the strip under the navigation buttons only after the launch', () => {
    root.style.setProperty('--navigation-bar-color', 'rgb(1, 2, 3)');
    root.setAttribute('data-navigation-bar', 'beside');
    root.setAttribute('data-launching', '');
    expect(background(root)).toBe(CLEAR);
    root.removeAttribute('data-launching');
    expect(background(root)).toBe('rgb(1, 2, 3)');
  });
});
