import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import XRayView from '@/app/reader/components/notebook/XRayView';
import { XRay } from '@/services/xray/snapshot';
import { XRAY_ENTITY_TYPES } from '@/services/xray/types';
import '@/styles/globals.css';

const h = vi.hoisted(() => ({ xray: null as unknown }));

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ envConfig: {} }) }));
vi.mock('@/helpers/settings', () => ({ saveViewSettings: vi.fn() }));
vi.mock('@/services/xray/xrayService', async () => {
  const { create } = await import('zustand');
  return {
    useXRayStore: create(() => ({ updates: {}, revision: 0, lookup: null, isDocked: false })),
    getBookXRay: async () => h.xray,
    getBookMentions: async () => ({ count: 0, mentions: [] }),
    isXRayAvailable: () => true,
    useXRaySpoilerFree: () => true,
    openQuote: vi.fn(),
    openMention: vi.fn(),
    updateXRay: vi.fn(),
    stopXRayUpdate: vi.fn(),
    clearBookXRay: vi.fn(),
  };
});

afterEach(() => {
  cleanup();
  h.xray = null;
});

it('fits an X-Ray not built yet between the Notebook header and tab bar', async () => {
  await page.viewport(1024, 768);
  // The Notebook's column: header, the tab, tab bar.
  const { container } = render(
    <div className='flex flex-col' style={{ height: 600 }}>
      <header className='h-12 shrink-0'>X-Ray</header>
      <XRayView bookKey='hash-1' />
      <nav className='h-14 shrink-0'>Tabs</nav>
    </div>,
  );
  await act(async () => {});

  const column = container.firstElementChild!.getBoundingClientRect();
  const header = container.querySelector('header')!.getBoundingClientRect();
  const tabs = container.querySelector('nav')!.getBoundingClientRect();
  const message = screen.getByText('X-Ray uses only what you have read.').getBoundingClientRect();
  expect(tabs.bottom).toBeLessThanOrEqual(column.bottom);
  // Centred in what the header and tab bar leave.
  const free = (header.bottom + tabs.top) / 2;
  expect(Math.abs((message.top + message.bottom) / 2 - free)).toBeLessThan(60);
});

const xrayOfEverySection = (count: number) => {
  const xray = new XRay();
  xray.add({
    entities: XRAY_ENTITY_TYPES.flatMap((type) =>
      Array.from({ length: count }, (_, i) => ({
        name: `${type} ${i + 1}`,
        type,
        aliases: [],
        description: 'Seen in chapter one.',
        facts: [],
        quotes: [],
      })),
    ),
    relationships: [],
    events: [{ summary: 'They met', quotes: [] }],
  });
  return xray;
};

const scrollParentOf = (element: Element) => {
  let parent = element.parentElement!;
  while (!['auto', 'scroll'].includes(getComputedStyle(parent).overflowY)) {
    parent = parent.parentElement!;
  }
  return parent;
};

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));

/** Whether a tap at the middle of `element` lands on it. */
const isTappable = (element: Element) => {
  const { left, top, width, height } = element.getBoundingClientRect();
  return element.contains(document.elementFromPoint(left + width / 2, top + height / 2));
};

// A phone in landscape leaves the X-Ray tab less height than its filters take
// (#8270): on Android they wrapped onto five lines in a 244px Notebook; here
// four lines in a 330px one overflow by as much.
it('scrolls the filters away with the entries in a short Notebook', async () => {
  await page.viewport(800, 330);
  h.xray = xrayOfEverySection(12);
  const { container } = render(
    <div className='flex flex-col' style={{ width: 240, height: 330 }}>
      <header className='h-11 shrink-0'>X-Ray</header>
      <XRayView bookKey='hash-1' />
      <nav className='h-[52px] shrink-0'>Tabs</nav>
    </div>,
  );
  const row = await screen.findByRole('group', { name: 'X-Ray' });
  await act(async () => within(row).getByRole('button', { name: 'Objects 12' }).click());
  await act(nextFrame);

  expect(isTappable(container.querySelector('nav')!), 'the tab bar').toBe(true);
  const first = await screen.findByText('artifact 1');
  first.scrollIntoView({ block: 'nearest' });
  await act(nextFrame);
  expect(isTappable(first), 'the first entry').toBe(true);
  // The list's virtualized end renders once scrolled to.
  const scrollArea = scrollParentOf(first);
  scrollArea.scrollTop = scrollArea.scrollHeight;
  await act(nextFrame);
  expect(isTappable(await screen.findByText('artifact 12')), 'the last entry').toBe(true);
  // The update stays below the list, clear of the tab bar.
  const update = screen.getByRole('button', { name: 'Update X-Ray' });
  expect(isTappable(update), 'Update X-Ray').toBe(true);
});

it('scrolls the filters from their first frame in a short Notebook', async () => {
  await page.viewport(800, 330);
  h.xray = xrayOfEverySection(12);
  const { container } = render(
    <div className='flex flex-col' style={{ width: 240, height: 330 }}>
      <header className='h-11 shrink-0'>X-Ray</header>
      <XRayView bookKey='hash-1' />
      <nav className='h-[52px] shrink-0'>Tabs</nav>
    </div>,
  );
  // Checked as the filters appear, before the browser paints that frame,
  // which would otherwise draw them over the Update row.
  const scrollable = await new Promise<boolean>((resolve) => {
    const observer = new MutationObserver(() => {
      const filters = screen.queryByRole('group', { name: 'X-Ray' });
      if (!filters) return;
      observer.disconnect();
      let parent = filters.parentElement;
      while (parent && parent !== container && getComputedStyle(parent).overflowY !== 'auto') {
        parent = parent.parentElement;
      }
      resolve(!!parent && parent !== container && parent.scrollHeight > parent.clientHeight);
    });
    observer.observe(container, { childList: true, subtree: true });
  });
  expect(scrollable, 'the filters in a scrolling area').toBe(true);
});

it('keeps the filters in place while the entries scroll in a tall Notebook', async () => {
  await page.viewport(1024, 768);
  h.xray = xrayOfEverySection(30);
  render(
    <div className='flex flex-col' style={{ width: 280, height: 600 }}>
      <XRayView bookKey='hash-1' />
    </div>,
  );
  const search = await screen.findByRole('searchbox', { name: 'Search' });
  const top = search.getBoundingClientRect().top;
  const entry = await screen.findByText('character 1');
  const list = entry.closest('[data-virtuoso-scroller]')!;
  list.scrollTop = 600;
  await act(nextFrame);
  expect(list.scrollTop).toBeGreaterThan(0);
  expect(search.getBoundingClientRect().top).toBe(top);
});

it('shows every X-Ray section in a narrow Notebook', async () => {
  await page.viewport(1024, 768);
  const xray = new XRay();
  xray.add({
    entities: XRAY_ENTITY_TYPES.map((type) => ({
      name: type,
      type,
      aliases: [],
      description: '',
      facts: [],
      quotes: [],
    })),
    relationships: [],
    events: [{ summary: 'They met', quotes: [] }],
  });
  h.xray = xray;
  render(
    <div className='flex flex-col' style={{ width: 280, height: 600 }}>
      <XRayView bookKey='hash-1' />
    </div>,
  );

  const row = await screen.findByRole('group', { name: 'X-Ray' });
  const sections = within(row).getAllByRole('button');
  expect(sections).toHaveLength(XRAY_ENTITY_TYPES.length + 1);
  const { left, right } = row.getBoundingClientRect();
  for (const section of sections) {
    const rect = section.getBoundingClientRect();
    expect(rect.left, section.textContent!).toBeGreaterThanOrEqual(left);
    expect(rect.right, section.textContent!).toBeLessThanOrEqual(right);
  }
});

// An entry's description and facts are what a reader opens it for. They read
// at the Notebook's size, as its name does: 14px, where 12px was hard to read
// in Chinese, and 16px on a phone, where the Notebook's text is larger.
it.each([
  [1024, 14],
  [390, 16],
])("reads an entry's description and facts at the Notebook's size, %ipx wide", async (width, px) => {
  await page.viewport(width, 768);
  const xray = new XRay();
  xray.add({
    entities: [
      {
        name: '四阿哥',
        type: 'character',
        aliases: [],
        description: '清朝皇子，住在阿哥所。',
        facts: [{ key: '身份', value: '皇子' }],
        quotes: [],
      },
    ],
    relationships: [],
    events: [],
  });
  h.xray = xray;
  // The Notebook's own text size.
  render(
    <div className='flex flex-col text-base sm:text-sm' style={{ width: 280, height: 600 }}>
      <XRayView bookKey='hash-1' />
    </div>,
  );
  const name = await screen.findByText('四阿哥');
  await act(async () => name.click());
  const size = (text: string) => parseFloat(getComputedStyle(screen.getByText(text)).fontSize);
  expect(size('清朝皇子，住在阿哥所。'), 'the description').toBe(px);
  expect(size('身份: 皇子'), 'a fact').toBe(px);
});
