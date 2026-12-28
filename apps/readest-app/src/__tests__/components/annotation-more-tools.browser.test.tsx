/**
 * The selection toolbar's More panel, laid out by the browser: it stays in the
 * book cell, clear of the toolbar, and shows its tools without cutting a label.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

import '@/styles/globals.css';
import '@/utils/time';
import type { PositionDir } from '@/utils/sel';

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: null }),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));
vi.mock('@/hooks/useResponsiveSize', () => ({
  useResponsiveSize: (n: number) => n,
  useDefaultIconSize: () => 20,
}));

import AnnotationPopup from '@/app/reader/components/annotator/AnnotationPopup';
import { annotationToolButtons } from '@/app/reader/components/annotator/AnnotationTools';

const CELL = { width: 390, height: 640 };
const GAP = 8;

const tools = (count: number, label?: string) =>
  annotationToolButtons
    .slice(0, count)
    .map((tool) => ({ tooltipText: label ?? tool.label, Icon: tool.Icon, onClick: vi.fn() }));

const openMore = ({
  dir = 'down',
  point = { x: 42, y: 200 },
  vertical = false,
  toolbarTools = 8,
  more = tools(5),
}: {
  dir?: PositionDir;
  point?: { x: number; y: number };
  vertical?: boolean;
  toolbarTools?: number;
  more?: ReturnType<typeof tools>;
} = {}) => {
  const length = (toolbarTools + 1) * 32 + 18;
  render(
    <div data-testid='cell' style={{ position: 'relative', margin: 20, ...CELL }}>
      <AnnotationPopup
        bookKey='test'
        isVertical={vertical}
        buttons={[
          ...tools(toolbarTools),
          { tooltipText: 'More', Icon: () => <span>…</span>, onClick: vi.fn(), expanded: true },
        ]}
        moreTools={{
          buttons: more,
          bounds: { left: 0, top: 0, right: CELL.width, bottom: CELL.height },
          onClose: vi.fn(),
        }}
        notes={[]}
        position={{ dir, point }}
        trianglePosition={{ dir, point: dir === 'up' ? { ...point, y: point.y + 44 } : point }}
        highlightOptionsVisible
        selectedStyle='highlight'
        selectedColor='yellow'
        popupWidth={length}
        popupHeight={44}
        onHighlight={vi.fn()}
        onDismiss={vi.fn()}
      />
    </div>,
  );
  const panel = screen.getByRole('group', { name: 'More' });
  const toolbar = panel.closest<HTMLElement>('.selection-popup')!;
  return {
    panel,
    toolbar,
    at: panel.getBoundingClientRect(),
    bar: toolbar.getBoundingClientRect(),
    cell: screen.getByTestId('cell').getBoundingClientRect(),
  };
};

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset['eink'];
  document.documentElement.removeAttribute('dir');
});

describe('the More panel', () => {
  it.each<[string, PositionDir, { x: number; y: number }, boolean]>([
    ['below the toolbar', 'down', { x: 42, y: 200 }, false],
    ['above the toolbar', 'up', { x: 42, y: 400 }, false],
    ['at the left edge', 'down', { x: 0, y: 200 }, false],
    ['at the right edge', 'down', { x: 84, y: 200 }, false],
    ['right of vertical text', 'right', { x: 60, y: 10 }, true],
    ['left of vertical text', 'left', { x: 280, y: 320 }, true],
  ])('opens %s, inside the book', (_name, dir, point, vertical) => {
    const { at, bar, cell } = openMore({ dir, point, vertical });
    const gap = {
      down: at.top - bar.bottom,
      up: bar.top - at.bottom,
      right: at.left - bar.right,
      left: bar.left - at.right,
    }[dir];
    expect(gap).toBeCloseTo(GAP, 0);
    expect(at.left).toBeGreaterThanOrEqual(cell.left);
    expect(at.right).toBeLessThanOrEqual(cell.right);
    expect(at.top).toBeGreaterThanOrEqual(cell.top);
    expect(at.bottom).toBeLessThanOrEqual(cell.bottom);
  });

  it('shows every tool in full, long names included', () => {
    const { panel } = openMore({ more: tools(8, 'Contextwoordenboek opzoeken') });
    expect(panel.scrollHeight).toBeLessThanOrEqual(panel.clientHeight);
    for (const button of panel.querySelectorAll('button')) {
      expect(button.scrollWidth).toBeLessThanOrEqual(button.clientWidth);
    }
  });

  it('scrolls the tools that no side has room for, down to the last', () => {
    const { panel, at, cell } = openMore({ point: { x: 42, y: 300 }, more: tools(17) });
    const many = panel.querySelectorAll('button');
    many[many.length - 1]!.scrollIntoView({ block: 'nearest' });
    const last = many[many.length - 1]!.getBoundingClientRect();
    expect(panel.scrollHeight).toBeGreaterThan(panel.clientHeight);
    expect(last.bottom).toBeLessThanOrEqual(at.bottom + 0.5);
    expect(at.bottom).toBeLessThanOrEqual(cell.bottom);
  });

  it('starts from the right in a right-to-left interface', () => {
    document.documentElement.dir = 'rtl';
    const { panel } = openMore();
    const [first, second] = panel.querySelectorAll('button');
    expect(first!.getBoundingClientRect().left).toBeGreaterThan(
      second!.getBoundingClientRect().left,
    );
  });

  it('has a solid border and no shadow on e-ink', () => {
    document.documentElement.dataset['eink'] = 'true';
    const { panel } = openMore();
    const style = getComputedStyle(panel);
    expect(style.boxShadow).toBe('none');
    expect(style.borderTopWidth).toBe('1px');
    expect(style.borderTopColor).toBe(style.color);
  });
});

it('keeps the eight default tools and More on one row', () => {
  const { toolbar } = openMore();
  const buttons = [...toolbar.querySelectorAll('.selection-buttons button')];
  expect(buttons).toHaveLength(9);
  expect(new Set(buttons.map((button) => button.getBoundingClientRect().top)).size).toBe(1);
  const row = toolbar.querySelector('.selection-buttons')!;
  expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
});
