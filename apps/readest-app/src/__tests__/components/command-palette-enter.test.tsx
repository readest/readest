// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const { translate, ran } = vi.hoisted(() => ({ translate: (s: string) => s, ran: vi.fn() }));
vi.mock('@/services/commandRegistry', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/commandRegistry')>()),
  trackCommandUsage: ran,
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => translate }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: null }),
}));
vi.mock('@/hooks/useShortcuts', () => ({ default: () => {} }));

import CommandPalette from '@/components/command-palette/CommandPalette';
import {
  CommandPaletteProvider,
  useCommandPalette,
} from '@/components/command-palette/CommandPaletteProvider';

let palette: ReturnType<typeof useCommandPalette>;
const Probe = () => {
  palette = useCommandPalette();
  return null;
};

const search = (query: string) => {
  render(
    <CommandPaletteProvider>
      <Probe />
      <CommandPalette />
    </CommandPaletteProvider>,
  );
  act(() => palette.open());
  act(() => palette.setQuery(query));
};
const press = (key: string) => fireEvent.keyDown(screen.getByRole('textbox'), { key });
const selectedRows = () =>
  screen
    .getAllByRole('option')
    .flatMap((row, index) => (row.getAttribute('aria-selected') === 'true' ? [index] : []));

afterEach(() => {
  cleanup();
  ran.mockClear();
});

describe('command palette', () => {
  // The action is the second best match, and is shown below the settings.
  test.each([
    [0, 'settings.color.invertImageInDarkMode'],
    [1, 'settings.control.disablePullDownToBookmark'],
    [2, 'settings.color.transparentImageBackground'],
    [3, 'action.toggleTheme'],
  ])('Enter runs the only highlighted row after %i presses of ↓', (row, id) => {
    search('dark mode');
    for (let i = 0; i < row; i++) press('ArrowDown');
    expect(selectedRows()).toEqual([row]);
    press('Enter');
    expect(ran.mock.calls).toEqual([[id]]);

    search('dark mode');
    fireEvent.click(screen.getAllByRole('option')[row]!);
    expect(ran.mock.calls).toEqual([[id], [id]]);
  });

  test('starts on the best match, also when that is an action', () => {
    search('about');
    expect(selectedRows()).toEqual([0]);
    press('Enter');
    expect(ran).toHaveBeenLastCalledWith('action.about');
  });
});
