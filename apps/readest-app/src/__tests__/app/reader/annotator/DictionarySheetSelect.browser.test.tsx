/**
 * The dictionary sheet's definitions can be selected (#7731). The sheet renders
 * inside the reader page, which is `select-none`, so its text stays
 * unselectable unless the body turns selection back on. Only the real
 * stylesheet resolves that cascade, so this runs as a browser test.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

import type { DictionaryProvider } from '@/services/dictionaries/types';

// Dialog's shell, keeping the classes it puts on its box and its content.
vi.mock('@/components/Dialog', () => ({
  default: ({
    children,
    header,
    className,
    contentClassName,
  }: {
    children: ReactNode;
    header?: ReactNode;
    className?: string;
    contentClassName?: string;
  }) => (
    <dialog open className={className}>
      <div className='modal-box'>
        {header}
        <div className={contentClassName}>{children}</div>
      </div>
    </dialog>
  ),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));
vi.mock('@/services/tts/wordPronouncer', () => ({
  pronounceWord: vi.fn(),
  warmWordAudio: vi.fn(),
  cancelWordPronounce: vi.fn(),
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: { getAppService: vi.fn() }, appService: {} }),
}));

const answer: DictionaryProvider = {
  id: 'builtin:context',
  kind: 'builtin',
  label: 'Context Dictionary',
  async lookup(word, ctx) {
    const p = document.createElement('p');
    p.textContent = `In this passage, '${word}' refers to the start of the story.`;
    ctx.container.append(p);
    return { ok: true, headword: word, sourceLabel: 'AI' };
  },
};
/** An MDict entry renders in a shadow root. */
const mdict: DictionaryProvider = {
  id: 'mdict:collins',
  kind: 'mdict',
  label: 'Collins',
  async lookup(word, ctx) {
    const host = document.createElement('div');
    const p = document.createElement('p');
    p.textContent = `${word}: the start of something, as opposed to its end.`;
    host.attachShadow({ mode: 'open' }).append(p);
    ctx.container.append(host);
    return { ok: true, headword: word };
  },
};
let provider = answer;
vi.mock('@/services/dictionaries/registry', () => ({
  getEnabledProviders: () => [provider],
  __resetRegistryForTests: vi.fn(),
  evictProvider: vi.fn(),
}));

const { default: DictionarySheet } = await import(
  '@/app/reader/components/annotator/DictionarySheet'
);
await import('@/styles/globals.css');

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  provider = answer;
});

const openSheet = async (shown: DictionaryProvider) => {
  provider = shown;
  render(
    <div className='reader-page select-none'>
      <DictionarySheet word='beginning' onDismiss={() => {}} />
    </div>,
  );
  const card = screen.getByTestId('dict-card');
  await waitFor(() => expect(card.getAttribute('aria-expanded')).toBe('true'));
  const content = card.querySelector('[data-dict-content]')!;
  const entry = (content.firstElementChild?.shadowRoot ?? content).querySelector('p')!;
  return { card, text: entry.firstChild as Text };
};
/** Drags the mouse over `words`, as a reader does to select them. */
const dragOver = async (text: Text, words: string) => {
  const range = document.createRange();
  const start = text.data.indexOf(words);
  range.setStart(text, start);
  range.setEnd(text, start + words.length);
  const { left, right, top, height } = range.getBoundingClientRect();
  const origin = document.body.getBoundingClientRect();
  const y = top + height / 2 - origin.top;
  await userEvent.dragAndDrop(document.body, document.body, {
    sourcePosition: { x: left + 1 - origin.left, y },
    targetPosition: { x: right - 1 - origin.left, y },
  });
};
const lookUpButton = () => screen.queryByRole('button', { name: 'Look up' });

describe('DictionarySheet — text selection (#7731)', () => {
  it('lets the definition be selected inside the select-none reader page', async () => {
    render(
      <div className='reader-page select-none'>
        <DictionarySheet word='beginning' onDismiss={() => {}} />
      </div>,
    );
    const definition = await screen.findByText(/refers to the start of the story/);
    await waitFor(() => expect(getComputedStyle(definition).userSelect).toBe('text'));
  });

  // A real drag selects part of the answer, and the click that ends it doesn't
  // fold the card back.
  it('keeps the card open when a drag selects part of the definition', async () => {
    render(
      <div className='reader-page select-none'>
        <DictionarySheet word='beginning' onDismiss={() => {}} />
      </div>,
    );
    const definition = await screen.findByText(/refers to the start of the story/);
    const card = screen.getByTestId('dict-card');
    await waitFor(() => expect(card.getAttribute('aria-expanded')).toBe('true'));
    const { width, height } = definition.getBoundingClientRect();

    await userEvent.dragAndDrop(definition, definition, {
      sourcePosition: { x: 4, y: height / 2 },
      targetPosition: { x: width / 2, y: height / 2 },
    });

    const selected = document.getSelection()?.toString() ?? '';
    expect(selected.length).toBeGreaterThan(4);
    expect(definition.textContent).toContain(selected);
    expect(card.getAttribute('aria-expanded')).toBe('true');
  });
});

describe('DictionarySheet — looking up text in an entry (#9701)', () => {
  it.each([
    ['a built-in dictionary', answer, 'In this passage'],
    ['an MDict one', mdict, 'the start of'],
  ])('looks up the words selected in the entry of %s', async (_name, shown, words) => {
    const { card, text } = await openSheet(shown);
    expect(lookUpButton()).toBeNull();

    await dragOver(text, words);
    expect(card.getAttribute('aria-expanded')).toBe('true');
    await waitFor(() => expect(lookUpButton()).toBeTruthy());
    await userEvent.click(lookUpButton()!);

    await waitFor(() => expect(screen.getByTestId('dict-title').textContent).toBe(words));
    await waitFor(() => expect(lookUpButton()).toBeNull());
  });

  it('looks up what is selected at the tap, just above the button too', async () => {
    const { text } = await openSheet(answer);
    await dragOver(text, 'In this passage');
    await waitFor(() => expect(lookUpButton()).toBeTruthy());

    const start = text.data.indexOf('start');
    document.getSelection()!.setBaseAndExtent(text, start, text, start + 'start'.length);
    const { left, width, top } = lookUpButton()!.getBoundingClientRect();
    const target = document.elementFromPoint(left + width / 2, top - 5);
    expect(target).toBe(lookUpButton());
    fireEvent.click(target!);

    await waitFor(() => expect(screen.getByTestId('dict-title').textContent).toBe('start'));
  });

  // Chrome's bar for the selected word is 79px tall, over the page.
  it('stays above the search bar of Chrome on Android', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 15)');
    const { card, text } = await openSheet(answer);
    document.getSelection()!.setBaseAndExtent(text, 0, text, 2);
    await waitFor(() => expect(lookUpButton()).toBeTruthy());
    const results = card.closest('.relative')!.getBoundingClientRect();
    expect(results.bottom - lookUpButton()!.getBoundingClientRect().bottom).toBeGreaterThan(79);
  });

  it('offers nothing for text outside the entries', async () => {
    await openSheet(answer);
    document.getSelection()!.selectAllChildren(screen.getByText('Dictionaries'));
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(document.getSelection()!.toString()).not.toBe('');
    expect(lookUpButton()).toBeNull();
  });
});
