/**
 * The Settings window's ⋮ menu in an RTL UI. `dropdown-end` sets
 * `inset-inline-end: 0`, which already mirrors under `dir="rtl"`; an older
 * `.ui-rtl` rule flipped it a second time, so in Arabic the menu opened toward
 * the window's outer edge and the dialog clipped about 96px of it.
 */

import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { page } from 'vitest/browser';

import '@/styles/globals.css';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: null }),
}));

import Dropdown from '@/components/Dropdown';
import Menu from '@/components/Menu';
import MenuItem from '@/components/MenuItem';
import { DropdownProvider } from '@/context/DropdownContext';

const setDir = (dir: 'ltr' | 'rtl') => {
  document.documentElement.dir = dir;
  document.documentElement.classList.toggle('ui-rtl', dir === 'rtl');
};

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('dir');
  document.documentElement.classList.remove('ui-rtl');
});

// A Settings-sized window that clips its content, with the ⋮ toggle at the
// header's inline end, as in SettingsDialog.
const openSettingsMenu = (menuClass = 'dialog-menu') => {
  render(
    <DropdownProvider>
      <div
        data-testid='window'
        style={{
          position: 'fixed',
          top: 40,
          left: 340,
          width: 600,
          height: 500,
          overflow: 'hidden',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'flex-end', padding: 12 }}>
          <Dropdown
            label='Settings Menu'
            className='dropdown-bottom dropdown-end'
            buttonClassName='btn btn-ghost h-8 min-h-8 w-8 p-0'
            toggleButton={<span>⋮</span>}
            showTooltip={false}
          >
            <Menu className={`${menuClass} dropdown-content no-triangle z-20 mt-2 shadow-2xl`}>
              <MenuItem label='Apply to All Books' />
              <MenuItem label='Apply to This Book' />
              <MenuItem label='Reset Settings' />
            </Menu>
          </Dropdown>
        </div>
      </div>
    </DropdownProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Settings Menu' }));
  const window = screen.getByTestId('window').getBoundingClientRect();
  const menu = document.querySelector('.dropdown-content')!.getBoundingClientRect();
  const toggle = screen.getByRole('button', { name: 'Settings Menu' }).getBoundingClientRect();
  return { window, menu, toggle };
};

it('opens the ⋮ menu inside the Settings window in RTL', async () => {
  await page.viewport(1280, 800);
  setDir('rtl');
  const { window, menu } = openSettingsMenu();
  expect(menu.left).toBeGreaterThanOrEqual(window.left);
  expect(menu.right).toBeLessThanOrEqual(window.right);
});

it('opens the ⋮ menu inside the Settings window in LTR', async () => {
  await page.viewport(1280, 800);
  setDir('ltr');
  const { window, menu } = openSettingsMenu();
  expect(menu.left).toBeGreaterThanOrEqual(window.left);
  expect(menu.right).toBeLessThanOrEqual(window.right);
});

// The library's ☰ and View menus and the reader's View menu carry these
// classes; an older `.ui-rtl` rule flipped them a second time too, so they
// opened away from their toggle and only the viewport clamp kept them on screen.
it.each(['settings-menu', 'view-menu'])('opens a %s under its toggle in RTL', async (menuClass) => {
  await page.viewport(1280, 800);
  setDir('rtl');
  const { menu, toggle } = openSettingsMenu(menuClass);
  expect(Math.abs(menu.left - toggle.left)).toBeLessThan(2);
});
