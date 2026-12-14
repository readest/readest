// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import TTSHighlightStyleEditor from '@/components/settings/theme/TTSHighlightStyleEditor';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));

describe('TTSHighlightStyleEditor', () => {
  afterEach(cleanup);

  test('renders and toggles Hide Text Ahead of Highlight when handler is provided', () => {
    const onHideTextAheadChange = vi.fn();
    render(
      <TTSHighlightStyleEditor
        granularity='word'
        style='highlight'
        color='#FFD700'
        customColors={[]}
        onGranularityChange={vi.fn()}
        onStyleChange={vi.fn()}
        onColorChange={vi.fn()}
        onCustomColorsChange={vi.fn()}
        hideTextAhead={false}
        onHideTextAheadChange={onHideTextAheadChange}
      />,
    );

    const toggle = screen.getByRole('checkbox', { name: /Hide Text Ahead of Highlight/i });
    expect((toggle as HTMLInputElement).checked).toBe(false);
    fireEvent.click(toggle);
    expect(onHideTextAheadChange).toHaveBeenCalledWith(true);
  });

  test('omits Hide Text Ahead of Highlight when handler is not provided', () => {
    render(
      <TTSHighlightStyleEditor
        granularity='word'
        style='highlight'
        color='#FFD700'
        customColors={[]}
        onGranularityChange={vi.fn()}
        onStyleChange={vi.fn()}
        onColorChange={vi.fn()}
        onCustomColorsChange={vi.fn()}
      />,
    );

    expect(screen.queryByText('Hide Text Ahead of Highlight')).toBeNull();
  });

  test('toggles Hide Text Ahead of Highlight from true to false', () => {
    const onHideTextAheadChange = vi.fn();
    render(
      <TTSHighlightStyleEditor
        granularity='word'
        style='highlight'
        color='#FFD700'
        customColors={[]}
        onGranularityChange={vi.fn()}
        onStyleChange={vi.fn()}
        onColorChange={vi.fn()}
        onCustomColorsChange={vi.fn()}
        hideTextAhead={true}
        onHideTextAheadChange={onHideTextAheadChange}
      />,
    );

    const toggle = screen.getByRole('checkbox', { name: /Hide Text Ahead of Highlight/i });
    expect((toggle as HTMLInputElement).checked).toBe(true);
    fireEvent.click(toggle);
    expect(onHideTextAheadChange).toHaveBeenCalledWith(false);
  });
});
