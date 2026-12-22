import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import type { Book } from '@/types/book';
import { eventDispatcher } from '@/utils/event';

const h = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  source: {} as { dir?: string; sections: unknown[]; destroy: () => void },
  goTo: async (_index: number) => {},
  closeFile: vi.fn(),
  parse: vi.fn(),
  closeView: vi.fn(),
  openStream: vi.fn(),
  views: [] as (HTMLElement & { opened?: { dir?: string } })[],
}));

const appService = vi.hoisted(() => ({
  loadBookContent: vi.fn(async () => ({ file: { close: h.closeFile } })),
  loadBookConfig: vi.fn(async () => h.config),
  saveBookConfig: vi.fn(async () => {}),
}));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService }) }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (text: string) => text }));
vi.mock('@/libs/document', () => ({
  DocumentLoader: class {
    open = h.parse;
  },
}));
vi.mock('@/services/opds/pseStream', () => ({
  isPseStreamFileName: (name: string) => name.startsWith('pse://'),
  parsePseStreamFileName: (name: string) => name,
  openPseStreamBook: h.openStream,
}));
vi.mock('foliate-js/view.js', () => {
  class View extends HTMLElement {
    renderer = { primaryIndex: 0, getContents: () => [{ index: 0 }] };
    opened?: { dir?: string };
    open = async (book: { dir?: string }) => {
      this.opened = book;
      h.views.push(this);
    };
    goTo = (index: number) => h.goTo(index);
    turn = (by: number) => {
      this.renderer.primaryIndex += by;
      this.dispatchEvent(new CustomEvent('relocate'));
    };
    next = () => this.turn(1);
    prev = () => this.turn(-1);
    goRight = () => this.turn(1);
    goLeft = () => this.turn(-1);
    getCFI = (index: number) => `epubcfi(/6/${(index + 1) * 2})`;
    close = h.closeView;
  }
  if (!customElements.get('foliate-view')) customElements.define('foliate-view', View);
  return {};
});

const { default: ComicPreview } = await import('@/app/library/components/ComicPreview');

const comic = { hash: 'c1', format: 'CBZ', title: 'Ink Harbor' } as Book;
const onClose = vi.fn();
const open = async (book = comic) => {
  const result = render(<ComicPreview book={book} onClose={onClose} />);
  if (!book.url) await screen.findByText('1 / 3');
  return result;
};

beforeEach(() => {
  h.config = { updatedAt: 1, booknotes: ['kept'] };
  h.source = { sections: [{}, {}, {}], destroy: vi.fn() };
  h.goTo = async () => {};
  h.parse.mockImplementation(async () => ({ book: h.source }));
  h.openStream.mockImplementation(async () => ({ book: h.source }));
  h.views.length = 0;
});
afterEach(async () => {
  cleanup();
  // The book is released just after the preview unmounts.
  await new Promise((resolve) => setTimeout(resolve, 0));
  vi.clearAllMocks();
});

describe('ComicPreview (#9257)', () => {
  it('saves nothing when it is closed', async () => {
    await open();
    fireEvent.click(screen.getByText('Next'));
    expect(screen.getByText('2 / 3')).toBeTruthy();
    fireEvent.click(screen.getAllByLabelText('Close')[0]!);
    expect(onClose).toHaveBeenCalledWith();
    expect(appService.saveBookConfig).not.toHaveBeenCalled();
  });

  it('saves the page on screen before reading from it', async () => {
    await open();
    fireEvent.click(screen.getByText('Next'));
    fireEvent.click(screen.getByText('Read from Here'));
    await waitFor(() => expect(onClose).toHaveBeenCalledWith('epubcfi(/6/4)'));
    expect(appService.saveBookConfig).toHaveBeenCalledTimes(1);
    const [book, config] = appService.saveBookConfig.mock.calls[0] as unknown as [Book, object];
    expect(book).toBe(comic);
    expect(config).toMatchObject({
      location: 'epubcfi(/6/4)',
      progress: [2, 3],
      booknotes: ['kept'],
    });
    expect((config as { updatedAt: number }).updatedAt).toBeGreaterThan(1);
  });

  it('still reads from the page when saving it fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    appService.saveBookConfig.mockRejectedValueOnce(new Error('disk full'));
    await open();
    fireEvent.click(screen.getByText('Read from Here'));
    await waitFor(() => expect(onClose).toHaveBeenCalledWith('epubcfi(/6/2)'));
  });

  it('opens nothing when it is closed while the page is being saved', async () => {
    let saved = () => {};
    appService.saveBookConfig.mockReturnValueOnce(new Promise((resolve) => (saved = resolve)));
    const { unmount } = await open();
    fireEvent.click(screen.getByText('Read from Here'));
    await waitFor(() => expect(appService.saveBookConfig).toHaveBeenCalled());
    unmount();
    saved();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('opens the reader once for two clicks while the page is being saved', async () => {
    let saved = () => {};
    appService.saveBookConfig.mockReturnValueOnce(new Promise((resolve) => (saved = resolve)));
    await open();
    fireEvent.click(screen.getByText('Read from Here'));
    fireEvent.click(screen.getByText('Read from Here'));
    await waitFor(() => expect(appService.saveBookConfig).toHaveBeenCalled());
    saved();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('takes Back before the dialog under it', async () => {
    const beneath = vi.fn(() => true);
    eventDispatcher.onSync('native-key-down', beneath);
    await open();
    act(() => void eventDispatcher.dispatchSync('native-key-down', { keyName: 'Back' }));
    eventDispatcher.offSync('native-key-down', beneath);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(beneath).not.toHaveBeenCalled();
  });

  it('reads keys pressed in the page and with focus outside the preview', async () => {
    const beneath = vi.fn();
    window.addEventListener('keydown', beneath);
    await open();
    const doc = document.implementation.createHTMLDocument();
    h.views[0]!.dispatchEvent(new CustomEvent('load', { detail: { doc } }));
    const pressInPage = (key: string) =>
      act(() => void doc.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));
    pressInPage('ArrowRight');
    expect(screen.getByText('2 / 3')).toBeTruthy();
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    expect(screen.getByText('3 / 3')).toBeTruthy();
    pressInPage('Escape');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    window.removeEventListener('keydown', beneath);
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(beneath).not.toHaveBeenCalled();
  });

  it('turns pages in the direction set for the book', async () => {
    h.config = { ...h.config, viewSettings: { writingMode: 'horizontal-rl' } };
    await open();
    expect(h.views[0]!.opened?.dir).toBe('rtl');
  });

  it('streams an online comic once its server may see the requests', async () => {
    await open({ ...comic, url: 'pse://comic' } as Book);
    expect(screen.getByText('The server can see your page requests.')).toBeTruthy();
    expect(h.openStream).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Preview'));
    expect(await screen.findByText('1 / 3')).toBeTruthy();
    expect(h.openStream).toHaveBeenCalledWith('pse://comic');
    expect(appService.loadBookContent).not.toHaveBeenCalled();
  });

  it('does not parse a file that arrives after closing', async () => {
    let arrive = () => {};
    appService.loadBookContent.mockReturnValueOnce(
      new Promise((resolve) => (arrive = () => resolve({ file: { close: h.closeFile } }))),
    );
    const { unmount } = render(<ComicPreview book={comic} onClose={onClose} />);
    await waitFor(() => expect(appService.loadBookContent).toHaveBeenCalled());
    unmount();
    arrive();
    await waitFor(() => expect(h.closeFile).toHaveBeenCalledTimes(1));
    expect(h.parse).not.toHaveBeenCalled();
  });

  it('releases the book when closed while its first page loads', async () => {
    h.goTo = () => new Promise(() => {});
    const { unmount } = render(<ComicPreview book={comic} onClose={onClose} />);
    await waitFor(() => expect(h.views).toHaveLength(1));
    unmount();
    await waitFor(() => expect(h.closeFile).toHaveBeenCalledTimes(1));
    expect(h.closeView).toHaveBeenCalledTimes(1);
    expect(h.source.destroy).toHaveBeenCalledTimes(1);
  });
});
