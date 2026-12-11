/**
 * Book Details' title bar (#7908) draws its pin and close buttons 24px wide,
 * like the dialog's close button. Their hit areas reach DESIGN.md's 32px
 * minimum all the same.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { BookDetailHeader } from '@/components/metadata/BookDetailPanel';
import '@/styles/globals.css';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));

afterEach(() => cleanup());

// The extent, through the button's center, over which a tap lands on it.
const reach = (button: HTMLElement, axis: 'x' | 'y') => {
  const box = button.getBoundingClientRect();
  let hits = 0;
  for (let d = -40; d <= 40; d += 1) {
    const x = axis === 'x' ? box.left + box.width / 2 + d : box.left + box.width / 2;
    const y = axis === 'y' ? box.top + box.height / 2 + d : box.top + box.height / 2;
    if (document.elementFromPoint(x, y)?.closest('button') === button) hits += 1;
  }
  return hits;
};

it('gives the pin and close buttons a hit area of at least 32px each way', () => {
  render(
    <div className='pe-3 ps-2' style={{ width: 360 }}>
      <BookDetailHeader
        title='Book Details'
        isPinned={false}
        onTogglePin={vi.fn()}
        onClose={vi.fn()}
      />
    </div>,
  );
  const sizes = ['Pin Book Details', 'Close'].map((name) => {
    const button = screen.getByRole('button', { name });
    return `${name}: ${Math.min(reach(button, 'x'), reach(button, 'y')) >= 32 ? 'ok' : `${reach(button, 'x')}x${reach(button, 'y')}`}`;
  });
  expect(sizes).toEqual(['Pin Book Details: ok', 'Close: ok']);
});
