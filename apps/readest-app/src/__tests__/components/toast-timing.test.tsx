// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Toast } from '@/components/Toast';
import { eventDispatcher } from '@/utils/event';

const show = (detail: Record<string, unknown>) =>
  act(() => eventDispatcher.dispatch('toast', detail));
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
/** What the toast says, or null when there is none or it has faded out. */
const visibleText = () => document.querySelector('.toast.opacity-100')?.textContent ?? null;

describe('how long a toast stays', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    render(<Toast />);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('keeps progress until closed and only dismisses its own message', async () => {
    const detail = {
      id: 'ocr',
      timeout: 0,
      message: 'Preparing text recognition...',
      onDismiss: vi.fn(),
    };
    const dismiss = () => act(() => eventDispatcher.dispatch('toast-dismiss', { id: detail.id }));
    await show(detail);
    await pass(60_000);
    expect(visibleText()).toBe(detail.message);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await pass(300);
    expect(visibleText()).toBeNull();
    expect(detail.onDismiss).toHaveBeenCalledOnce();
    await show(detail);
    await dismiss();
    expect(screen.queryByText(detail.message)).toBeNull();
    await show({ message: 'Copied' });
    await dismiss();
    await pass(350);
    expect(visibleText()).toBe('Copied');
  });

  it.each([
    'Failed',
    'Copied',
  ])('shows "%s" in full when it arrives while "Copied" fades out', async (message) => {
    await show({ message: 'Copied', timeout: 2000 });
    await pass(2100);
    expect(visibleText()).toBeNull();

    await show({ type: 'error', message });
    await pass(4900);
    expect(visibleText()).toBe(message);
    await pass(500);
    expect(screen.queryByText(message)).toBeNull();
  });

  it('shows one that arrives right after the last was closed', async () => {
    await show({ type: 'error', message: 'First' });
    await pass(1000);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await pass(100);
    await show({ type: 'error', message: 'Second' });
    await pass(4900);
    expect(visibleText()).toBe('Second');
  });

  it('gives a toast without a time 5 seconds, whatever the last one had', async () => {
    await show({ message: 'Copied', timeout: 2000 });
    await pass(2400);
    expect(screen.queryByText('Copied')).toBeNull();

    await show({ type: 'error', message: 'Failed' });
    await pass(4900);
    expect(visibleText()).toBe('Failed');
  });

  it('gives a repeated message its own time', async () => {
    const detail = { message: 'Copied', timeout: 2000 };
    await show(detail);
    await pass(1900);
    await show(detail);
    await pass(1900);
    expect(visibleText()).toBe('Copied');
    await pass(500);
    expect(screen.queryByText('Copied')).toBeNull();
  });
});
