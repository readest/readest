// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
  headwordsNear?: DictionaryProvider['headwordsNear'],
): DictionaryProvider => ({
  id: `test:${label}`,
  kind: 'mdict',
  label,
  lookup: async (_word, { container }) => {
    const result = await outcome;
    if (result.ok) container.append(`${label} has it`);
    return result;
  },
  headwordsNear,
});
const empty = { ok: false, reason: 'empty' } as const;
const broken = { ok: false, reason: 'error', message: 'The file is damaged' } as const;

const Results = ({ word = 'voit' }) => (
  <DictionaryResultsBody {...useDictionaryResults({ word, lang: 'fr' })} />
);
const NO_RESULTS = 'No results found';

afterEach(cleanup);

it('says so when no dictionary has the word', async () => {
  h.providers = [dictionary('Petit', empty), dictionary('Wikipedia', empty)];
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

describe('similar words', () => {
  const near = (...words: string[]) => vi.fn(async () => words);
  const suggested = () => {
    const list = screen.queryByRole('list', { name: 'Similar words' });
    return list && Array.from(list.querySelectorAll('button'), (button) => button.textContent);
  };

  it('offers the closest words of every dictionary, each once', async () => {
    h.providers = [
      dictionary('Petit', empty, near('voie', 'voir', 'volt')),
      dictionary('Grand', empty, near('voir', 'voix', 'voiture')),
      dictionary('Wikipedia', empty),
    ];
    render(<Results />);
    await waitFor(() => expect(suggested()).toEqual(['voie', 'voir', 'volt', 'voix']));
    expect(screen.getByText(NO_RESULTS)).toBeTruthy();
  });

  it('looks the chosen word up', async () => {
    const lookup = vi.fn<DictionaryProvider['lookup']>(async (word, { container }) => {
      if (word !== 'voir') return empty;
      container.append('to see');
      return { ok: true };
    });
    h.providers = [{ ...dictionary('Petit', empty, near('voir')), lookup }];
    render(<Results />);
    fireEvent.click(await screen.findByRole('button', { name: 'voir' }));
    expect(await screen.findByText('to see')).toBeTruthy();
    expect(screen.queryByText(NO_RESULTS)).toBeNull();
    expect(suggested()).toBeNull();
  });

  it('asks for none when a dictionary has the word', async () => {
    const headwordsNear = near('voir');
    h.providers = [
      dictionary('Petit', empty, headwordsNear),
      dictionary('Robert', { ok: true }, headwordsNear),
    ];
    render(<Results />);
    expect(await screen.findByText('Robert has it')).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId('dict-card-skeleton')).toBeNull());
    expect(headwordsNear).not.toHaveBeenCalled();
  });

  const builtin = (outcome: DictionaryLookupOutcome | Promise<DictionaryLookupOutcome>) => ({
    ...dictionary('Wikipedia', outcome),
    id: 'builtin:wikipedia',
  });

  it('offers them when only a built-in dictionary has the word', async () => {
    h.providers = [dictionary('Petit', empty, near('voir')), builtin({ ok: true })];
    render(<Results />);
    await waitFor(() => expect(suggested()).toEqual(['voir']));
    expect(screen.getByText('Wikipedia has it')).toBeTruthy();
    expect(screen.queryByText(NO_RESULTS)).toBeNull();
  });

  it('offers them before a slow built-in dictionary answers, and once', async () => {
    let answer = (_: DictionaryLookupOutcome) => {};
    const slow = new Promise<DictionaryLookupOutcome>((resolve) => (answer = resolve));
    h.providers = [dictionary('Petit', empty, near('voir')), builtin(slow)];
    render(<Results />);
    await waitFor(() => expect(suggested()).toEqual(['voir']));
    expect(screen.queryByText(NO_RESULTS)).toBeNull();
    const word = screen.getByRole('button', { name: 'voir' });
    word.focus();
    answer(empty);
    expect(await screen.findByText(NO_RESULTS)).toBeTruthy();
    expect(suggested()).toEqual(['voir']);
    expect(document.activeElement).toBe(word);
  });

  it('asks only the dictionaries that were searched', async () => {
    const headwordsNear = near('voir');
    h.providers = [
      dictionary('Grand', broken, headwordsNear),
      dictionary('Vieux', { ok: false, reason: 'unsupported' }, headwordsNear),
      dictionary('Petit', empty, near('voix')),
    ];
    render(<Results />);
    await waitFor(() => expect(suggested()).toEqual(['voix']));
    expect(headwordsNear).not.toHaveBeenCalled();
  });

  it('shows the others when one dictionary fails to give any', async () => {
    h.providers = [
      dictionary('Grand', empty, async () => Promise.reject(new Error('gone'))),
      dictionary('Petit', empty, near('voix')),
    ];
    render(<Results />);
    await waitFor(() => expect(suggested()).toEqual(['voix']));
  });

  it('leaves out the punctuation around the word', async () => {
    const headwordsNear = near('voir', 'a');
    h.providers = [dictionary('Petit', empty, headwordsNear)];
    const { rerender } = render(<Results word='« voit, »' />);
    await waitFor(() => expect(suggested()).toEqual(['voir']));
    expect(headwordsNear).toHaveBeenCalledWith('voit');

    rerender(<Results word='…' />);
    await waitFor(() => expect(suggested()).toBeNull());
    expect(await screen.findByText(NO_RESULTS)).toBeTruthy();
    expect(headwordsNear).toHaveBeenCalledTimes(1);
  });

  it('shows no heading when nothing is close', async () => {
    const headwordsNear = near('xylophone');
    h.providers = [dictionary('Petit', empty, headwordsNear)];
    render(<Results />);
    await waitFor(() => expect(headwordsNear).toHaveBeenCalledWith('voit'));
    expect(screen.queryByText('Similar words')).toBeNull();
  });
});
