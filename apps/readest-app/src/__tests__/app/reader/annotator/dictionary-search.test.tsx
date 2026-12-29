// @vitest-environment happy-dom
/**
 * The search field of the dictionary (#9701): looks up a word that isn't
 * selected in the book, in the popup, the sheet and the Notebook.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import type { DictionaryLookupContext, DictionaryProvider } from '@/services/dictionaries/types';
import type { BookData } from '@/store/bookDataStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { useDictionaryDockStore } from '@/store/dictionaryDockStore';
import { useVocabularyStore } from '@/store/vocabularyStore';
import { eventDispatcher } from '@/utils/event';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (value: number) => value }));
vi.mock('@/services/tts/wordPronouncer', () => ({
  pronounceWord: vi.fn().mockResolvedValue(undefined),
  warmWordAudio: vi.fn(),
  cancelWordPronounce: vi.fn(),
}));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: null }),
}));

const asked = vi.hoisted(() => ({ list: [] as [string, DictionaryLookupContext][] }));
vi.mock('@/services/dictionaries/registry', () => {
  const provider: DictionaryProvider = {
    id: 'test:plain',
    kind: 'builtin',
    label: 'Plain',
    lookup: async (word, ctx) => {
      asked.list.push([word, ctx]);
      if (/^lookedd$/i.test(word)) return { ok: false, reason: 'empty' };
      ctx.container.append(`entry of ${word}`);
      return { ok: true, headword: word };
    },
    headwordsNear: async () => ['looker'],
  };
  return { getEnabledProviders: () => [provider], evictProvider: vi.fn() };
});

import DictionaryPopup from '@/app/reader/components/annotator/DictionaryPopup';
import DictionarySheet from '@/app/reader/components/annotator/DictionarySheet';
import DictionaryView from '@/app/reader/components/notebook/DictionaryView';

const passage = { before: 'She ', after: ' the word up.' };
const capture = {
  lang: 'en',
  occurrence: { sentence: 'She looked the word up.', at: 100, bookHash: 'b1', cfi: 'c1' },
};
const recordLookup = vi.fn();
const onDismiss = vi.fn();
const onPin = vi.fn();

const lookup = { word: 'looked', lang: 'en', selection: passage, capture, onDismiss, onPin };
const popup = (props?: { xrayOnly: boolean }) => (
  <DictionaryPopup
    {...lookup}
    {...props}
    position={{ point: { x: 100, y: 100 }, dir: 'up' }}
    trianglePosition={{ point: { x: 200, y: 460 }, dir: 'up' }}
    popupWidth={480}
    popupHeight={360}
  />
);

const title = () => screen.queryByTestId('dict-title')?.textContent;
const openSearch = () => fireEvent.click(screen.getByRole('button', { name: 'Search' }));
const field = () => screen.getByRole('searchbox') as HTMLInputElement;
const submit = (text: string) => {
  fireEvent.change(field(), { target: { value: text } });
  fireEvent.submit(field().form!);
};

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  asked.list = [];
  useVocabularyStore.setState({ recordLookup });
  useDictionaryDockStore.setState({ lookup: null, isDocked: false });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe.each([
  ['popup', popup],
  ['sheet', (props?: { xrayOnly: boolean }) => <DictionarySheet {...lookup} {...props} />],
])('the search of the dictionary %s', (_kind, view) => {
  it('looks up a typed expression, and Back returns to the selected word', async () => {
    render(view());
    await screen.findByText('entry of looked');

    openSearch();
    expect(title()).toBeUndefined();
    submit(' look up ');

    await screen.findByText('entry of look up');
    expect(title()).toBe('look up');
    expect(screen.queryByRole('searchbox')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await screen.findByText('entry of looked');
    expect(title()).toBe('looked');
  });

  it('closes the field when a link or a similar word is chosen instead', async () => {
    render(view());
    await screen.findByText('entry of looked');

    openSearch();
    act(() => asked.list.at(-1)![1].onNavigate!('lookedd'));
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(title()).toBe('lookedd');

    const similar = await screen.findByRole('button', { name: 'looker' });
    openSearch();
    fireEvent.click(similar);
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(title()).toBe('looker');
  });

  it('starts from the word on screen, selected so that typing replaces it', () => {
    render(view());
    openSearch();
    expect(document.activeElement).toBe(field());
    expect(field().value).toBe('looked');
    expect([field().selectionStart, field().selectionEnd]).toEqual([0, 6]);
  });

  it('keeps the typed word apart from the sentence of the selected one', async () => {
    render(view());
    expect(recordLookup).toHaveBeenCalledTimes(1);

    openSearch();
    submit('look up');
    await screen.findByText('entry of look up');

    expect(recordLookup).toHaveBeenCalledTimes(1);
    expect(asked.list.at(-1)![1].selection).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'Pin to Notebook' }));
    expect(onPin).toHaveBeenCalledWith({ word: 'look up', lang: 'en', capture: { lang: 'en' } });
  });

  it('looks up nothing for an empty search', async () => {
    render(view());
    await screen.findByText('entry of looked');
    const lookups = asked.list.length;
    openSearch();
    submit('  ');
    expect(field()).toBeTruthy();
    expect(asked.list).toHaveLength(lookups);
  });

  it.each([
    ['Escape', () => fireEvent.keyDown(field(), { key: 'Escape' })],
    ['Back', () => fireEvent.click(screen.getByRole('button', { name: 'Back' }))],
  ])('closes the search on %s, and keeps the dictionary open', (_key, close) => {
    render(view());
    openSearch();
    close();
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(title()).toBe('looked');
    expect(onDismiss).not.toHaveBeenCalled();
  });

  // After a click Space turns the page again, as with the app's menus and dialogs.
  it.each([
    ['the keyboard', true],
    ['a click', false],
  ])('opened from %s, gives the focus back to its button: %s', async (_from, keyboard) => {
    render(view());
    if (keyboard) screen.getByRole('button', { name: 'Search' }).focus();
    openSearch();
    submit('look up');
    await screen.findByText('entry of look up');
    const button = screen.getByRole('button', { name: 'Search' });
    expect(document.activeElement === button).toBe(keyboard);
  });

  it('has no search in an X-Ray, which knows only the book it was asked about', () => {
    render(view({ xrayOnly: true }));
    expect(screen.queryByRole('button', { name: 'Search' })).toBeNull();
  });
});

describe('the search of the Notebook Dictionary tab', () => {
  it('looks up a first word in the language of the book', async () => {
    useBookDataStore.setState({
      booksData: {
        b1: {
          id: 'b1',
          book: { primaryLanguage: 'fr-FR' },
          bookDoc: { metadata: { language: 'fr' } },
        } as unknown as BookData,
      },
    });
    render(<DictionaryView bookKey='b1-view' dir='ltr' />);
    submit('voir');

    await screen.findByText('entry of voir');
    expect(title()).toBe('voir');
    expect(asked.list[0]![1].lang).toBe('fr');
    expect(useDictionaryDockStore.getState().lookup).toMatchObject({
      word: 'voir',
      capture: { lang: 'fr' },
    });
    expect(recordLookup).not.toHaveBeenCalled();
  });

  it('looks up another word after a lookup, and Back returns', async () => {
    useDictionaryDockStore.getState().setLookup({ word: 'looked', lang: 'en' });
    render(<DictionaryView bookKey='b1-view' dir='ltr' />);
    openSearch();
    submit('look up');
    await screen.findByText('entry of look up');
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(title()).toBe('looked');
  });

  it('closes the field on Escape', () => {
    useDictionaryDockStore.getState().setLookup({ word: 'looked', lang: 'en' });
    render(<DictionaryView bookKey='b1-view' dir='ltr' />);
    openSearch();
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(title()).toBe('looked');
  });

  it('closes the field on Android Back, and leaves the next Back to the Notebook', () => {
    useDictionaryDockStore.getState().setLookup({ word: 'looked', lang: 'en' });
    render(<DictionaryView bookKey='b1-view' dir='ltr' />);
    openSearch();
    const handled: boolean[] = [];
    const pressBack = () =>
      act(() => {
        handled.push(eventDispatcher.dispatchSync('native-key-down', { keyName: 'Back' }));
      });
    pressBack();
    expect(screen.queryByRole('searchbox')).toBeNull();
    pressBack();
    expect(handled).toEqual([true, false]);
  });
});
