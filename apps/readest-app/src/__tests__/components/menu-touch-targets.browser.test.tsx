import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import Menu from '@/components/Menu';
import MenuItem from '@/components/MenuItem';
import { useSettingsStore } from '@/store/settingsStore';
import '@/styles/globals.css';

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: null }) }));

const initialSettings = useSettingsStore.getState().settings;

afterEach(() => {
  cleanup();
  useSettingsStore.getState().setSettings(initialSettings);
});

test('enlarges menu rows when larger touch targets are enabled', () => {
  render(
    <>
      <Menu>
        <MenuItem label='Settings' />
        <MenuItem label='Advanced'>
          <span>Advanced options</span>
        </MenuItem>
      </Menu>
      <div>
        <MenuItem label='Delete Book' />
      </div>
    </>,
  );
  const rows = [
    screen.getByRole('menuitem', { name: 'Settings' }),
    screen.getByRole('menuitem', { name: 'Delete Book' }),
    screen.getByRole('button', { name: 'Advanced' }),
  ];
  const initialHeights = rows.map((row) => row.getBoundingClientRect().height);
  act(() => {
    useSettingsStore.getState().setSettings({ ...initialSettings, largeMenuTouchTargets: true });
  });
  rows.forEach((row, index) => {
    const height = row.getBoundingClientRect().height;
    expect(height).toBeGreaterThanOrEqual(48);
    expect(height).toBeGreaterThan(initialHeights[index]!);
  });
});
