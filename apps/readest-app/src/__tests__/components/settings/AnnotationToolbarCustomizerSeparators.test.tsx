// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, fireEvent, within } from '@testing-library/react';

/**
 * Separators group the tools on the selection toolbar. The Available tray
 * always offers one: a tap appends it to the toolbar, as many times as the
 * user likes, and a tap on a placed separator takes it off again.
 */

const h = vi.hoisted(() => ({
  saveViewSettings: vi.fn(),
  items: [] as string[],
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
    settings: { globalViewSettings: { annotationToolbarItems: h.items } },
  }),
}));

vi.mock('@/helpers/settings', () => ({
  saveViewSettings: h.saveViewSettings,
}));

vi.mock('@/utils/share', () => ({
  canShareText: () => true,
}));

import AnnotationToolbarCustomizer from '@/components/settings/AnnotationToolbarCustomizer';

const lastSaved = () => h.saveViewSettings.mock.lastCall?.[3];

const renderCustomizer = () => {
  const view = render(<AnnotationToolbarCustomizer bookKey='test' onBack={() => {}} />);
  const toolbar = within(view.container.querySelector<HTMLElement>('.selection-popup')!);
  return { ...view, toolbar };
};

beforeEach(() => h.saveViewSettings.mockClear());
afterEach(cleanup);

describe('AnnotationToolbarCustomizer separators', () => {
  it('offers a separator in the tray that a tap appends, again and again', () => {
    h.items = ['copy', 'highlight'];
    const { getAllByRole, toolbar } = renderCustomizer();
    expect(toolbar.queryAllByRole('button', { name: 'Separator' })).toHaveLength(0);

    fireEvent.click(getAllByRole('button', { name: 'Separator' }).at(-1)!);
    expect(lastSaved()).toEqual(['copy', 'highlight', 'separator']);

    fireEvent.click(getAllByRole('button', { name: 'Separator' }).at(-1)!);
    expect(lastSaved()).toEqual(['copy', 'highlight', 'separator', 'separator']);
    expect(toolbar.getAllByRole('button', { name: 'Separator' })).toHaveLength(2);
  });

  it('shows saved separators in place and removes one on tap', () => {
    h.items = ['copy', 'separator', 'highlight', 'separator', 'search'];
    const { toolbar } = renderCustomizer();
    const labels = toolbar
      .getAllByRole('button')
      .map((button) => button.getAttribute('aria-label'));
    expect(labels).toEqual(['Copy', 'Separator', 'Highlight', 'Separator', 'Search']);

    fireEvent.click(toolbar.getAllByRole('button', { name: 'Separator' })[0]!);
    expect(lastSaved()).toEqual(['copy', 'highlight', 'separator', 'search']);
  });

  it('keeps Add all enabled only while tools, not the separator, are left in the tray', () => {
    h.items = [];
    const { getByRole } = renderCustomizer();
    const addAll = () =>
      within(getByRole('group', { name: 'Toolbar' })).getByRole<HTMLButtonElement>('button', {
        name: 'Add all',
      });
    fireEvent.click(addAll());
    expect(addAll().disabled).toBe(true);
  });
});
