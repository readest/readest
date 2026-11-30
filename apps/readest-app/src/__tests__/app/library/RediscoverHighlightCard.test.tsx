// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import RediscoverHighlightCard from '@/app/library/components/RediscoverHighlightCard';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (text: string) => text,
}));

afterEach(cleanup);

describe('RediscoverHighlightCard', () => {
  it('shows the quote, book title, and author', () => {
    render(
      <RediscoverHighlightCard
        text='A passage worth reading again.'
        title='Alice in Wonderland'
        author='Lewis Carroll'
        onShuffle={vi.fn()}
      />,
    );

    expect(screen.getByText('A passage worth reading again.')).toBeTruthy();
    expect(screen.getByText('Alice in Wonderland')).toBeTruthy();
    expect(screen.getByText('Lewis Carroll')).toBeTruthy();
  });

  it('requests another quote when the shuffle button is clicked', () => {
    const onShuffle = vi.fn();

    render(
      <RediscoverHighlightCard
        text='A saved passage.'
        title='Alice in Wonderland'
        author='Lewis Carroll'
        onShuffle={onShuffle}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Another quote' }));

    expect(onShuffle).toHaveBeenCalledTimes(1);
  });
  it('requests opening the quote in its book', () => {
    const onOpen = vi.fn();

    render(
      <RediscoverHighlightCard
        text='A saved passage.'
        title='Alice in Wonderland'
        author='Lewis Carroll'
        onShuffle={vi.fn()}
        onOpen={onOpen}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Open in book' }));

    expect(onOpen).toHaveBeenCalledTimes(1);
  });
  it('requests hiding the card', () => {
    const onDismiss = vi.fn();

    render(
      <RediscoverHighlightCard
        text='A saved passage.'
        title='Alice in Wonderland'
        author='Lewis Carroll'
        onShuffle={vi.fn()}
        onDismiss={onDismiss}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Hide highlights' }));

    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
