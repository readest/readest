/**
 * On a phone, Settings opens as a sheet snapped to 70% of the screen. Like every
 * other short sheet, it shows no back chevron there: the drag handle and the
 * backdrop close it. Dragged up to full height it gets the chevron at the start,
 * as every full-height sheet does (#8643).
 *
 * Needs real layout and the real stylesheet, so it runs as a browser test.
 */

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/react';
import { page } from 'vitest/browser';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (value: string) => value,
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { isMobile: true, hasSafeAreaInset: false } }),
}));
vi.mock('@/store/deviceStore', () => ({
  useDeviceControlStore: () => ({
    acquireBackKeyInterception: vi.fn(),
    releaseBackKeyInterception: vi.fn(),
  }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    setFontPanelView: vi.fn(),
    setSettingsDialogOpen: vi.fn(),
    setActiveSettingsItemId: vi.fn(),
    setRequestedPanel: vi.fn(),
  }),
}));
vi.mock('@tauri-apps/plugin-haptics', () => ({ impactFeedback: vi.fn() }));
vi.mock('@/components/command-palette', () => ({ useCommandPalette: () => ({ open: vi.fn() }) }));
vi.mock('@/components/Dropdown', () => ({ default: () => null }));
vi.mock('@/components/settings/DialogMenu', () => ({ default: () => null }));
vi.mock('@/components/settings/FontPanel', () => ({ default: () => <p>Font panel</p> }));
vi.mock('@/components/settings/LayoutPanel', () => ({ default: () => null }));
vi.mock('@/components/settings/ThemePanel', () => ({ default: () => null }));
vi.mock('@/components/settings/ControlPanel', () => ({ default: () => null }));
vi.mock('@/components/settings/TTSPanel', () => ({ default: () => null }));
vi.mock('@/components/settings/LangPanel', () => ({ default: () => null }));
vi.mock('@/components/settings/AIPanel', () => ({ default: () => null }));
vi.mock('@/components/settings/IntegrationsPanel', () => ({ default: () => null }));
vi.mock('@/components/settings/MiscPanel', () => ({ default: () => null }));

const { default: SettingsDialog } = await import('@/components/settings/SettingsDialog');
await import('@/styles/globals.css');

const box = () => document.querySelector('.modal-box') as HTMLElement;
const backChevron = () =>
  document.querySelector('.dialog-header button[aria-label="Back"]') as HTMLElement;

describe('Settings on a phone', () => {
  beforeEach(async () => {
    await page.viewport(390, 844);
  });

  afterEach(() => {
    cleanup();
  });

  it('shows no back chevron while the sheet rests short', async () => {
    render(<SettingsDialog bookKey='' />);
    await expect.poll(() => box().getBoundingClientRect().top).toBeGreaterThan(200);
    expect(backChevron()).toBeTruthy();
    expect(getComputedStyle(backChevron()).display).toBe('none');
  });

  it('shows the back chevron once the sheet is dragged to full height', async () => {
    render(<SettingsDialog bookKey='' />);
    await expect.poll(() => box().getBoundingClientRect().top).toBeGreaterThan(200);
    const handle = document.querySelector('.drag-handle') as HTMLElement;
    const y = handle.getBoundingClientRect().top + 4;
    fireEvent.mouseDown(handle, { clientY: y });
    fireEvent.mouseMove(window, { clientY: 10 });
    fireEvent.mouseUp(window, { clientY: 10 });

    await expect.poll(() => box().style.height).toBe('100%');
    await expect.poll(() => getComputedStyle(backChevron()).display).not.toBe('none');
  });

  it('hides the chevron again when the system cancels a drag that reached the top', async () => {
    // An edge-swipe or the notification shade can take the touch away after the
    // sheet was pulled near the top; the sheet goes back to 70% and must drop
    // the chevron it showed on the way up.
    render(<SettingsDialog bookKey='' />);
    await expect.poll(() => box().getBoundingClientRect().top).toBeGreaterThan(200);
    const handle = document.querySelector('.drag-handle') as HTMLElement;
    const y = handle.getBoundingClientRect().top + 4;
    const touchEvent = (type: string, clientY: number) => {
      const event = new Event(type, { bubbles: true });
      const touch = { clientX: 100, clientY };
      Object.assign(event, { touches: [touch], changedTouches: [touch] });
      return event;
    };
    handle.dispatchEvent(touchEvent('touchstart', y));
    window.dispatchEvent(touchEvent('touchmove', 10));
    await expect.poll(() => getComputedStyle(backChevron()).display).not.toBe('none');
    window.dispatchEvent(touchEvent('touchcancel', 10));

    await expect.poll(() => box().style.height).toBe('70%');
    await expect.poll(() => getComputedStyle(backChevron()).display).toBe('none');
  });
});
