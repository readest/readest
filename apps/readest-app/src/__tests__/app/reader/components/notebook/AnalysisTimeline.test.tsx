// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { AnalysisTimeline } from '@/app/reader/components/notebook/AnalysisTimeline';
import type { ChapterDigest } from '@/services/ai/digest/types';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, options?: Record<string, string | number>) =>
    options
      ? key.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(options[name] ?? ''))
      : key,
}));

function chapter(
  sectionIndex: number,
  title: string,
  events: { text: string; importance: 1 | 2 | 3 }[],
): ChapterDigest {
  return {
    kind: 'chapter',
    id: `bookhash:chapter:${sectionIndex}`,
    bookHash: 'bookhash',
    sectionIndex,
    chapterTitle: title,
    contentHash: `hash-${sectionIndex}`,
    status: 'complete',
    summary: '',
    characters: [],
    events,
    foreshadowing: { planted: [], paid: [] },
    quotes: [],
    model: 'digest-model',
    createdAt: 1,
    updatedAt: 2,
  };
}

const chapters = [
  chapter(0, 'The Arrival', [
    { text: 'A stranger arrives', importance: 1 },
    { text: 'The letter is burned', importance: 2 },
  ]),
  chapter(1, 'The Gate', [{ text: 'The gate falls', importance: 3 }]),
];

afterEach(cleanup);

describe('AnalysisTimeline', () => {
  test('shows every event in chapter order with the chapter it came from', () => {
    render(<AnalysisTimeline chapters={chapters} onJumpToSection={() => {}} />);

    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0]?.textContent).toContain('The Arrival');
    expect(items[0]?.textContent).toContain('A stranger arrives');
    expect(items[1]?.textContent).toContain('The letter is burned');
    expect(items[1]?.textContent).not.toContain('The Arrival');
    expect(items[2]?.textContent).toContain('The Gate');
    expect(items[2]?.textContent).toContain('The gate falls');
  });

  test('marks plot and turning-point events', () => {
    render(<AnalysisTimeline chapters={chapters} onJumpToSection={() => {}} />);

    // The filter button and the plot event's tag both read "Plot".
    expect(screen.getAllByText('Plot')).toHaveLength(2);
    expect(screen.getByText('Turning point')).toBeTruthy();
  });

  test('drops background events when the plot filter is on', () => {
    render(<AnalysisTimeline chapters={chapters} onJumpToSection={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Plot' }));

    expect(screen.queryByText('A stranger arrives')).toBeNull();
    expect(screen.getByText('The letter is burned')).toBeTruthy();
    expect(screen.getByText('The gate falls')).toBeTruthy();
  });

  test('keeps only turning points under the strictest filter', () => {
    render(<AnalysisTimeline chapters={chapters} onJumpToSection={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Turning points' }));

    expect(screen.queryByText('The letter is burned')).toBeNull();
    expect(screen.getByText('The gate falls')).toBeTruthy();
  });

  test('jumps to the chapter an event belongs to', () => {
    const onJump = vi.fn();
    render(<AnalysisTimeline chapters={chapters} onJumpToSection={onJump} />);
    fireEvent.click(screen.getByText('The gate falls'));

    expect(onJump).toHaveBeenCalledWith(1);
  });

  test('explains an empty filter instead of showing a blank panel', () => {
    render(
      <AnalysisTimeline
        chapters={[chapter(0, 'Quiet', [{ text: 'Nothing much', importance: 1 }])]}
        onJumpToSection={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Turning points' }));

    expect(screen.getByText('No events at this level of importance.')).toBeTruthy();
  });

  test('explains an empty digest', () => {
    render(<AnalysisTimeline chapters={[]} onJumpToSection={() => {}} />);

    expect(screen.getByText('No events were recorded in this digest yet.')).toBeTruthy();
  });
});
