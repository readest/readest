// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import NotebookTabNavigation from '@/app/reader/components/notebook/NotebookTabNavigation';
import { useGroupNotesStore } from '@/store/groupNotesStore';

const h = vi.hoisted(() => ({ aiEnabled: false, tools: [] as string[] }));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: {} }),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: { aiSettings: { enabled: h.aiEnabled } } }),
}));

vi.mock('@/store/sidebarStore', () => ({
  useSidebarStore: (select: (s: object) => unknown) => select({ sideBarBookKey: 'book-1' }),
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: (select: (s: object) => unknown) =>
    select({ getViewSettings: () => ({ annotationToolbarItems: h.tools }) }),
}));

beforeEach(() => {
  h.aiEnabled = false;
  h.tools = [];
  useGroupNotesStore.setState({ byBook: {} });
});

afterEach(cleanup);

describe('NotebookTabNavigation design regression', () => {
  const tabNames = () => screen.getAllByRole('button').map((tab) => tab.getAttribute('aria-label'));

  // The Dictionary tab keeps the latest lookup beside the notes (#7730), so the
  // footer always has two tabs to switch between.
  it('shows the Notes and Dictionary tabs when AI is disabled', () => {
    render(<NotebookTabNavigation activeTab='notes' onTabChange={vi.fn()} />);

    expect(tabNames()).toEqual(['Notes', 'Dictionary']);
  });

  it("shows the Group tab when one of the reader's groups reads the book", () => {
    useGroupNotesStore.setState({
      byBook: {
        'book-1': {
          data: { groups: [{ id: 'g1', name: 'Clube' }], members: [], notes: [] },
          loading: false,
          error: null,
        },
      },
    });
    render(<NotebookTabNavigation activeTab='notes' onTabChange={vi.fn()} />);

    expect(tabNames()).toEqual(['Notes', 'Group', 'Dictionary']);
  });

  it('leaves the Group tab out for a book no group reads', () => {
    useGroupNotesStore.setState({
      byBook: {
        'book-1': { data: { groups: [], members: [], notes: [] }, loading: false, error: null },
      },
    });
    render(<NotebookTabNavigation activeTab='notes' onTabChange={vi.fn()} />);

    expect(tabNames()).toEqual(['Notes', 'Dictionary']);
  });

  it('shows the Notes, AI and Dictionary tabs when AI is enabled', () => {
    h.aiEnabled = true;
    render(<NotebookTabNavigation activeTab='notes' onTabChange={vi.fn()} />);

    expect(tabNames()).toEqual(['Notes', 'AI', 'Dictionary']);
  });

  // With the X-Ray only on the toolbar, its tab stayed until another tab was opened.
  it('keeps the X-Ray tab while the X-Ray tool is on the toolbar', () => {
    h.tools = ['copy', 'xray'];
    render(<NotebookTabNavigation activeTab='notes' onTabChange={vi.fn()} />);

    expect(tabNames()).toEqual(['Notes', 'Dictionary', 'X-Ray']);
  });

  // The active tab is shown by its background alone; screen readers need the
  // state too.
  it('marks only the active tab as pressed', () => {
    render(<NotebookTabNavigation activeTab='dictionary' onTabChange={vi.fn()} />);

    const pressed = screen
      .getAllByRole('button')
      .map((tab) => [tab.getAttribute('aria-label'), tab.getAttribute('aria-pressed')]);
    expect(pressed).toEqual([
      ['Notes', 'false'],
      ['Dictionary', 'true'],
    ]);
  });

  it('switches to the Dictionary tab', () => {
    const onTabChange = vi.fn();
    render(<NotebookTabNavigation activeTab='notes' onTabChange={onTabChange} />);

    screen.getByRole('button', { name: 'Dictionary' }).click();

    expect(onTabChange).toHaveBeenCalledWith('dictionary');
  });
});
