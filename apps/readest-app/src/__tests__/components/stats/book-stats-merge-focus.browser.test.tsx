/**
 * The Merge Statistics dialog sits in a ModalPortal, whose focus the dialogs
 * beneath leave to it. Tab must stay inside it and closing it must give focus
 * back to what opened it: real Tab presses in a real browser, hence a browser test.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from 'vitest/browser';
import { useState } from 'react';
import type { StatisticsDb } from '@/services/statistics/statisticsDb';
import type { BookStats } from '@/types/statistics';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (value: string) => value }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {}, appService: {} }) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/services/sync/syncCategories', () => ({ isSyncCategoryEnabled: () => false }));
vi.mock('@/store/deviceStore', () => ({
  useDeviceControlStore: () => ({
    acquireBackKeyInterception: vi.fn(),
    releaseBackKeyInterception: vi.fn(),
  }),
}));

const { default: BookStatsMergeDialog } = await import('@/components/stats/BookStatsMergeDialog');
await import('@/styles/globals.css');

const entry = (md5: string, title: string): BookStats => ({
  md5,
  title,
  authors: 'Author',
  seconds: 600,
  pages: 12,
  lastRead: 1_780_000_000,
});

const Harness = () => {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <button type='button' onClick={() => setOpen(true)}>
        Open
      </button>
      {open && (
        <BookStatsMergeDialog
          db={{} as StatisticsDb}
          books={[entry('old', 'Dune'), entry('emma', 'Emma')]}
          keep={{ book: { bookMd5: 'new', title: 'Dune', authors: 'Author' }, stats: null }}
          onClose={close}
          onDone={close}
        />
      )}
    </>
  );
};

describe('Merge Statistics dialog focus', () => {
  afterEach(() => cleanup());

  it('keeps Tab inside the dialog and gives focus back on close', async () => {
    render(<Harness />);
    const open = screen.getByRole('button', { name: 'Open' });
    await userEvent.click(open);
    const dialog = screen.getByRole('dialog', { name: 'Merge Statistics' });
    expect(dialog.contains(document.activeElement)).toBe(true);

    const [dune, emma] = within(dialog).getAllByRole('checkbox');
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
    // Merge waits for a checked entry, so Cancel is the last stop
    await userEvent.keyboard('{Tab}');
    expect(document.activeElement).toBe(dune);
    await userEvent.keyboard('{Tab}');
    expect(document.activeElement).toBe(emma);
    await userEvent.keyboard('{Tab}');
    expect(document.activeElement).toBe(cancel);
    await userEvent.keyboard('{Tab}');
    expect(document.activeElement).toBe(dune);
    await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
    expect(document.activeElement).toBe(cancel);

    await userEvent.click(cancel);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(open);
  });
});
