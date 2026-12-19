// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// A controller's B sends Back on every platform (#7201), so the Back
// listeners Android uses must also run on desktop and web. Only the native
// back-key interception stays Android's.
const device = vi.hoisted(() => ({
  acquireBackKeyInterception: vi.fn(),
  releaseBackKeyInterception: vi.fn(),
}));

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (value: string) => value }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: { isAndroidApp: false } }),
}));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({
    systemUIVisible: false,
    statusBarHeight: 0,
    safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
  }),
}));
vi.mock('@/store/deviceStore', () => ({ useDeviceControlStore: () => device }));
vi.mock('@tauri-apps/plugin-haptics', () => ({ impactFeedback: vi.fn() }));

import Dialog from '@/components/Dialog';
import Dropdown from '@/components/Dropdown';
import Menu from '@/components/Menu';
import { DropdownProvider } from '@/context/DropdownContext';
import { useKeyDownActions } from '@/hooks/useKeyDownActions';
import { eventDispatcher } from '@/utils/event';

const back = () => {
  let taken = false;
  act(() => {
    taken = eventDispatcher.dispatchSync('native-key-down', { keyName: 'Back' });
  });
  return taken;
};

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(cleanup);

describe('Back outside Android', () => {
  test('cancels a surface using useKeyDownActions', () => {
    const onCancel = vi.fn();
    renderHook(() => useKeyDownActions({ onCancel }));

    expect(back()).toBe(true);
    expect(onCancel).toHaveBeenCalledOnce();
    expect(device.acquireBackKeyInterception).not.toHaveBeenCalled();
  });

  test('closes a dialog', () => {
    const onClose = vi.fn();
    render(
      <Dialog isOpen onClose={onClose} title='Test'>
        <p>Body</p>
      </Dialog>,
    );

    expect(back()).toBe(true);
    expect(onClose).toHaveBeenCalledOnce();
    expect(device.acquireBackKeyInterception).not.toHaveBeenCalled();
  });

  test('closes an open dropdown menu, then the dialog around it', () => {
    const onClose = vi.fn();
    render(
      <DropdownProvider>
        <Dialog isOpen onClose={onClose} title='Test'>
          <Dropdown label='More' toggleButton={<span>More</span>}>
            <Menu>
              <button type='button'>Item</button>
            </Menu>
          </Dropdown>
        </Dialog>
      </DropdownProvider>,
      // Its extra effect run registers the Menu's listener after the Dropdown's.
      { wrapper: StrictMode },
    );
    const toggle = screen.getByLabelText('More');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');

    expect(back()).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(onClose).not.toHaveBeenCalled();

    expect(back()).toBe(true);
    expect(onClose).toHaveBeenCalledOnce();
  });

  test('stops listening once the surface is gone', () => {
    const onCancel = vi.fn();
    const { unmount } = renderHook(() => useKeyDownActions({ onCancel }));
    unmount();

    expect(back()).toBe(false);
    expect(onCancel).not.toHaveBeenCalled();
  });
});
