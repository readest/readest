import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import 'foliate-js/view.js';
import { handleKeydown, handleKeyup } from '@/app/reader/utils/iframeEventHandlers';
import type { ViewSettings } from '@/types/book';
import type { FoliateView } from '@/types/view';

vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {}, appService: null }) }));
vi.mock('@/app/reader/hooks/useBooksManager', () => ({
  default: () => ({ getNextBookKey: () => '' }),
}));

const { default: useBookShortcuts } = await import('@/app/reader/hooks/useBookShortcuts');
const { useReaderStore } = await import('@/store/readerStore');

// On phones and tablets the focus stays in the book after a selection, so the keys of
// a hardware keyboard are pressed there. They are taken before the browser extends the
// selection (#5907), which was still left to the browser: Shift+arrows did nothing.

const KEY = 'book-1';
const OTHER = 'book-2';
let view: FoliateView;

const Harness = () => {
  useBookShortcuts({ sideBarBookKey: KEY, bookKeys: [KEY, OTHER] });
  return null;
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const openBook = async (key: string) => {
  const el = document.createElement('foliate-view') as FoliateView;
  Object.assign(el.style, { display: 'block', width: '600px', height: '400px' });
  document.body.append(el);
  const text = 'It was a long conversation and nobody wanted it to end before dinner. ';
  const html = `<!doctype html><html lang="en"><body><p style="font: 20px/30px serif">${text.repeat(120)}</p></body></html>`;
  const src = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  el.addEventListener('load', (event) => {
    const { doc } = (event as CustomEvent<{ doc: Document }>).detail;
    doc.addEventListener('keydown', handleKeydown.bind(null, key));
    doc.addEventListener('keyup', handleKeyup.bind(null, key));
  });
  const section = { linear: 'yes', load: async () => src };
  await el.open({ dir: 'ltr', sections: [section, { ...section }] } as unknown as Parameters<
    FoliateView['open']
  >[0]);
  el.renderer.setAttribute('max-column-count', '1');
  await el.goTo(0);
  await wait(300);
  const viewSettings = { scrolled: false } as ViewSettings;
  useReaderStore.setState((state) => ({
    viewStates: { ...state.viewStates, [key]: { view: el, viewSettings } } as unknown as ReturnType<
      typeof useReaderStore.getState
    >['viewStates'],
  }));
  return el;
};

beforeEach(async () => {
  view = await openBook(KEY);
  render(<Harness />);
});

afterEach(() => {
  cleanup();
  for (const el of document.querySelectorAll('foliate-view')) el.remove();
});

const page = () => Math.round(view.renderer.containerPosition / view.renderer.size);

// Selects a word with the focus in the book. `last` takes the last one on the page.
const select = (last = false, book = view, section = 0) => {
  const { doc } = book.renderer.getContents().find(({ index }) => index === section)!;
  const win = doc.defaultView!;
  const node = doc.querySelector('p')!.firstChild as Text;
  const box = win.frameElement!.closest('#container')!.getBoundingClientRect();
  const left = win.frameElement!.getBoundingClientRect().left;
  const range = doc.createRange();
  const words = [...node.data.matchAll(/\w+/g)].filter(({ index, 0: word }) => {
    range.setStart(node, index);
    range.setEnd(node, index + word.length);
    return left + range.getBoundingClientRect().right <= box.right;
  });
  const { index, 0: word } = words.at(last ? -1 : 5)!;
  win.focus();
  const sel = doc.getSelection()!;
  sel.setBaseAndExtent(node, index, node, index + word.length);
  return {
    sel,
    word,
    before: node.data.slice(0, index),
    after: node.data.slice(index + word.length),
  };
};

// Holds each key for a moment, as a finger does: the paginator follows the selection
// while a key is down.
const press = async (modifiers: string[], ...keys: string[]) => {
  for (const key of modifiers) await userEvent.keyboard(`{${key}>}`);
  for (const key of keys) {
    await userEvent.keyboard(`{${key}>}`);
    await wait(50);
    await userEvent.keyboard(`{/${key}}`);
    await wait(250);
  }
  for (const key of modifiers) await userEvent.keyboard(`{/${key}}`);
};

it('extends the selection by a character with Shift+arrows pressed in the book', async () => {
  const { sel, word, after } = select();
  await press(['Shift'], 'ArrowRight');
  expect(sel.toString()).toBe(word + after.slice(0, 1));
  await press(['Shift'], 'ArrowLeft', 'ArrowLeft');
  expect(sel.toString()).toBe(word.slice(0, -1));
  expect(page()).toBe(0);
});

it('extends it by a word with Ctrl', async () => {
  const { sel, word, after } = select();
  await press(['Control', 'Shift'], 'ArrowRight');
  expect(sel.toString().trim()).toBe(word + /^ \w+/.exec(after)![0]);
});

it('follows the selection onto the next page and back, one page at a time', async () => {
  const { sel, word, after } = select(true);
  // Up to the first letter of the next page
  const steps = after.search(/\w/) + 1;
  await press(['Shift'], ...Array<string>(steps).fill('ArrowRight'));
  expect(sel.toString()).toBe(word + after.slice(0, steps));
  expect(page()).toBe(1);
  await press(['Shift'], ...Array<string>(steps).fill('ArrowLeft'));
  expect(sel.toString()).toBe(word);
  expect(page()).toBe(0);
});

it('changes only the selection of the chapter the key is pressed in', async () => {
  await view.goTo(1);
  await wait(300);
  const older = select();
  const { sel, word } = select(false, view, 1);
  await press(['Shift'], 'ArrowRight');
  expect([older.sel.toString(), sel.toString()]).toEqual([older.word, `${word} `]);
});

it('leaves a selection in another chapter alone when the chapter in use has none', async () => {
  await view.goTo(1);
  await wait(300);
  const older = select();
  select(false, view, 1).sel.removeAllRanges();
  await press(['Shift'], 'ArrowRight');
  expect(older.sel.toString()).toBe(older.word);
});

it('changes only the selection of the book the key is pressed in', async () => {
  const other = await openBook(OTHER);
  const older = select();
  const { sel, word } = select(false, other);
  await press(['Shift'], 'ArrowRight');
  expect([older.sel.toString(), sel.toString()]).toEqual([older.word, `${word} `]);
});

it('still turns the page when nothing is selected', async () => {
  select().sel.removeAllRanges();
  await press(['Shift'], 'ArrowRight');
  expect(page()).toBe(1);
});
