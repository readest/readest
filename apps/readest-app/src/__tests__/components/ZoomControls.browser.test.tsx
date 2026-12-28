import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { page } from 'vitest/browser';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));

const { default: ZoomControls } = await import('@/app/reader/components/ZoomControls');
await import('@/styles/globals.css');

afterEach(cleanup);

describe('ZoomControls', () => {
  // A phone on its side, in a browser that keeps its address bar (#9843).
  it.each([300, 800])('fits all its buttons on a screen %i px high', async (height) => {
    await page.viewport(800, height);
    render(
      <ZoomControls
        gridInsets={{ top: 0, right: 0, bottom: 0, left: 0 }}
        onClose={vi.fn()}
        onSave={vi.fn()}
        onPin={vi.fn()}
        onZoomIn={vi.fn()}
        onZoomOut={vi.fn()}
        onReset={vi.fn()}
      />,
    );
    const boxes = screen.getAllByRole('button').map((button) => button.getBoundingClientRect());
    expect(boxes).toHaveLength(6);
    expect(boxes.at(-1)!.bottom).toBeLessThanOrEqual(height);
    expect(boxes[1]!.top - boxes[0]!.bottom).toBeGreaterThan(5);
  });
});
