// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { DictionaryProvider } from '@/services/dictionaries/types';

const h = vi.hoisted(() => ({
  providers: [] as DictionaryProvider[],
  openReadingLink: vi.fn(),
}));

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {}, appService: null }) }));
vi.mock('@/services/environment', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/environment')>()),
  isTauriAppPlatform: () => true,
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock('@/utils/open', () => ({ openReadingLink: h.openReadingLink }));
vi.mock('@/services/dictionaries/registry', () => ({ getEnabledProviders: () => h.providers }));

import {
  DictionaryResultsBody,
  useDictionaryResults,
} from '@/app/reader/components/annotator/DictionaryResultsView';

const Results = () => <DictionaryResultsBody {...useDictionaryResults({ word: 'mot' })} />;

afterEach(() => {
  cleanup();
  h.openReadingLink.mockClear();
});

// #9518
it('follows a link in a definition as a reading link', async () => {
  h.providers = [
    {
      id: 'test:petit',
      kind: 'mdict',
      label: 'Petit',
      lookup: async (_word, { container }) => {
        container.innerHTML = '<a href="https://example.com/mot">source</a>';
        return { ok: true };
      },
    },
  ];
  render(<Results />);
  expect(fireEvent.click(await screen.findByText('source'))).toBe(false);
  expect(h.openReadingLink).toHaveBeenCalledWith('https://example.com/mot');
});

it('follows a web search as a reading link', async () => {
  h.providers = [
    { id: 'web:builtin:google', kind: 'web', label: 'Google', lookup: async () => ({ ok: true }) },
  ];
  render(<Results />);
  expect(fireEvent.click(await screen.findByRole('link', { name: 'Google' }))).toBe(false);
  expect(h.openReadingLink).toHaveBeenCalledWith(
    expect.stringMatching(/^https:\/\/www\.google\.com\/.*mot/),
  );
});
