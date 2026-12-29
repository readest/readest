// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { DictionaryProvider } from '@/services/dictionaries/types';

const h = vi.hoisted(() => ({ providers: [] as DictionaryProvider[] }));

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {}, appService: null }) }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }));
vi.mock('@/services/dictionaries/registry', () => ({ getEnabledProviders: () => h.providers }));

import {
  DictionaryResultsBody,
  DictionaryResultsHeader,
  useDictionaryResults,
} from '@/app/reader/components/annotator/DictionaryResultsView';

// As in an MDict file: homographs, and forms that lead to another entry.
const index = ['disk', 'dispersal', 'disperse', 'disperse', 'dispersed', 'dispersion', 'display'];
const redirects: Record<string, string> = { dispersed: 'disperse', dispersing: 'disperse' };

const dictionary = (
  label: string,
  words?: string[],
  kind: DictionaryProvider['kind'] = 'mdict',
): DictionaryProvider => ({
  id: `test:${label}`,
  kind,
  label,
  lookup: async (word, { container }) => {
    const headword = redirects[word] ?? word;
    if (words && !words.includes(headword)) return { ok: false, reason: 'empty' };
    container.append(`${label}: ${headword}`);
    return { ok: true, headword };
  },
  headwordsNear: words && (async () => words),
});

const Results = ({ word }: { word: string }) => {
  const results = useDictionaryResults({ word, lang: 'en' });
  return (
    <>
      <DictionaryResultsHeader {...results} />
      <DictionaryResultsBody {...results} />
    </>
  );
};
const title = () => screen.getByTestId('dict-title').textContent;
const press = async (name: 'Previous' | 'Next' | 'Back', shown: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await waitFor(() => expect(title()).toBe(shown));
  await screen.findByText(`Petit: ${redirects[shown] ?? shown}`);
};

beforeEach(() => {
  h.providers = [dictionary('Petit', index)];
});
afterEach(cleanup);

it('moves through the entries in the order of the dictionary, and Back returns', async () => {
  render(<Results word='dispersal' />);
  await screen.findByText('Petit: dispersal');
  await press('Next', 'disperse');
  // Past its homograph, and past a form that leads back to the same entry.
  await press('Next', 'dispersed');
  await press('Next', 'dispersion');
  await press('Previous', 'dispersed');
  await press('Previous', 'disperse');
  await press('Previous', 'dispersal');
  await press('Back', 'disperse');
});

it('starts from the entry shown when the word itself is not in the index', async () => {
  render(<Results word='dispersing' />);
  await screen.findByText('Petit: disperse');
  await press('Previous', 'dispersal');
});

it('takes the spellings that are shown together as one entry', async () => {
  const words = ['police', 'Polish', 'polish', 'polite'];
  h.providers = [dictionary('Petit', words, 'stardict')];
  render(<Results word='Polish' />);
  await screen.findByText('Petit: Polish');
  await press('Next', 'polite');
  await press('Previous', 'polish');
  await press('Previous', 'police');
  cleanup();

  // MDict shows each on its own.
  h.providers = [dictionary('Petit', words)];
  render(<Results word='Polish' />);
  await screen.findByText('Petit: Polish');
  await press('Next', 'polish');
});

it('does not move once Back was pressed first', async () => {
  let answer!: (words: string[]) => void;
  render(<Results word='disk' />);
  await screen.findByText('Petit: disk');
  await press('Next', 'dispersal');
  h.providers[0]!.headwordsNear = () => new Promise((resolve) => (answer = resolve));
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  await press('Back', 'disk');
  answer(index);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(title()).toBe('disk');
});

it('stays at the last entry', async () => {
  render(<Results word='dispersion' />);
  await screen.findByText('Petit: dispersion');
  await press('Next', 'display');
  fireEvent.click(screen.getByRole('button', { name: 'Next' }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(title()).toBe('display');
});

it('moves in the dictionary of the card, and only dictionaries with an index have arrows', async () => {
  h.providers = [
    dictionary('Petit', index),
    dictionary('Grand', ['disk', 'disport']),
    dictionary('Wikipedia'),
  ];
  render(<Results word='disk' />);
  await screen.findByText('Wikipedia: disk');
  const next = screen.getAllByRole('button', { name: 'Next' });
  expect(next).toHaveLength(2);
  fireEvent.click(next[1]!);
  expect(await screen.findByText('Grand: disport')).toBeTruthy();
  expect(title()).toBe('disport');
});

it('can be used from the keyboard, entry after entry', async () => {
  render(<Results word='disk' />);
  await screen.findByText('Petit: disk');
  const expanded = () => screen.getByTestId('dict-card').getAttribute('aria-expanded');
  await waitFor(() => expect(expanded()).toBe('true'));
  const next = screen.getByRole('button', { name: 'Next' });
  next.focus();
  // The card folds on Enter; the arrow in it must get the key instead.
  expect(fireEvent.keyDown(next, { key: 'Enter' })).toBe(true);
  expect(expanded()).toBe('true');
  await press('Next', 'dispersal');
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Next' }));
});
