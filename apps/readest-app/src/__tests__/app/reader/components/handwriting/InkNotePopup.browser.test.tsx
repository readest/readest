import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import InkNotePopup from '@/app/reader/components/handwriting/InkNotePopup';
import type { PlacedNote } from '@/app/reader/utils/inkNotes';
import type { InkPoint } from '@/services/handwriting/model';

await import('@/styles/globals.css');

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/context/EnvContext', () => ({ useEnv: () => ({ appService: {} }) }));

const root = document.documentElement;
afterEach(() => {
  cleanup();
  root.removeAttribute('data-eink');
  root.removeAttribute('data-theme');
});

const CELL = { left: 0, top: 0, width: 390, height: 700 };
const INSETS = { top: 44, right: 0, bottom: 34, left: 0 };

/** A folded note of `lines` lines, `width` line heights wide, with its mark at `top`. */
const noteAt = (top: number, side: 'L' | 'R' = 'R', lines = 3, width = 8) => {
  const strokes = Array.from({ length: lines }, (_, i) => ({
    id: `s${i}`,
    color: '#1a1a1a',
    width: 0.01,
    anchor: 'epubcfi(/6/4!/4/2/1:5)',
    shape: `note${side}` as const,
    points: [
      [1, i * 1.5],
      [1 + width, i * 1.5 + 1],
    ] as InkPoint[],
  }));
  const rect = { left: side === 'R' ? 368 : 4, top, width: 18, height: 18 };
  return { id: 'n', strokes, rect, folded: true, frame: { side } } as unknown as PlacedNote;
};

const show = async (note: PlacedNote) => {
  await page.viewport(CELL.width, CELL.height);
  const onClose = vi.fn();
  render(
    <div style={{ position: 'fixed', inset: 0 }}>
      <InkNotePopup note={note} cellRect={CELL} gridInsets={INSETS} onClose={onClose} />
    </div>,
  );
  const box = screen.getByRole('dialog').getBoundingClientRect();
  return { box, onClose };
};

describe('a folded margin note, opened', () => {
  it.each([
    ['under a mark at the top', 90, 'R'],
    ['over a mark at the bottom', 640, 'R'],
    ['at the other side', 300, 'L'],
  ] as const)('shows all of it %s, clear of the mark', async (_name, top, side) => {
    const { box } = await show(noteAt(top, side));
    expect(box.width).toBeGreaterThan(100);
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(CELL.width);
    expect(box.top).toBeGreaterThanOrEqual(INSETS.top);
    expect(box.bottom).toBeLessThanOrEqual(CELL.height - INSETS.bottom);
    expect(box.bottom <= top || box.top >= top + 18, 'the mark shows').toBe(true);
    expect(side === 'R' ? CELL.width - box.right : box.left, 'by its margin').toBeLessThan(20);
  });

  it('shrinks a note longer or wider than the space it has', async () => {
    const { box } = await show(noteAt(300, 'R', 40, 30));
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(CELL.width);
    expect(box.top).toBeGreaterThanOrEqual(318);
    expect(box.bottom).toBeLessThanOrEqual(CELL.height - INSETS.bottom);
    const svg = screen.getByRole('dialog').querySelector('svg')!.getBoundingClientRect();
    expect(svg.bottom).toBeLessThanOrEqual(box.bottom);
    expect(svg.right).toBeLessThanOrEqual(box.right);
  });

  it('closes on a tap anywhere and on Escape', async () => {
    const { onClose } = await show(noteAt(300));
    fireEvent.click(document.elementFromPoint(20, 600)!);
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it.each([
    'default-light',
    'default-dark',
  ])('is on white paper with a border, %s', async (theme) => {
    root.setAttribute('data-theme', theme);
    root.setAttribute('data-eink', 'true');
    await show(noteAt(300));
    const paper = getComputedStyle(screen.getByRole('dialog').firstElementChild!);
    expect(paper.backgroundColor).toBe('rgb(255, 255, 255)');
    expect(paper.borderTopWidth).toBe('1px');
    expect(getComputedStyle(screen.getByRole('dialog')).boxShadow).toMatch(
      /^none$|rgba\(0, 0, 0, 0\)/,
    );
  });
});
