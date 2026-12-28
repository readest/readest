/**
 * The pinned image (#9843) in real layout: moving, resizing, zooming and
 * panning all read the panel's box and its cell, which jsdom can only fake.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { page } from 'vitest/browser';
import { hasReaderOverlay } from '@/app/reader/utils/readerOverlay';
import { eventDispatcher } from '@/utils/event';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));

const { default: PinnedImage } = await import('@/app/reader/components/PinnedImage');
await import('@/styles/globals.css');

const PADDING = 10;
const CELL = { w: 1000, h: 800 };
const insets = { top: 0, right: 0, bottom: 0, left: 0 };
const src = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><rect width="400" height="200" fill="teal"/></svg>',
)}`;

const renderInCell = (dir: 'ltr' | 'rtl' = 'ltr', bookKey = 'book') => {
  const onClose = vi.fn();
  render(
    <div dir={dir} data-cell style={{ position: 'relative', width: CELL.w, height: CELL.h }}>
      <PinnedImage
        bookKey={bookKey}
        image={{ src, alt: 'A map', ratio: 2, style: {} }}
        gridInsets={insets}
        onClose={onClose}
      />
    </div>,
  );
  const panel = screen.getByRole('group', { name: 'A map' });
  const image = screen.getByRole<HTMLImageElement>('img', { name: 'A map' });
  const area = image.parentElement!.parentElement!;
  const titleRow = screen.getByRole('button', { name: 'Close' }).parentElement!;
  const grip = panel.lastElementChild as HTMLElement;
  return { cell: panel.parentElement!, panel, image, area, titleRow, grip, onClose };
};

// Synthetic pointers can't be captured.
const drag = (el: HTMLElement, dx: number, dy: number, pointerType = 'touch') => {
  el.setPointerCapture = () => {};
  const { left, top } = el.getBoundingClientRect();
  const at = (x: number, y: number) => ({
    clientX: left + x,
    clientY: top + y,
    pointerId: 1,
    pointerType,
    button: 0,
    buttons: 1,
  });
  fireEvent.pointerDown(el, at(5, 5));
  fireEvent.pointerMove(el, at(5 + dx, 5 + dy));
  fireEvent.pointerUp(el, at(5 + dx, 5 + dy));
};

const boxIn = (panel: HTMLElement, cell: HTMLElement) => {
  const p = panel.getBoundingClientRect();
  const c = cell.getBoundingClientRect();
  return { x: p.left - c.left, y: p.top - c.top, w: p.width, h: p.height };
};

beforeAll(async () => {
  await page.viewport(1100, 900);
});
afterEach(cleanup);

describe('PinnedImage', () => {
  it('opens in the top corner of the book, in the shape of the image', () => {
    const { panel, cell, area } = renderInCell();
    const box = boxIn(panel, cell);
    expect(box.x + box.w).toBeCloseTo(CELL.w - PADDING, 0);
    expect(box.y).toBeLessThan(80);
    expect(area.clientWidth / area.clientHeight).toBeCloseTo(2, 1);
  });

  it.each(['ltr', 'rtl'] as const)('moves by its title row and stays in the book (%s)', (dir) => {
    const { panel, cell, titleRow } = renderInCell(dir);
    const start = boxIn(panel, cell);
    drag(titleRow, -200, 150);
    const moved = boxIn(panel, cell);
    expect(moved.x).toBeCloseTo(start.x - 200, 0);
    expect(moved.y).toBeCloseTo(start.y + 150, 0);
    expect(moved.w).toBeCloseTo(start.w, 0);

    drag(titleRow, -5000, 5000);
    const cornered = boxIn(panel, cell);
    expect(cornered.x).toBeCloseTo(PADDING, 0);
    expect(cornered.y + cornered.h).toBeCloseTo(CELL.h - PADDING, 0);
  });

  it('gets larger and smaller by its corner', () => {
    const { panel, cell, titleRow, grip } = renderInCell();
    drag(titleRow, -400, 0);
    const start = boxIn(panel, cell);
    drag(grip, 120, 90);
    const larger = boxIn(panel, cell);
    expect(larger.w).toBeCloseTo(start.w + 120, 0);
    expect(larger.h).toBeCloseTo(start.h + 90, 0);

    drag(grip, -2000, -2000);
    const smallest = boxIn(panel, cell);
    expect(smallest.w).toBeLessThan(start.w);
    expect(smallest.w).toBeGreaterThanOrEqual(150);
    expect(smallest.h).toBeGreaterThanOrEqual(150);
  });

  it('zooms around the middle and pans with the mouse', () => {
    const { area } = renderInCell();
    const zoomOut = screen.getByRole<HTMLButtonElement>('button', { name: 'Zoom Out' });
    expect(zoomOut.disabled).toBe(true);
    expect(area.scrollWidth).toBe(area.clientWidth);

    fireEvent.click(screen.getByRole('button', { name: 'Zoom In' }));
    expect(area.scrollWidth / area.clientWidth).toBeCloseTo(1.5, 1);
    expect(area.scrollLeft + area.clientWidth / 2).toBeCloseTo(area.scrollWidth / 2, -0.5);

    const { scrollLeft, scrollTop } = area;
    drag(area, -30, -15, 'mouse');
    expect(area.scrollLeft).toBeCloseTo(scrollLeft + 30, 0);
    expect(area.scrollTop).toBeCloseTo(scrollTop + 15, 0);

    fireEvent.click(zoomOut);
    expect(area.scrollWidth).toBe(area.clientWidth);
    expect(zoomOut.disabled).toBe(true);
  });

  // An open dialog or menu holds animated page turns back; this must not.
  it('is no overlay that keeps the page from turning', () => {
    renderInCell();
    expect(hasReaderOverlay()).toBe(false);
  });

  it('closes by its button', () => {
    const { onClose } = renderInCell();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('says when it has changed, also when it has closed', async () => {
    // The panels of the tests above say so too, a moment after they closed.
    const changed = vi.fn();
    const listener = (event: CustomEvent) => {
      if (event.detail.bookKey === 'changing') changed();
    };
    eventDispatcher.on('pinned-image-changed', listener);
    try {
      const { titleRow } = renderInCell('ltr', 'changing');
      await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
      drag(titleRow, -50, 50);
      await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
      cleanup();
      await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(3));
    } finally {
      eventDispatcher.off('pinned-image-changed', listener);
    }
  });
});
