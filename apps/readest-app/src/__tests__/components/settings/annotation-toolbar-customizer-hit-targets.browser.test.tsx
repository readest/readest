import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import '@/styles/globals.css';

// DESIGN.md asks 32px of every hit target. A placed separator draws a 1px line
// but is still tapped to remove it and dragged to move it, like a tool.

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
    settings: { globalViewSettings: { annotationToolbarItems: ['copy', 'separator', 'search'] } },
  }),
}));

vi.mock('@/helpers/settings', () => ({
  saveViewSettings: vi.fn(),
}));

import { DropdownProvider } from '@/context/DropdownContext';
import AnnotationToolbarCustomizer from '@/components/settings/AnnotationToolbarCustomizer';

afterEach(cleanup);

describe('Customize Toolbar hit targets', () => {
  it('gives a placed separator the 32px box of a tool', () => {
    const { container } = render(<AnnotationToolbarCustomizer bookKey='test' onBack={() => {}} />);
    const toolbar = container.querySelector('.selection-popup')!;
    const separator = toolbar.querySelector('[aria-label="Separator"]')!.getBoundingClientRect();
    const tool = toolbar.querySelector('[aria-label="Copy"]')!.getBoundingClientRect();
    expect(separator.width).toBeGreaterThanOrEqual(32);
    expect(separator.width).toBe(tool.width);
    expect(separator.height).toBe(tool.height);
  });

  it('shows the whole menu of a tool at the bottom edge of the page', () => {
    render(
      <DropdownProvider>
        <div data-testid='page' style={{ width: 400, height: 300, overflowY: 'auto' }}>
          <AnnotationToolbarCustomizer bookKey='test' onBack={() => {}} />
        </div>
      </DropdownProvider>,
    );
    const page = screen.getByTestId('page');
    const tool = screen.getByRole('button', { name: 'Copy' });
    // Put the tool just above the edge, where its menu opens past it.
    page.scrollTop +=
      tool.getBoundingClientRect().bottom - page.getBoundingClientRect().bottom + 10;
    fireEvent.click(tool);
    const menu = page.querySelector('.dropdown-content')!.getBoundingClientRect();
    expect(menu.bottom).toBeLessThanOrEqual(page.getBoundingClientRect().bottom + 1);
    expect(menu.left).toBeCloseTo(tool.getBoundingClientRect().left, 0);
  });
});
