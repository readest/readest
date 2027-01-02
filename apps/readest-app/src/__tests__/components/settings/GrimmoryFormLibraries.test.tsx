// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SystemSettings } from '@/types/settings';
import { useSettingsStore } from '@/store/settingsStore';
import { eventDispatcher } from '@/utils/event';

const h = vi.hoisted(() => ({
  env: { envConfig: {}, appService: {} },
  getLibraries: vi.fn(),
  removeGrimmoryLibraryBooks: vi.fn(async () => {}),
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => h.env }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/services/grimmory/GrimmoryClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/grimmory/GrimmoryClient')>()),
  GrimmoryClient: class {
    getLibraries = h.getLibraries;
  },
}));
vi.mock('@/services/grimmory/librarySync', () => ({
  removeGrimmoryLibraryBooks: h.removeGrimmoryLibraryBooks,
}));

import GrimmoryForm from '@/components/settings/integrations/GrimmoryForm';

const syncNow = vi.fn();
const saved = () => useSettingsStore.getState().settings.grimmory;
const show = async (over: Partial<SystemSettings['grimmory']> = {}) => {
  const grimmory = { enabled: true, serverUrl: 'https://books.example.com', username: 'alice' };
  useSettingsStore.setState({
    settings: { grimmory: { ...grimmory, password: 'secret', ...over } } as SystemSettings,
    saveSettings: vi.fn(async () => {}),
  });
  await act(async () => void render(<GrimmoryForm onBack={vi.fn()} />));
};
const toggle = (name: string) =>
  act(async () => void fireEvent.click(screen.getByRole('checkbox', { name })));

beforeEach(() => {
  vi.clearAllMocks();
  h.getLibraries.mockResolvedValue([
    { id: 1, name: 'Novels' },
    { id: 2, name: 'Comics' },
  ]);
  eventDispatcher.on('sync-grimmory-library', syncNow);
});
afterEach(() => {
  cleanup();
  eventDispatcher.off('sync-grimmory-library', syncNow);
});

it('lists the libraries on the shelf only when asked to, all of them at first (#10187)', async () => {
  await show();
  expect(h.getLibraries).not.toHaveBeenCalled();
  await toggle('Libraries to Sync');
  expect(saved().syncLibrary).toBe(true);
  expect(saved().libraryIds).toBeUndefined();
  expect(syncNow).toHaveBeenCalledTimes(1);
  for (const name of ['Novels', 'Comics']) {
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name }).checked).toBe(true);
  }
});

it('syncs right after a library is left out', async () => {
  await show({ syncLibrary: true });
  await toggle('Comics');
  expect(saved().libraryIds).toEqual([1]);
  expect(syncNow).toHaveBeenCalledTimes(1);
  await toggle('Comics');
  expect(saved().libraryIds).toEqual([1, 2]);
});

it('says so when the libraries cannot be loaded', async () => {
  h.getLibraries.mockRejectedValue(new Error('503'));
  await show({ syncLibrary: true });
  expect(screen.getByText('Failed to load libraries from the server.')).toBeTruthy();
});

it('reads the libraries again when the settings sync brings another account', async () => {
  h.getLibraries.mockRejectedValueOnce(new Error('503'));
  await show({ syncLibrary: true });
  const { settings } = useSettingsStore.getState();
  const grimmory = { ...settings.grimmory, username: 'bob' };
  await act(async () => useSettingsStore.setState({ settings: { ...settings, grimmory } }));
  expect(screen.queryByText('Novels')).toBeTruthy();
  expect(h.getLibraries).toHaveBeenCalledTimes(2);
});

it.each([
  ['the switch', () => toggle('Libraries to Sync')],
  [
    'Disconnect',
    () => act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))),
  ],
])('takes the books off the shelf again with %s', async (_name, turnOff) => {
  await show({ syncLibrary: true, libraryIds: [1], lastLibrarySyncAt: 5 });
  await turnOff();
  expect(saved().syncLibrary).toBe(false);
  expect(h.removeGrimmoryLibraryBooks).toHaveBeenCalledTimes(1);
  expect(syncNow).not.toHaveBeenCalled();
});
