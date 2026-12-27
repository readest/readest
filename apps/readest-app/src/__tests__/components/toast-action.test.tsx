// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Toast } from '@/components/Toast';
import { eventDispatcher } from '@/utils/event';

const show = (detail: Record<string, unknown>) =>
  act(() => eventDispatcher.dispatch('toast', detail));
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe('a toast with an action', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    render(<Toast />);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('is announced, and runs the action once and closes', async () => {
    const onClick = vi.fn();
    await show({ message: '5 books changed', action: { label: 'Undo', onClick } });
    expect(screen.getByRole('alert').textContent).toContain('5 books changed');

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(onClick).toHaveBeenCalledOnce();
    await pass(300);
    expect(screen.queryByText('5 books changed')).toBeNull();
  });

  // The button is still there while the toast fades out.
  it('runs the action once for a double click', async () => {
    const onClick = vi.fn();
    await show({ message: 'Changed', action: { label: 'Undo', onClick } });
    const button = screen.getByRole('button', { name: 'Undo' });
    fireEvent.click(button);
    await pass(150);
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('stays 8 seconds, and as long as the keyboard is on the action', async () => {
    const action = { label: 'Undo', onClick: vi.fn() };
    await show({ message: 'Changed', action });
    await pass(7900);
    act(() => screen.getByRole('button', { name: 'Undo' }).focus());
    await pass(20_000);
    expect(screen.getByText('Changed')).toBeTruthy();

    act(() => screen.getByRole('button', { name: 'Undo' }).blur());
    await pass(7900);
    expect(screen.getByText('Changed')).toBeTruthy();
    await pass(500);
    expect(screen.queryByText('Changed')).toBeNull();
  });

  it('gives the same message a new 8 seconds when the action is a new one', async () => {
    const [first, second] = [vi.fn(), vi.fn()];
    await show({ message: 'Changed', action: { label: 'Undo', onClick: first } });
    await pass(5000);
    await show({ message: 'Changed', action: { label: 'Undo', onClick: second } });
    await pass(5000);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
  });

  it('leaves the next toast without an action as it always was', async () => {
    await show({ message: 'Changed', action: { label: 'Undo', onClick: vi.fn() } });
    await show({ message: 'Copied' });
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    await pass(5300);
    expect(screen.queryByText('Copied')).toBeNull();
  });
});
