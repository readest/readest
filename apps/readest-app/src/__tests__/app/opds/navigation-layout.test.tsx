// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Navigation } from '@/app/opds/components/Navigation';

const mocks = vi.hoisted(() => ({ query: '' }));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams(mocks.query),
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { hasWindowBar: false, isMobile: false } }),
}));

vi.mock('@/context/DropdownContext', () => ({
  useDropdownContext: () => null,
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

vi.mock('@/hooks/useTrafficLight', () => ({
  useTrafficLight: () => ({ isTrafficLightVisible: false }),
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: { globalViewSettings: { isEink: false } } }),
}));

vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => false,
  needsPointerWindowControls: () => false,
}));

afterEach(cleanup);

describe('OPDS Navigation header layout', () => {
  // The back/forward cluster and the Home button are siblings in the leading
  // slot. Without `flex` on that slot, `justify-start`/`gap-*` are inert and the
  // two stack vertically, overflowing the 48px header and clipping the arrows.
  it('lays the back/forward cluster and Home out in one row', () => {
    render(
      <Navigation
        onGoStart={vi.fn()}
        onBack={vi.fn()}
        onForward={vi.fn()}
        onSearch={vi.fn()}
        canGoBack={true}
        canGoForward={true}
        hasSearch={true}
      />,
    );

    const home = screen.getByTitle('Home');
    const leading = home.parentElement!;

    expect(leading.className).toMatch(/\bflex\b/);
    expect(leading.className).toMatch(/\bitems-center\b/);
  });
});

describe('OPDS Navigation search field', () => {
  // On a phone the focus brings up the keyboard, over the book that was tapped.
  it.each([
    ['takes the focus in a catalog', '', true],
    ['leaves it on a page opened from the bookshelf (#8688)', 'from=bookshelf&entry=1', false],
  ])('%s', (_name, query, focused) => {
    mocks.query = query;
    render(
      <Navigation
        onGoStart={vi.fn()}
        onSearch={vi.fn()}
        canGoBack={false}
        canGoForward={false}
        hasSearch={true}
      />,
    );
    mocks.query = '';
    const input = screen.getByPlaceholderText('Search in OPDS Catalog...');
    expect(document.activeElement === input).toBe(focused);
  });
});

describe('OPDS Navigation layout switch (#8127)', () => {
  const renderHeader = (listView?: boolean, onToggleListView = vi.fn()) =>
    render(
      <Navigation
        onGoStart={vi.fn()}
        onSearch={vi.fn()}
        canGoBack={false}
        canGoForward={false}
        hasSearch={false}
        listView={listView}
        onToggleListView={onToggleListView}
      />,
    );

  it('offers the layout the feed is not using', () => {
    const onToggleListView = vi.fn();
    renderHeader(false, onToggleListView);
    fireEvent.click(screen.getByRole('button', { name: 'List' }));
    expect(onToggleListView).toHaveBeenCalledTimes(1);
    cleanup();

    renderHeader(true);
    expect(screen.getByRole('button', { name: 'Grid' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'List' })).toBeNull();
  });

  it('has no layout switch away from a feed', () => {
    renderHeader(undefined);
    expect(screen.queryByRole('button', { name: 'List' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Grid' })).toBeNull();
  });
});
