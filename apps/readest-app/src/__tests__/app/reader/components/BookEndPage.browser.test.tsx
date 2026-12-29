/**
 * The page after a book's last one (#9643) in the renderer's own page, which
 * cuts off what doesn't fit: Finish has to be on it at every size.
 */
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { useBookDataStore } from '@/store/bookDataStore';
import { useLibraryStore } from '@/store/libraryStore';
import type { Book } from '@/types/book';
import type { FoliateView, Renderer } from '@/types/view';

vi.mock('@/context/EnvContext', () => {
  const env = { envConfig: {}, appService: {} };
  return { useEnv: () => env };
});
vi.mock('@/hooks/useTranslation', () => {
  const translate = (key: string, values: Record<string, unknown> = {}) =>
    key.replace(/{{(\w+)}}/g, (_, name) => String(values[name]));
  return { useTranslation: () => translate };
});
vi.mock('@/services/statistics/statisticsDb', () => ({
  StatisticsDb: {
    open: async () => ({
      getBookStats: async () => [{ seconds: 126 * 3600 + 59 * 60 }],
      getBookEvents: async () => [{ startTime: 1_790_000_000, duration: 60 }],
    }),
  },
}));

const { default: BookEndPage } = await import('@/app/reader/components/BookEndPage');
await import('@/styles/globals.css');

// Two lines at every width here.
const TITLE = 'The Lamp on the Breakwater, and Other Stories of the Northern Harbours and Isles';
let paginator: Renderer | null = null;

beforeAll(async () => {
  await import('foliate-js/paginator.js');
}, 30000);

afterEach(async () => {
  cleanup();
  paginator?.destroy();
  paginator?.remove();
  paginator = null;
  await page.viewport(1024, 768);
});

const show = async (width: number, height: number, attributes: Record<string, string> = {}) => {
  const book = {
    hash: 'hash1',
    title: TITLE,
    author: 'Ada Reed',
    format: 'EPUB',
    createdAt: 1,
    updatedAt: 1,
  } as Book;
  useLibraryStore.getState().setLibrary([book]);
  useBookDataStore.setState({
    booksData: { hash1: { config: { booknotes: [{ type: 'annotation' }] } } },
  } as never);

  const el = document.createElement('foliate-paginator') as Renderer;
  el.style.cssText = `position: absolute; left: 0; top: 0; width: ${width}px; height: ${height}px`;
  document.body.append(el);
  paginator = el;
  // The reader's margins above and below the text.
  for (const [name, value] of Object.entries({
    'margin-top': '44px',
    'margin-bottom': '44px',
    ...attributes,
  }))
    el.setAttribute(name, value);
  // foliate-view hands its end page on to the renderer.
  const view = Object.assign(el, { renderer: el }) as unknown as FoliateView;
  render(<BookEndPage bookKey='hash1-view' view={view} hasTexture={false} />);
  const src = URL.createObjectURL(new Blob(['<p>The end.</p>'], { type: 'text/html' }));
  await act(async () => {
    el.open({
      sections: [{ load: () => src, unload: () => {}, size: 1 }],
    } as unknown as Parameters<Renderer['open']>[0]);
    await el.goTo({ index: 0, anchor: 0 });
    await el.next();
  });
  await vi.waitFor(() => expect(screen.getByText('126h 59m')).toBeTruthy());

  // No figure runs over the line beside it.
  for (const figure of document.querySelectorAll('dl > div'))
    expect(figure.scrollWidth).toBeLessThanOrEqual(figure.clientWidth);
  const box = (node: Element) => node.getBoundingClientRect();
  const endPage = view.querySelector('[slot="end-page"]')!;
  return {
    paper: box(endPage),
    cover: box(endPage.querySelector('.book-cover-container')!.parentElement!),
    parts: [
      screen.getByRole('heading'),
      screen.getByText('Ada Reed'),
      ...endPage.querySelectorAll('dl > div'),
      screen.getByRole('button', { name: 'Finish' }),
    ].map(box),
  };
};

const expectInside = (paper: DOMRect, parts: DOMRect[]) => {
  for (const part of parts) {
    expect(part.top).toBeGreaterThanOrEqual(paper.top);
    expect(part.bottom).toBeLessThanOrEqual(paper.bottom);
    expect(part.left).toBeGreaterThanOrEqual(paper.left);
    expect(part.right).toBeLessThanOrEqual(paper.right);
  }
};

describe('BookEndPage in its page', () => {
  it.each([
    ['a phone', 390, 844],
    ['a small phone', 320, 568],
    ['half of a phone in a split view', 390, 422],
    ['a desktop window', 1280, 800],
  ])('shows the cover above the rest on %s', async (_, width, height) => {
    await page.viewport(width, Math.max(height, 568));
    const { paper, cover, parts } = await show(width, height);
    expectInside(paper, [cover, ...parts]);
    expect(cover.bottom).toBeLessThanOrEqual(parts[0]!.top);
    expect(cover.width / cover.height).toBeCloseTo(28 / 41, 1);
  });

  it.each([
    ['a phone on its side', 844, 390],
    ['a small phone on its side', 568, 320],
  ])('shows the cover beside the rest on %s', async (_, width, height) => {
    await page.viewport(width, height);
    const { paper, cover, parts } = await show(width, height);
    expectInside(paper, [cover, ...parts]);
    for (const part of parts) expect(cover.right).toBeLessThanOrEqual(part.left);
    expect(cover.width / cover.height).toBeCloseTo(28 / 41, 1);
  });

  it('takes the height it needs when scrolled', async () => {
    await page.viewport(390, 600);
    const { paper, cover, parts } = await show(390, 600, { flow: 'scrolled' });
    expectInside(paper, [cover, ...parts]);
    expect(cover.height).toBeCloseTo(224, 0);
  });
});
