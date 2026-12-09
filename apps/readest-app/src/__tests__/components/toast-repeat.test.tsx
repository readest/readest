import { act, render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { Toast } from '@/components/Toast';
import { eventDispatcher } from '@/utils/event';

vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 } }),
}));

it('shows and times out again a toast repeated while it fades', async () => {
  vi.useFakeTimers();
  render(<Toast />);
  const show = async () => {
    await act(() => eventDispatcher.dispatch('toast', { message: 'Link copied', timeout: 1000 }));
    await act(async () => vi.advanceTimersByTime(0));
  };
  const toast = () => document.querySelector('.toast');

  await show();
  await act(async () => vi.advanceTimersByTime(1100));
  expect(toast()?.className).toContain('opacity-0');
  await show();
  expect(toast()?.className).toContain('opacity-100');
  await act(async () => vi.advanceTimersByTime(1400));
  expect(toast()).toBeNull();
  vi.useRealTimers();
});
