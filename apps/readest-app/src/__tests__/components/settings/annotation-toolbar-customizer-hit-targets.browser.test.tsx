import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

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
});
