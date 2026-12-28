// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

/**
 * Customize Toolbar has three rows: the toolbar, its More drawer and the tools
 * that are off. A tap on a tool asks which row it goes to, as there are two it
 * could mean, and a tool is in one row at a time.
 */

const h = vi.hoisted(() => ({
  saved: {} as Record<string, string[]>,
  items: [] as string[],
  more: [] as string[],
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {}, appService: {} }),
}));
vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({ getViewSettings: () => undefined }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: {
      globalViewSettings: {
        annotationToolbarItems: h.items,
        annotationToolbarMoreItems: h.more,
      },
    },
  }),
}));
vi.mock('@/helpers/settings', () => ({
  saveViewSettings: (_env: unknown, _bookKey: string, key: string, value: string[]) => {
    h.saved[key] = value;
  },
}));
vi.mock('@/utils/share', () => ({ canShareText: () => true }));

import { DropdownProvider } from '@/context/DropdownContext';
import AnnotationToolbarCustomizer from '@/components/settings/AnnotationToolbarCustomizer';

const customize = (items: string[], more: string[]) => {
  h.items = items;
  h.more = more;
  render(
    <DropdownProvider>
      <AnnotationToolbarCustomizer bookKey='test' onBack={() => {}} />
    </DropdownProvider>,
  );
};
const row = (name: string) => within(screen.getByRole('group', { name }));
/** The tools of a row, without its Add all and Clear all. */
const tools = (name: string) =>
  row(name)
    .getAllByRole('button')
    .map((button) => button.getAttribute('aria-label'))
    .filter((label) => label !== null);
const move = (tool: string, to: string) => {
  fireEvent.click(screen.getByRole('button', { name: tool }));
  fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(`^${to} - `) }));
};

beforeEach(() => {
  h.saved = {};
});
afterEach(cleanup);

describe('AnnotationToolbarCustomizer with a More drawer', () => {
  it('shows each tool in the row it is in', () => {
    customize(['copy', 'highlight'], ['xray', 'search']);
    expect(tools('Toolbar')).toEqual(['Copy', 'Highlight']);
    expect(tools('More')).toEqual(['X-Ray', 'Search']);
    expect(tools('Available')).toContain('Translate');
    expect(tools('Available')).not.toContain('X-Ray');
  });

  it('asks where a tapped tool goes, with the row it is in checked', () => {
    customize(['copy'], ['search']);
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(screen.getAllByRole('menuitem').map((i) => i.getAttribute('aria-label'))).toEqual([
      'Toolbar - OFF',
      'More - ON',
      'Available - OFF',
    ]);
    expect(h.saved).toEqual({});
  });

  it.each([
    ['Translate', 'More', { items: ['copy', 'highlight'], more: ['search', 'translate'] }],
    ['Copy', 'More', { items: ['highlight'], more: ['search', 'copy'] }],
    ['Search', 'Toolbar', { items: ['copy', 'highlight', 'search'], more: [] }],
    ['Search', 'Available', { items: ['copy', 'highlight'], more: [] }],
    ['Copy', 'Available', { items: ['highlight'], more: ['search'] }],
  ])('moves %s to %s', (tool, to, { items, more }) => {
    customize(['copy', 'highlight'], ['search']);
    move(tool, to);
    expect(h.saved).toEqual({
      annotationToolbarItems: items,
      annotationToolbarMoreItems: more,
    });
    expect(tools(to)).toContain(tool);
    expect(screen.getAllByRole('button', { name: tool })).toHaveLength(1);
    expect(screen.queryByRole('menuitem')).toBeNull();
  });

  it('adds the Available tools to More and leaves the toolbar alone', () => {
    customize(['copy', 'separator', 'highlight'], ['xray']);
    fireEvent.click(row('More').getByText('Add all'));
    expect(h.saved['annotationToolbarItems']).toEqual(['copy', 'separator', 'highlight']);
    const more = h.saved['annotationToolbarMoreItems']!;
    expect(more[0]).toBe('xray');
    expect(more).toContain('quotecard');
    expect(more).not.toContain('copy');
    expect(more).not.toContain('separator');
  });

  it('adds the Available tools to the toolbar and leaves More alone', () => {
    customize(['highlight'], ['copy', 'xray']);
    fireEvent.click(row('Toolbar').getByText('Add all'));
    expect(h.saved['annotationToolbarMoreItems']).toEqual(['copy', 'xray']);
    const items = h.saved['annotationToolbarItems']!;
    expect(items.slice(0, 3)).toEqual(['copylink', 'highlight', 'annotate']);
    expect(items).not.toContain('copy');
    expect(items).not.toContain('xray');
  });

  it('clears one row at a time', () => {
    customize(['copy'], ['xray']);
    fireEvent.click(row('More').getByText('Clear all'));
    expect(h.saved).toEqual({
      annotationToolbarItems: ['copy'],
      annotationToolbarMoreItems: [],
    });
    expect(row('More').getByText('No tools, drag one here')).toBeTruthy();
  });
});
