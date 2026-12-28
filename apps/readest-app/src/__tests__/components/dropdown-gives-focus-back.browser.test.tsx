/**
 * A menu used from the keyboard gives focus back to its button. The item that was
 * activated goes away with the menu, so focus fell to the page: a dialog the item
 * opened, such as Settings from View Options, remembered the vanished item and
 * left focus on the page as it closed. The next Tab then started at the top of
 * the page. Real focus in a real browser, hence a browser test.
 */
import { useState } from 'react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from 'vitest/browser';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (value: string) => value }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {}, appService: {} }) }));
vi.mock('@/store/themeStore', () => {
  const state = {
    systemUIVisible: false,
    statusBarHeight: 0,
    safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
  };
  return { useThemeStore: (pick?: (s: typeof state) => unknown) => (pick ? pick(state) : state) };
});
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
const { default: ModalPortal } = await import('@/components/ModalPortal');
const { DropdownProvider } = await import('@/context/DropdownContext');
await import('@/styles/globals.css');

type Closable = { setIsDropdownOpen?: (open: boolean) => void };
// As ViewMenu does: each item closes the menu, then opens its dialog.
const Options = ({ setIsDropdownOpen, onOpen }: Closable & { onOpen: (what: string) => void }) => (
  <Menu>
    {['Settings', 'Book Details', 'Add Feed', 'Import Novel', 'Edit Crop Area'].map((label) => (
      <MenuItem
        key={label}
        label={label}
        onClick={() => {
          setIsDropdownOpen?.(false);
          onOpen(label);
        }}
      />
    ))}
  </Menu>
);

const Reader = () => {
  const [open, setOpen] = useState('');
  const [isBarShown, setIsBarShown] = useState(true);
  return (
    <DropdownProvider>
      {/* As the header does: it hides as its menu closes, and shows as it takes focus. */}
      <div data-testid='bar' data-shown={isBarShown} onFocus={() => setIsBarShown(true)}>
        <Dropdown
          label='View Options'
          toggleButton={<span>☰</span>}
          onToggle={(isOpen) => setIsBarShown(isOpen)}
        >
          <Options setIsDropdownOpen={() => {}} onOpen={setOpen} />
        </Dropdown>
      </div>
      {/* Some dialogs close, others, such as Settings, are taken away while open. */}
      {open === 'Settings' && (
        <Dialog isOpen title='Settings' onClose={() => setOpen('')}>
          <button type='button'>Font</button>
        </Dialog>
      )}
      <Dialog isOpen={open === 'Book Details'} title='Book Details' onClose={() => setOpen('')}>
        <button type='button'>Edit</button>
      </Dialog>
      <Dialog isOpen={open === 'Add Feed'} title='Add Feed' onClose={() => setOpen('')}>
        {open === 'Add Feed' && <input aria-label='URL' autoFocus />}
      </Dialog>
      {open === 'Import Novel' && (
        <Dialog isOpen title='Import Novel' onClose={() => setOpen('')}>
          <input aria-label='URL' autoFocus />
        </Dialog>
      )}
      {open === 'Edit Crop Area' && (
        <ModalPortal>
          <button type='button' onClick={() => setOpen('')}>
            Cancel
          </button>
        </ModalPortal>
      )}
    </DropdownProvider>
  );
};

const toggle = () => screen.getByRole('button', { name: 'View Options' });
const item = (name: string) => screen.getByRole('menuitem', { name });
// Past the Dialog's own focus on open.
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

describe('a menu used from the keyboard', () => {
  afterEach(cleanup);

  const open = async (name: string) => {
    render(<Reader />);
    await userEvent.tab();
    expect(document.activeElement).toBe(toggle());
    await userEvent.keyboard('{Enter}');
    for (let i = 0; i < 7 && document.activeElement !== item(name); i++) await userEvent.tab();
    expect(document.activeElement).toBe(item(name));
  };

  test('gives focus back to its button on Escape', async () => {
    await open('Settings');
    await userEvent.keyboard('{Escape}');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle());
    expect(screen.getByTestId('bar').dataset['shown']).toBe('true');
  });

  test.each([
    'Settings',
    'Book Details',
    'Add Feed',
    'Import Novel',
  ])('gives it back after %s closes', async (name) => {
    await open(name);
    await userEvent.keyboard('{Enter}');
    await settle();
    expect(document.activeElement?.closest('dialog')).toBeTruthy();
    await userEvent.keyboard('{Escape}');
    expect(document.activeElement).toBe(toggle());
  });

  test('gives it back after a modal layer closes', async () => {
    await open('Edit Crop Area');
    await userEvent.keyboard('{Enter}');
    screen.getByRole('button', { name: 'Cancel' }).focus();
    await userEvent.keyboard('{Enter}');
    expect(document.activeElement).toBe(toggle());
  });
});

// With focus on the button, Space would open the menu again and not turn the page.
test.each([
  'Settings',
  'Edit Crop Area',
])('a menu used with the mouse leaves focus to the page after %s', async (name) => {
  render(<Reader />);
  await userEvent.click(toggle());
  await userEvent.click(item(name));
  await settle();
  const close = name === 'Settings' ? 'Close' : 'Cancel';
  await userEvent.click(screen.getAllByRole('button', { name: close })[0]!);
  expect(document.activeElement).toBe(document.body);
  cleanup();
});
