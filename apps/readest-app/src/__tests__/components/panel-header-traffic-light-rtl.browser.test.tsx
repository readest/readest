/**
 * macOS draws the traffic lights at the window's top left, and the panel on
 * that edge leaves them room in its header. In an RTL UI the panels swap
 * edges, so the notebook (now on the left) leaves the room and the sidebar
 * (now on the right) doesn't.
 */

import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';

import SidebarHeader from '@/app/reader/components/sidebar/Header';
import NotebookHeader from '@/app/reader/components/notebook/Header';
import '@/styles/globals.css';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));
vi.mock('@/hooks/useTrafficLight', () => ({
  useTrafficLight: () => ({ isTrafficLightVisible: true }),
}));
vi.mock('@/store/trafficLightStore', () => ({
  useTrafficLightStore: () => ({ isTrafficLightVisible: true }),
}));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    setSettingsDialogBookKey: vi.fn(),
    setActiveSettingsItemId: vi.fn(),
    setSettingsDialogOpen: vi.fn(),
  }),
}));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (n: number) => n }));
vi.mock('@/components/Dropdown', () => ({ default: () => null }));
vi.mock('@/app/reader/components/sidebar/BookMenu', () => ({ default: () => null }));
vi.mock('@/app/reader/components/SidebarToggler', () => ({ default: () => null }));

const paddingLeft = (selector: string) =>
  getComputedStyle(document.querySelector(selector)!).paddingLeft;

const renderHeaders = () =>
  render(
    <>
      <SidebarHeader
        bookKey='book-1'
        isPinned
        isSearchBarVisible={false}
        onClose={vi.fn()}
        onTogglePin={vi.fn()}
        onToggleSearchBar={vi.fn()}
      />
      <NotebookHeader
        bookKey='book-1'
        activeTab='notes'
        isPinned
        handleClose={vi.fn()}
        handleTogglePin={vi.fn()}
      />
    </>,
  );

beforeEach(async () => {
  await page.viewport(1200, 600);
});

afterEach(() => {
  cleanup();
  localStorage.removeItem('i18nextLng');
  document.documentElement.removeAttribute('dir');
  document.documentElement.classList.remove('ui-rtl');
});

describe('traffic-light room in the panel headers', () => {
  it('is in the sidebar header in an LTR UI', () => {
    renderHeaders();
    expect(paddingLeft('.sidebar-header')).toBe('80px');
    expect(paddingLeft('.notebook-header')).toBe('12px');
  });

  it('is in the notebook header in an RTL UI', () => {
    localStorage.setItem('i18nextLng', 'ar');
    document.documentElement.dir = 'rtl';
    document.documentElement.classList.add('ui-rtl');
    renderHeaders();
    // The sidebar header mirrors too, so its left is the 8px end padding.
    expect(paddingLeft('.sidebar-header')).toBe('8px');
    expect(paddingLeft('.notebook-header')).toBe('80px');
  });
});
