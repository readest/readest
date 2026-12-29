import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import JumpReturn from '@/app/reader/components/JumpReturn';
import WholePageButton from '@/app/reader/components/WholePageButton';
import { panelRenderers } from '@/app/reader/utils/pageOverflow';
import '@/styles/globals.css';

const h = vi.hoisted(() => ({
  view: Object.assign(new EventTarget(), {
    history: Object.assign(new EventTarget(), { canGoBack: true, canGoForward: false }),
    renderer: new EventTarget(),
  }),
  labels: {} as Record<string, string>,
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => h.labels[s] ?? s,
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: (select: (s: unknown) => unknown) =>
    select({ getView: () => h.view, viewStates: { book1: {} }, hoveredBookKey: '' }),
}));

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset['theme'];
  h.labels = {};
  panelRenderers.delete(h.view.renderer);
});

const LONG = 'A Forest of Bamboo: The Trouble with Nietzsche and the Will to Power';

// An iPhone-wide reader with the control laid out as in the app.
const renderAt = (dir: 'ltr' | 'rtl', from: string, width = 390) => {
  render(
    <div dir={dir} data-testid='reader' style={{ position: 'relative', width, height: 800 }}>
      <JumpReturn bookKey='book1' gridInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />
      <WholePageButton bookKey='book1' gridInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />
    </div>,
  );
  act(() => {
    h.view.dispatchEvent(new CustomEvent('reader-jump', { detail: { from, to: 'Chapter 6' } }));
  });
  const label = h.labels['Go Back'] ?? 'Go Back';
  return {
    reader: screen.getByTestId('reader').getBoundingClientRect(),
    back: screen.getByRole('button', { name: new RegExp(`^${label}`) }).getBoundingClientRect(),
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
    expect(back.height).toBe(48);
  });

  // A comic opened at a panel shows both in the same row.
  it.each(['ltr', 'rtl'] as const)('keeps clear of the whole page button (%s)', (dir) => {
    panelRenderers.add(h.view.renderer);
    const { reader, back, close } = renderAt(dir, LONG);
    const whole = screen.getByRole('button', { name: 'Show Whole Page' }).getBoundingClientRect();
    expect(whole.top).toBe(back.top);
    expect(whole.height).toBe(back.height);
    if (dir === 'ltr') {
      expect(whole.right).toBe(reader.right - 16);
      expect(whole.left - close.right).toBeGreaterThanOrEqual(8);
    } else {
      expect(whole.left).toBe(reader.left + 16);
      expect(close.left - whole.right).toBeGreaterThanOrEqual(8);
    }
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

  // A fraction of a pixel less and the label ends in an ellipsis: "Go Bac…".
  it.each(['ltr', 'rtl'] as const)('cuts the title only, not the label (%s)', (dir) => {
    const labelWidth = (title: string) => {
      renderAt(dir, title);
      const { width } = screen.getByText(/^Go Back/).getBoundingClientRect();
      cleanup();
      return width;
    };
    expect(labelWidth(LONG)).toBe(labelWidth('Chapter 1'));
  });

  // Go Forward in Tamil, with several books open side by side.
  it.each(['ltr', 'rtl'] as const)('keeps a long label off Close in a narrow cell (%s)', (dir) => {
    h.labels = { 'Go Back': 'முன்னோக்கி செல்லவும்' };
    const { back } = renderAt(dir, LONG, 200);
    const label = screen.getByText(/^முன்னோக்கி/).getBoundingClientRect();
    expect(label.left).toBeGreaterThanOrEqual(back.left);
    expect(label.right).toBeLessThanOrEqual(back.right);
    expect(back.height).toBe(48);
  });

  it('shows a short title in full', () => {
    renderAt('ltr', 'Chapter 1');
    const button = screen.getByRole('button', { name: 'Go Back · Chapter 1' });
    for (const part of button.children) {
      expect(part.scrollWidth).toBeLessThanOrEqual(part.clientWidth);
    }
  });
});

describe('JumpReturn under the pointer', () => {
  const hover = async (name: RegExp) => {
    renderAt('ltr', 'Chapter 1');
    const button = screen.getByRole('button', { name });
    await userEvent.hover(button);
    for (const animation of button.getAnimations()) animation.finish();
    return button;
  };

  // A fill behind the label alone covers only part of the bar.
  it('paints no box behind the label', async () => {
    const { backgroundColor, boxShadow } = getComputedStyle(await hover(/^Go Back/));
    expect({ backgroundColor, boxShadow }).toEqual({
      backgroundColor: 'rgba(0, 0, 0, 0)',
      boxShadow: 'none',
    });
  });

  it('lights Close as a circle inside the bar', async () => {
    const close = await hover(/^Close$/);
    const circle = close.getBoundingClientRect();
    const bar = close.parentElement!.getBoundingClientRect();
    expect(getComputedStyle(close).backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
    expect(circle.width).toBe(circle.height);
    expect(parseFloat(getComputedStyle(close).borderRadius)).toBeGreaterThanOrEqual(
      circle.width / 2,
    );
    expect(circle.top).toBeGreaterThan(bar.top);
    expect(circle.right).toBeLessThan(bar.right);
  });

  it('lifts the circle off the bar in a dark theme', async () => {
    document.documentElement.dataset['theme'] = 'default-dark';
    const close = await hover(/^Close$/);
    const lightness = (element: Element) => {
      const context = document.createElement('canvas').getContext('2d')!;
      context.fillStyle = getComputedStyle(element).backgroundColor;
      context.fillRect(0, 0, 1, 1);
      return context.getImageData(0, 0, 1, 1).data[0]!;
    };
    expect(lightness(close)).toBeGreaterThan(lightness(close.parentElement!) + 10);
  });

  // Close is tapped over a wider area than it is drawn.
  it.each(['ltr', 'rtl'] as const)('leaves the whole label to Go Back (%s)', (dir) => {
    const { back } = renderAt(dir, LONG);
    const x = dir === 'ltr' ? back.right - 1 : back.left + 1;
    const hit = document.elementFromPoint(x, back.top + back.height / 2)!;
    expect(hit.closest('button')!.textContent).toContain('Go Back');
  });

  it('rings the focused label in the text color', async () => {
    renderAt('ltr', 'Chapter 1');
    await userEvent.tab();
    const back = screen.getByRole('button', { name: /^Go Back/ });
    expect(document.activeElement).toBe(back);
    const { outlineColor, outlineStyle, color } = getComputedStyle(back);
    expect(outlineStyle).toBe('solid');
    expect(outlineColor).toBe(color);
  });
});
