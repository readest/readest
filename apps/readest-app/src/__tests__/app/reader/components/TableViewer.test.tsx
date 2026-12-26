import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

vi.mock('@/hooks/useKeyDownActions', () => ({
  useKeyDownActions: vi.fn(),
}));

import TableViewer from '@/app/reader/components/TableViewer';

const insets = { top: 0, right: 0, bottom: 0, left: 0 };

describe('TableViewer', () => {
  afterEach(() => {
    cleanup();
  });

  // The table markup is copied out of the book document into the app window,
  // so anything executable in it must be dropped on the way in.
  it('renders the table without anything executable', () => {
    const html =
      '<table><tr><td colspan="2" style="color: red">cell' +
      '<img src="blob:http://localhost/abc" onerror="window.__pwned=1">' +
      '<svg onload="window.__pwned=2"></svg><script>window.__pwned=3</script>' +
      '<iframe srcdoc="<script>parent.__pwned=4</script>"></iframe></td></tr></table>';
    const { container } = render(
      <TableViewer gridInsets={insets} html={html} isDarkMode={false} onClose={vi.fn()} />,
    );

    const cell = container.querySelector('td');
    expect(cell?.getAttribute('colspan')).toBe('2');
    expect(cell?.getAttribute('style')).toContain('color');
    expect(container.querySelector('img')?.getAttribute('src')).toBe('blob:http://localhost/abc');
    expect(container.querySelector('[onerror], [onload], script, iframe')).toBeNull();
  });

  // The table's place on screen, from its transform: a point `p` from its
  // centre is drawn at centre + offset + scale * p.
  const placeOf = (content: HTMLElement) => {
    const m = content.style.transform.match(
      /scale\(([\d.]+)\) translate\(([-\d.e]+)px, ([-\d.e]+)px\)/,
    );
    const scale = Number(m![1]);
    return { scale, x: Number(m![2]) * scale, y: Number(m![3]) * scale };
  };
  // Where a point of the table is drawn, from the centre of the screen.
  const drawnAt = (content: HTMLElement, p: { x: number; y: number }) => {
    const { scale, x, y } = placeOf(content);
    return { x: x + scale * p.x, y: y + scale * p.y };
  };

  const open = () => {
    const onClose = vi.fn();
    const view = render(
      <TableViewer
        gridInsets={insets}
        html='<table><tr><td>cell</td></tr></table>'
        isDarkMode={false}
        onClose={onClose}
      />,
    );
    const container = view.getByLabelText('Table viewer');
    // The screen, 400 x 800, with its centre at (200, 400).
    container.getBoundingClientRect = () => new DOMRect(0, 0, 400, 800);
    const content = view.container.querySelector<HTMLElement>('.table-viewer-content')!;
    return { container, content, onClose, view };
  };
  // Moves dispatched together in one act(), so they share one render.
  const touchMove = (list: ReturnType<typeof touches>) => {
    const event = new Event('touchmove', { bubbles: true });
    Object.defineProperty(event, 'touches', { value: list });
    return event;
  };
  // How far the table overflows its box, which jsdom doesn't lay out, and
  // where it is scrolled to, in whole pixels if the browser rounds it.
  const overflows = (content: HTMLElement, by: { x: number; y: number }, round = false) => {
    const at = { x: 0, y: 0 };
    const to = (value: number) => (round ? Math.round(value) : value);
    Object.defineProperty(content, 'scrollWidth', { value: by.x });
    Object.defineProperty(content, 'scrollHeight', { value: by.y });
    Object.defineProperty(content, 'scrollLeft', {
      get: () => at.x,
      set: (value: number) => (at.x = to(value)),
    });
    Object.defineProperty(content, 'scrollTop', {
      get: () => at.y,
      set: (value: number) => (at.y = to(value)),
    });
    return at;
  };
  const touches = (...points: [number, number][]) =>
    points.map(([clientX, clientY], identifier) => ({ clientX, clientY, identifier }));

  it('leaves two fingers to the table, and one to its scrolling until zoomed in', () => {
    const { container, content, view } = open();
    expect(container.style.touchAction).toBe('pan-x pan-y');
    expect(content.style.touchAction).toBe('');
    fireEvent.click(view.getByLabelText('Zoom In'));
    expect(content.style.touchAction).toBe('none');
  });

  it('zooms in by a pinch where the fingers are', () => {
    const { container, content } = open();
    // The fingers are 100 px right of and 50 px above the centre.
    fireEvent.touchStart(container, { touches: touches([300, 300], [300, 400]) });
    // A phone sends more than one move per frame, before the view is drawn again.
    act(() => {
      container.dispatchEvent(touchMove(touches([300, 275], [300, 425])));
      container.dispatchEvent(touchMove(touches([300, 250], [300, 450])));
    });

    expect(placeOf(content).scale).toBeCloseTo(2);
    const under = drawnAt(content, { x: 100, y: -50 });
    expect(under.x).toBeCloseTo(100);
    expect(under.y).toBeCloseTo(-50);
  });

  it('keeps the table under the fingers when one of them stays put', () => {
    const { container, content } = open();
    fireEvent.touchStart(container, { touches: touches([100, 400], [200, 400]) });
    act(() => {
      container.dispatchEvent(touchMove(touches([100, 400], [250, 400])));
      container.dispatchEvent(touchMove(touches([100, 400], [300, 400])));
    });

    // Twice as far apart: the part of the table under each finger stays under it.
    expect(placeOf(content).scale).toBeCloseTo(2);
    for (const [from, to] of [
      [-100, -100],
      [0, 100],
    ]) {
      expect(drawnAt(content, { x: from!, y: 0 }).x).toBeCloseTo(to!);
    }
  });

  it('zooms by a pinch that starts with both fingers on one spot once they are apart', () => {
    const { container, content } = open();
    fireEvent.touchStart(container, { touches: touches([200, 400], [200, 400]) });
    fireEvent.touchMove(container, { touches: touches([200, 400], [200, 400]) });
    fireEvent.touchMove(container, { touches: touches([175, 400], [225, 400]) });
    expect(placeOf(content).scale).toBe(1);

    fireEvent.touchMove(container, { touches: touches([150, 400], [250, 400]) });
    expect(placeOf(content).scale).toBeCloseTo(2);
  });

  it('carries on the pinch with the two fingers left when a third lifts', () => {
    const { container, content } = open();
    fireEvent.touchStart(container, { touches: touches([150, 400], [250, 400]) });
    fireEvent.touchMove(container, { touches: touches([100, 400], [300, 400]) });
    fireEvent.touchStart(container, { touches: touches([100, 400], [300, 400], [200, 600]) });
    fireEvent.touchEnd(container, { touches: touches([300, 400], [200, 600]) });
    const before = drawnAt(content, { x: 25, y: 50 });
    fireEvent.touchMove(container, { touches: touches([301, 400], [200, 600]) });

    // One finger moved 1 px, the point between them half that: so does the table.
    expect(Math.abs(drawnAt(content, { x: 25, y: 50 }).x - before.x)).toBeLessThan(1);
  });

  it('moves the table with one finger once zoomed in, and stays open', () => {
    const { container, content, onClose, view } = open();
    fireEvent.click(view.getByLabelText('Zoom In'));
    const before = placeOf(content);

    fireEvent.touchStart(container, { touches: touches([300, 400]) });
    fireEvent.touchMove(container, { touches: touches([200, 350]) });
    fireEvent.touchEnd(container, { touches: [] });
    fireEvent.click(content.parentElement!);

    expect(placeOf(content).x).toBeCloseTo(before.x - 100);
    expect(placeOf(content).y).toBeCloseTo(before.y - 50);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('scrolls a wide table to its clipped cells with one finger before moving it', () => {
    const { container, content, view } = open();
    const scrolled = overflows(content, { x: 300, y: 0 });
    for (let i = 0; i < 10; i++) fireEvent.click(view.getByLabelText('Zoom In'));
    const { scale, x } = placeOf(content);

    fireEvent.touchStart(container, { touches: touches([300, 400]) });
    fireEvent.touchMove(container, { touches: touches([100, 400]) });
    expect(scrolled.x).toBeCloseTo(200 / scale);
    expect(placeOf(content).x).toBeCloseTo(x);

    // Past the last column, the finger moves the table itself.
    fireEvent.touchMove(container, { touches: touches([-1000, 400]) });
    expect(scrolled.x).toBe(300);
    expect(placeOf(content).x).toBeCloseTo(x - (1100 - (300 - 200 / scale) * scale));
  });

  it('adds up slow moves of one finger that each scroll less than a pixel', () => {
    const { container, content, view } = open();
    const scrolled = overflows(content, { x: 300, y: 0 }, true);
    for (let i = 0; i < 20; i++) fireEvent.click(view.getByLabelText('Zoom In'));
    const { scale, x } = placeOf(content);
    expect(scale).toBeCloseTo(3);

    fireEvent.touchStart(container, { touches: touches([300, 400]) });
    for (let i = 1; i <= 18; i++)
      fireEvent.touchMove(container, { touches: touches([300 - i, 400]) });
    expect(scrolled.x).toBe(Math.round(18 / scale));
    expect(Math.abs(placeOf(content).x - x)).toBeLessThan(scale);
  });

  it('moves the table a pixel a move where it has nothing to scroll', () => {
    const { container, content, view } = open();
    overflows(content, { x: 300, y: 0 }, true);
    for (let i = 0; i < 20; i++) fireEvent.click(view.getByLabelText('Zoom In'));

    fireEvent.touchStart(container, { touches: touches([300, 400]) });
    const moved = [1, 2, 3, 4, 5, 6].map((i) => {
      const { y } = placeOf(content);
      fireEvent.touchMove(container, { touches: touches([300, 400 + i]) });
      return placeOf(content).y - y;
    });
    moved.forEach((dy) => expect(dy).toBeCloseTo(1));
  });

  it('scrolls a right-to-left table to its clipped cells on the left', () => {
    const { container, content, view } = open();
    content.style.direction = 'rtl';
    const scrolled = overflows(content, { x: 300, y: 0 });
    for (let i = 0; i < 10; i++) fireEvent.click(view.getByLabelText('Zoom In'));
    const { scale, x } = placeOf(content);

    fireEvent.touchStart(container, { touches: touches([100, 400]) });
    fireEvent.touchMove(container, { touches: touches([300, 400]) });
    expect(scrolled.x).toBeCloseTo(-200 / scale);
    expect(placeOf(content).x).toBeCloseTo(x);

    // Back past where it started, the finger moves the table itself.
    fireEvent.touchMove(container, { touches: touches([0, 400]) });
    expect(scrolled.x).toBe(0);
    expect(placeOf(content).x).toBeCloseTo(x - 100);
  });

  it('keeps the cell a touch starts on', () => {
    const { container, content, view } = open();
    fireEvent.click(view.getByLabelText('Zoom In'));
    const cell = content.querySelector('td');
    fireEvent.touchStart(container, { touches: touches([300, 400]) });
    expect(content.style.cursor).toBe('grabbing');
    expect(content.querySelector('td')).toBe(cell);
  });

  it('lets go of the table when the system takes the touch', () => {
    const { container, content, view } = open();
    fireEvent.click(view.getByLabelText('Zoom In'));
    fireEvent.touchStart(container, { touches: touches([300, 400]) });
    fireEvent.touchCancel(container, { touches: [] });

    expect(content.style.cursor).toBe('grab');
  });

  it('zooms with Ctrl and the wheel where the pointer is', () => {
    const { container, content } = open();
    for (let i = 0; i < 5; i++) {
      act(() => {
        fireEvent.wheel(container, { deltaY: -100, ctrlKey: true, clientX: 50, clientY: 700 });
      });
    }

    expect(placeOf(content).scale).toBeCloseTo(1.5);
    const under = drawnAt(content, { x: -150, y: 300 });
    expect(under.x).toBeCloseTo(-150);
    expect(under.y).toBeCloseTo(300);
  });

  // Windows can be set to scroll a page per notch, and Firefox counts in lines.
  it.each([
    ['lines', 1, -3],
    ['pages', 2, -1],
  ])('zooms by the same step for a wheel that counts in %s', (_unit, deltaMode, deltaY) => {
    const { container, content } = open();
    act(() => {
      fireEvent.wheel(container, { deltaY, deltaMode, ctrlKey: true, clientX: 50, clientY: 700 });
    });

    expect(placeOf(content).scale).toBeCloseTo(1.1);
  });

  // Chromium turns a touchpad pinch into many small Ctrl+wheel steps (#9107).
  it('follows a touchpad pinch instead of jumping to the largest zoom', () => {
    const { container, content } = open();
    for (let i = 0; i < 30; i++) {
      act(() => {
        fireEvent.wheel(container, { deltaY: -2, ctrlKey: true, clientX: 50, clientY: 700 });
      });
    }

    expect(placeOf(content).scale).toBeCloseTo(1.6);
  });
});
