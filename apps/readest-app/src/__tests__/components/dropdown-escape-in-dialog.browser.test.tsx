/**
 * Escape closes an open dropdown menu inside a Dialog, not the Dialog. Dialog
 * closes on Escape from a listener on its box and stops the key there, so the
 * toggle's own handler never ran: with focus on the toggle, or on the Dialog
 * (where a click in WebKit leaves it), Escape closed the whole Dialog, such as
 * the Read Aloud sheet. A menu without onCancel, like Settings' menu, ignored
 * Escape on its items. Real keys in the real Dialog, hence a browser test.
 */
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from 'vitest/browser';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (value: string) => value }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {}, appService: {} }) }));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({
    systemUIVisible: false,
    statusBarHeight: 0,
    safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
  }),
}));
vi.mock('@/store/deviceStore', () => ({
  useDeviceControlStore: () => ({
    acquireBackKeyInterception: vi.fn(),
    releaseBackKeyInterception: vi.fn(),
  }),
}));
vi.mock('@tauri-apps/plugin-haptics', () => ({ impactFeedback: vi.fn() }));

const { default: Dialog } = await import('@/components/Dialog');
const { default: Dropdown } = await import('@/components/Dropdown');
const { default: Menu } = await import('@/components/Menu');
const { default: MenuItem } = await import('@/components/MenuItem');
const { DropdownProvider } = await import('@/context/DropdownContext');
const { default: SettingsSelect } = await import('@/components/settings/primitives/SettingsSelect');
await import('@/styles/globals.css');

const toggle = () => screen.getByRole('button', { name: 'More actions' });

describe('Escape on a dropdown menu inside a Dialog', () => {
  afterEach(() => {
    cleanup();
  });

  test.each([
    ['the toggle', () => toggle().focus()],
    ['a menu item', () => screen.getByRole('menuitem', { name: 'Download all' }).focus()],
    ['the Dialog', () => document.querySelector<HTMLElement>('dialog')!.focus()],
  ])('with focus on %s, closes the menu and leaves the Dialog open', async (_, focus) => {
    const onClose = vi.fn();
    render(
      <DropdownProvider>
        <Dialog isOpen title='Read Aloud' onClose={onClose}>
          <Dropdown label='More actions' toggleButton={<span>⋮</span>}>
            <Menu>
              <MenuItem label='Download all' onClick={() => {}} />
            </Menu>
          </Dropdown>
        </Dialog>
      </DropdownProvider>,
    );
    // Past the Dialog's own focus on open.
    await new Promise((resolve) => setTimeout(resolve, 150));
    await userEvent.click(toggle());
    expect(toggle().getAttribute('aria-expanded')).toBe('true');

    focus();
    await userEvent.keyboard('{Escape}');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(onClose).not.toHaveBeenCalled();

    // With the menu closed, Escape closes the Dialog as before.
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

// The reader's Appearance menu has a font list in it (#5296).
test('Escape in an open list inside a menu closes the list, then the menu', async () => {
  render(
    <DropdownProvider>
      <Dropdown label='More actions' toggleButton={<span>⋮</span>}>
        <Menu className='dropdown-content'>
          <SettingsSelect
            ariaLabel='Font'
            value='Bitter'
            onChange={() => {}}
            options={[
              { value: 'Bitter', label: 'Bitter' },
              { value: 'Roboto', label: 'Roboto' },
            ]}
          />
        </Menu>
      </Dropdown>
    </DropdownProvider>,
  );
  await userEvent.click(toggle());
  const select = screen.getByRole('combobox', { name: 'Font' });
  await userEvent.click(select);
  expect(select.matches(':open')).toBe(true);

  await userEvent.keyboard('{Escape}');
  expect(select.matches(':open')).toBe(false);
  expect(toggle().getAttribute('aria-expanded')).toBe('true');

  await userEvent.keyboard('{Escape}');
  expect(toggle().getAttribute('aria-expanded')).toBe('false');
  cleanup();
});
