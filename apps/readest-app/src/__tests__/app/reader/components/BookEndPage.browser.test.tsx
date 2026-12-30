/**
 * The page after a book's last one (#9643) in the renderer's own page, which
 * cuts off what doesn't fit: Finish has to be on it at every size.
 */
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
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

const show = async (width: number, height: number, { flow = 'paginated', sequel = false } = {}) => {
  const book = {
    hash: 'hash1',
    title: TITLE,
    author: 'Ada Reed',
    format: 'EPUB',
    createdAt: 1,
    updatedAt: 1,
  } as Book;
  const inSeries = (number: number, values = {}) =>
    ({ ...book, ...values, metadata: { series: 'Harbours', seriesIndex: number } }) as Book;
  useLibraryStore
    .getState()
    .setLibrary(sequel ? [inSeries(1), inSeries(2, { hash: 'hash2', title: 'Two' })] : [book]);

  const el = document.createElement('foliate-paginator') as Renderer;
  el.style.cssText = `position: absolute; left: 0; top: 0; width: ${width}px; height: ${height}px`;
  document.body.append(el);
  paginator = el;
  // The reader's margins above and below the text.
  for (const [name, value] of Object.entries({
    'margin-top': '44px',
    'margin-bottom': '44px',
    flow,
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
  await vi.waitFor(() => expect(screen.getByText('126h 59m · 1 days')).toBeTruthy());

  const box = (node: Element) => node.getBoundingClientRect();
  const button = screen.getByRole('button', { name: 'Finish' });
  return {
    paper: box(view.querySelector('[slot="end-page"]')!),
    ring: box(button.firstElementChild!),
    button: box(button),
    heading: box(screen.getByRole('heading')),
    details: box(screen.getByText(TITLE).parentElement!),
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

// The card of the next book: a cover of 78 px in its padding, 24 px up.
const CARD_HEIGHT = 128;

describe('BookEndPage in its page', () => {
  it.each([
    ['a phone', 390, 844],
    ['a small phone', 320, 568],
    ['half of a phone in a split view', 390, 422],
    ['the default book window', 800, 600],
    ['a desktop window', 1280, 800],
  ])('shows one round button between its heading and the title on %s', async (_, width, height) => {
    await page.viewport(width, Math.max(height, 568));
    const { paper, ring, button, heading, details } = await show(width, height);
    expectInside(paper, [heading, button, details]);
    expect(ring.width).toBeCloseTo(ring.height, 0);
    expect(ring.height).toBeGreaterThan(80);
    expect(heading.bottom).toBeLessThanOrEqual(button.top);
    expect(button.bottom).toBeLessThanOrEqual(details.top);
  });

  it.each([
    ['a phone on its side', 844, 390],
    ['a small phone on its side', 568, 320],
  ])('shows the button beside the rest on %s', async (_, width, height) => {
    await page.viewport(width, height);
    const { paper, ring, button, heading, details } = await show(width, height);
    expectInside(paper, [heading, button, details]);
    expect(ring.width).toBeCloseTo(ring.height, 0);
    for (const part of [heading, details]) expect(button.right).toBeLessThanOrEqual(part.left);
    // In the middle of the page, as the rest is, and no taller than ring and label.
    expect(button.top + button.bottom).toBeCloseTo(paper.top + paper.bottom, 0);
    expect(button.height - ring.height).toBeLessThan(48);
  });

  it.each([
    ['the default book window', 800, 600],
    ['a phone', 390, 844],
    ['a phone on its side', 844, 390],
    ['a small phone on its side', 568, 320],
  ])('leaves room for the card of the next book on %s', async (_, width, height) => {
    await page.viewport(width, height);
    const { ring, button, heading, details } = await show(width, height, { sequel: true });
    for (const part of [heading, button, details])
      expect(part.bottom).toBeLessThan(height - CARD_HEIGHT);
    expect(ring.width).toBeCloseTo(ring.height, 0);
    // Still a full touch target.
    expect(ring.height).toBeGreaterThanOrEqual(44);
  });

  it('leaves room for the card of the next book when scrolled', async () => {
    await page.viewport(800, 600);
    const { paper, details } = await show(800, 600, { flow: 'scrolled', sequel: true });
    expect(paper.bottom - details.bottom).toBeGreaterThan(CARD_HEIGHT);
  });

  it('takes the height it needs when scrolled', async () => {
    await page.viewport(390, 600);
    const { paper, ring, button, heading, details } = await show(390, 600, { flow: 'scrolled' });
    expectInside(paper, [heading, button, details]);
    expect(ring.height).toBeCloseTo(176, 0);
  });
});
