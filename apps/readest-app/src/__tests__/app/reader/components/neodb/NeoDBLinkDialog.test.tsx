// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import NeoDBLinkDialog from '@/app/reader/components/neodb/NeoDBLinkDialog';
import type { NeoDBBookLink } from '@/types/book';

const SERVER = 'https://neodb.social';
const LINK: NeoDBBookLink = { server: SERVER, uuid: 'pp-uuid', title: 'Pride and Prejudice' };

const h = vi.hoisted(() => ({
  config: { updatedAt: 1, neodb: undefined } as { updatedAt: number; neodb?: NeoDBBookLink },
  setConfig: vi.fn(),
  saveConfig: vi.fn(async () => {}),
  recordChoice: vi.fn(),
}));

vi.mock('@/components/Dialog', () => ({
  default: ({ title, children }: { title: string; children: ReactNode }) => (
    <div role='dialog' aria-label={title}>
      {children}
    </div>
  ),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (value: string) => value,
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {} }) }));
vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: (selector: (state: unknown) => unknown) =>
    selector({
      getConfig: () => h.config,
      getBookData: () => ({ book: { hash: 'h', title: 'Pride and Prejudice' } }),
      setConfig: h.setConfig,
      saveConfig: h.saveConfig,
    }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: { neodb: { server: 'https://neodb.social' } } }),
}));
vi.mock('@/services/neodb', () => ({
  NeoDBClient: class {
    async searchBooks() {
      return [
        {
          uuid: 'pp-uuid',
          title: 'Pride and Prejudice',
          author: 'Jane Austen',
          edition: 'Penguin · 2003',
          coverUrl: null,
          isbn: null,
        },
      ];
    }
  },
}));
vi.mock('@/utils/event', () => ({ eventDispatcher: { dispatch: vi.fn() } }));
vi.mock('@/app/reader/hooks/useNeoDBSync', () => ({ recordNeoDBLinkChoice: h.recordChoice }));

beforeEach(() => {
  h.recordChoice.mockReset();
  h.setConfig.mockReset();
  h.saveConfig.mockReset();
  h.saveConfig.mockResolvedValue(undefined);
  h.config = { updatedAt: 1, neodb: LINK };
});
afterEach(() => cleanup());

const candidate = async () =>
  (await screen.findAllByRole('button', { pressed: true })).find((b) =>
    b.textContent?.includes('Jane Austen'),
  )!;

test('picking the linked book again keeps the notes a sync recorded while the dialog was open', async () => {
  render(<NeoDBLinkDialog bookKey='h-1' onClose={() => {}} />);
  const button = await candidate();

  // A notes sync finishes while the dialog is open; the dialog doesn't re-render.
  h.config = { ...h.config, neodb: { ...LINK, notes: { a: 'n1' } } };
  await act(async () => fireEvent.click(button));

  const kept = { ...LINK, notes: { a: 'n1' } };
  expect(h.setConfig).toHaveBeenCalledWith('h-1', { neodb: kept });
  expect(h.saveConfig).toHaveBeenCalledWith(
    {},
    'h-1',
    expect.objectContaining({ neodb: kept }),
    expect.anything(),
  );
});

test('puts the link in the book config before saving it, so a sync ending meanwhile sees it', async () => {
  let saved!: () => void;
  h.saveConfig.mockImplementationOnce(() => new Promise<void>((resolve) => (saved = resolve)));
  render(<NeoDBLinkDialog bookKey='h-1' onClose={() => {}} />);
  const button = await candidate();

  await act(async () => fireEvent.click(button));
  expect(h.setConfig).toHaveBeenCalledWith('h-1', { neodb: expect.objectContaining(LINK) });
  // Recorded as the reader's choice, so a sync already running keeps off it.
  expect(h.recordChoice).toHaveBeenCalledWith('h-1');

  await act(async () => saved());
});
