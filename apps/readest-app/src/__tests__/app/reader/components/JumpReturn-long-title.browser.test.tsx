import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import JumpReturn from '@/app/reader/components/JumpReturn';
import '@/styles/globals.css';

const h = vi.hoisted(() => ({
  view: Object.assign(new EventTarget(), {
    history: Object.assign(new EventTarget(), { canGoBack: true, canGoForward: false }),
  }),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: (select: (s: unknown) => unknown) =>
    select({ getView: () => h.view, viewStates: { book1: {} }, hoveredBookKey: '' }),
}));

afterEach(cleanup);

const LONG = 'A Forest of Bamboo: The Trouble with Nietzsche and the Will to Power';

// An iPhone-wide reader with the control laid out as in the app.
const renderAt = (dir: 'ltr' | 'rtl', from: string) => {
  render(
    <div dir={dir} data-testid='reader' style={{ position: 'relative', width: 390, height: 800 }}>
      <JumpReturn bookKey='book1' gridInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />
    </div>,
  );
  act(() => {
    h.view.dispatchEvent(new CustomEvent('reader-jump', { detail: { from, to: 'Chapter 6' } }));
  });
  return {
    reader: screen.getByTestId('reader').getBoundingClientRect(),
    back: screen.getByRole('button', { name: /^Go Back/ }).getBoundingClientRect(),
    close: screen.getByRole('button', { name: 'Close' }).getBoundingClientRect(),
  };
};

describe('JumpReturn with a long chapter title', () => {
  it.each(['ltr', 'rtl'] as const)('keeps Close on screen (%s)', (dir) => {
    const { reader, back, close } = renderAt(dir, LONG);
    expect(close.left).toBeGreaterThanOrEqual(reader.left);
    expect(close.right).toBeLessThanOrEqual(reader.right);
    expect(back.left).toBeGreaterThanOrEqual(reader.left);
    expect(back.right).toBeLessThanOrEqual(reader.right);
    // The title is cut, not wrapped: the pill stays one row tall.
    expect(back.height).toBe(close.height);
  });

  // An Arabic UI over an English book, and the reverse.
  it.each([
    ['rtl', LONG],
    ['ltr', 'غابة من الخيزران: المشكلة مع نيتشه وإرادة القوة في زمن التحولات الكبرى'],
  ] as const)('cuts a title in the other script at its end (%s)', (dir, title) => {
    renderAt(dir, title);
    const line = screen.getByText((text) => text.includes(title));
    const text = line.firstChild as Text;
    const start = text.data.indexOf(title);
    const range = document.createRange();
    range.setStart(text, start);
    range.setEnd(text, start + 1);
    const first = range.getBoundingClientRect();
    const box = line.getBoundingClientRect();
    expect(line.scrollWidth).toBeGreaterThan(line.clientWidth);
    expect(first.left).toBeGreaterThanOrEqual(box.left - 0.5);
    expect(first.right).toBeLessThanOrEqual(box.right + 0.5);
  });

  it('shows a short title in full', () => {
    renderAt('ltr', 'Chapter 1');
    const button = screen.getByRole('button', { name: 'Go Back · Chapter 1' });
    for (const part of button.children) {
      expect(part.scrollWidth).toBeLessThanOrEqual(part.clientWidth);
    }
  });
});
