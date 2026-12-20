// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { AnalysisForeshadowing } from '@/app/reader/components/notebook/AnalysisForeshadowing';
import type { ChapterDigest } from '@/services/ai/digest/types';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string, options?: Record<string, string | number>) =>
    options
      ? key.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(options[name] ?? ''))
      : key,
}));

function chapter(sectionIndex: number, planted: string[], paid: string[] = []): ChapterDigest {
  return {
    kind: 'chapter',
    id: `bookhash:chapter:${sectionIndex}`,
    bookHash: 'bookhash',
    sectionIndex,
    chapterTitle: `Chapter ${sectionIndex + 1}`,
    contentHash: `hash-${sectionIndex}`,
    status: 'complete',
    summary: '',
    characters: [],
    events: [],
    foreshadowing: { planted, paid },
    quotes: [],
    model: 'digest-model',
    createdAt: 1,
    updatedAt: 2,
  };
}

const chapters = [
  chapter(0, ['the broken sword', 'a sealed letter']),
  chapter(1, [], ['the broken sword']),
];

afterEach(cleanup);

describe('AnalysisForeshadowing', () => {
  test('shows each planted thread with its chapter and payoff', () => {
    render(<AnalysisForeshadowing chapters={chapters} onJumpToSection={() => {}} />);

    expect(screen.getByText('the broken sword')).toBeTruthy();
    expect(screen.getByText('a sealed letter')).toBeTruthy();
    expect(screen.getByText('Paid in ch. 2')).toBeTruthy();
    expect(screen.getByText('Unresolved')).toBeTruthy();
  });

  test('counts the open threads in the filter', () => {
    render(<AnalysisForeshadowing chapters={chapters} onJumpToSection={() => {}} />);

    expect(screen.getByRole('button', { name: 'Open (1)' })).toBeTruthy();
  });

  test('the open filter hides paid threads', () => {
    render(<AnalysisForeshadowing chapters={chapters} onJumpToSection={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open (1)' }));

    expect(screen.queryByText('the broken sword')).toBeNull();
    expect(screen.getByText('a sealed letter')).toBeTruthy();
  });

  test('jumps to the chapter that planted a thread', () => {
    const onJump = vi.fn();
    render(<AnalysisForeshadowing chapters={chapters} onJumpToSection={onJump} />);
    fireEvent.click(screen.getByText('a sealed letter'));

    expect(onJump).toHaveBeenCalledWith(0);
  });

  test('jumps to the chapter that paid a thread off', () => {
    const onJump = vi.fn();
    render(<AnalysisForeshadowing chapters={chapters} onJumpToSection={onJump} />);
    fireEvent.click(screen.getByText('Paid in ch. 2'));

    expect(onJump).toHaveBeenCalledWith(1);
  });

  test('says when every thread was paid off', () => {
    render(
      <AnalysisForeshadowing
        chapters={[chapter(0, ['the omen'], ['the omen came true'])]}
        onJumpToSection={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open (0)' }));

    expect(screen.getByText('Every planted thread was paid off.')).toBeTruthy();
  });

  test('explains an empty digest', () => {
    render(<AnalysisForeshadowing chapters={[]} onJumpToSection={() => {}} />);

    expect(screen.getByText('No foreshadowing was recorded in this digest yet.')).toBeTruthy();
  });
});
