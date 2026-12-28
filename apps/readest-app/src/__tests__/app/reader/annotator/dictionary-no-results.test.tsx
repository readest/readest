// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { DictionaryLookupOutcome, DictionaryProvider } from '@/services/dictionaries/types';

const h = vi.hoisted(() => ({ providers: [] as DictionaryProvider[] }));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, params?: Record<string, string>) =>
    key.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => params?.[name] ?? ''),
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {}, appService: null }) }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }));
vi.mock('@/services/dictionaries/registry', () => ({ getEnabledProviders: () => h.providers }));

import {
  DictionaryResultsBody,
  useDictionaryResults,
} from '@/app/reader/components/annotator/DictionaryResultsView';

const dictionary = (
  label: string,
  outcome: DictionaryLookupOutcome | Promise<DictionaryLookupOutcome>,
): DictionaryProvider => ({
  id: `test:${label}`,
  kind: 'mdict',
  label,
  lookup: async (_word, { container }) => {
    const result = await outcome;
    if (result.ok) container.append(`${label} has it`);
    return result;
  },
});
const empty = { ok: false, reason: 'empty' } as const;
const broken = { ok: false, reason: 'error', message: 'The file is damaged' } as const;
// How Wikipedia and Wiktionary answer for a word they don't have.
const notFound = { ok: false, reason: 'error', message: 'HTTP 404' } as const;

const Results = () => (
  <DictionaryResultsBody {...useDictionaryResults({ word: 'voit', lang: 'fr' })} />
);
const NO_RESULTS = 'No results found';

afterEach(cleanup);

it('says so when no dictionary has the word', async () => {
  h.providers = [dictionary('Petit', empty), dictionary('Wikipedia', notFound)];
  render(<Results />);
  expect(await screen.findByText(NO_RESULTS)).toBeTruthy();
  expect(screen.queryByText(/Unable to search/)).toBeNull();
});

it('names the dictionaries that failed', async () => {
  h.providers = [
    dictionary('Petit', empty),
    dictionary('Grand', broken),
    dictionary('Vieux', broken),
  ];
  render(<Results />);
  expect(await screen.findByText('Unable to search Grand, Vieux')).toBeTruthy();
  expect(screen.getByText(NO_RESULTS)).toBeTruthy();
});

it('does not say that nothing was found when every dictionary failed', async () => {
  h.providers = [dictionary('Grand', broken)];
  render(<Results />);
  expect(await screen.findByText('Unable to search Grand')).toBeTruthy();
  expect(screen.queryByText(NO_RESULTS)).toBeNull();
});

it('leaves out the ones without the word when another has it', async () => {
  h.providers = [
    dictionary('Petit', empty),
    dictionary('Grand', broken),
    dictionary('Robert', { ok: true }),
  ];
  render(<Results />);
  expect(await screen.findByText('Robert has it')).toBeTruthy();
  await waitFor(() => expect(screen.queryByTestId('dict-card-skeleton')).toBeNull());
  expect(screen.queryByText(NO_RESULTS)).toBeNull();
  expect(screen.queryByText(/Unable to search/)).toBeNull();
});

it('waits for the last dictionary', async () => {
  let answer = (_: DictionaryLookupOutcome) => {};
  const slow = new Promise<DictionaryLookupOutcome>((resolve) => (answer = resolve));
  h.providers = [dictionary('Petit', empty), dictionary('Slow', slow)];
  render(<Results />);
  await waitFor(() => expect(screen.getAllByTestId('dict-card')).toHaveLength(1));
  expect(screen.queryByText(NO_RESULTS)).toBeNull();
  answer(empty);
  expect(await screen.findByText(NO_RESULTS)).toBeTruthy();
});
