/**
 * A toast must size itself to its message and keep its distance from the top
 * bar.
 *
 * daisyUI 4 gave `.toast` `min-width: fit-content` and `padding: 1rem`, so the
 * component's own `w-auto` was a no-op and the alert sat 1rem below the `top`
 * the component computes for the header. daisyUI 5 swapped the min-width for
 * `width: max-content` and moved the padding into the insets: `w-auto` now
 * wins over the width, and a fixed box with `inset-inline: 50%` (toast-center)
 * and `width: auto` resolves to zero, collapsing every toast onto its icon.
 *
 * Needs real layout and real Tailwind, so it runs as a browser test.
 */

import { describe, it, expect, afterEach, beforeAll, vi } from 'vitest';
import { render, cleanup, act, screen, waitFor } from '@testing-library/react';
import { page } from 'vitest/browser';

const insets = vi.hoisted(() => ({ top: 0, right: 0, bottom: 0, left: 0 }));
vi.mock('@/store/themeStore', () => ({
  useThemeStore: () => ({ safeAreaInsets: insets }),
}));

const { Toast } = await import('@/components/Toast');
const { eventDispatcher } = await import('@/utils/event');
await import('@/styles/globals.css');

// The offset the component computes for the reader/library top bar, plus the
// 1rem `.toast` padding daisyUI 4 drew between that offset and the alert.
const TOP_BAR = 44;
const TOAST_GAP = 16;
const TOAST_MAX_WIDTH = 640;

beforeAll(async () => {
  await page.viewport(1024, 768);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  insets.bottom = 0;
  document.documentElement.removeAttribute('dir');
});

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

// The toast fades and scales in, and daisyUI 5 gives the alert an entrance
// animation of its own. Both move the box while they run and
// `getBoundingClientRect` sees them, so run every animation under the toast to
// its end state instead of waiting on the clock.
const showToast = async (detail: Record<string, unknown>, finishAnimations = true) => {
  render(<Toast />);
  await act(async () => {
    await eventDispatcher.dispatch('toast', detail);
  });
  const toast = document.querySelector('.toast') as HTMLElement;
  await waitFor(() => expect(toast.className).toContain('opacity-100'));
  await nextFrame();
  if (finishAnimations) {
    for (const animation of toast.getAnimations({ subtree: true })) animation.finish();
  }
  await nextFrame();
  return toast;
};

describe('Toast layout', () => {
  it('keeps OCR progress and errors in one stable toast', async () => {
    const toast = await showToast(
      { type: 'info', message: 'Recognizing text', placement: 'top', progress: 42 },
      false,
    );
    const message = screen.getByText('Recognizing text');
    const progress = screen.getByRole('progressbar') as HTMLProgressElement;

    expect(message.getBoundingClientRect().width).toBeGreaterThan(0);
    // The whole message fits: `truncate` hides any overflow, so a collapsed
    // box shows an ellipsis at best and nothing at worst.
    expect(message.scrollWidth).toBeLessThanOrEqual(message.clientWidth);
    expect(toast.getBoundingClientRect().width).toBeGreaterThanOrEqual(
      message.getBoundingClientRect().width,
    );
    expect(progress.value).toBe(42);
    expect(toast.className).toContain('toast-top');
    expect(getComputedStyle(toast).transitionProperty).not.toBe('all');
    const alert = toast.querySelector('.alert')!;
    for (let frame = 0; frame < 5; frame += 1) {
      expect(alert.getBoundingClientRect().top).toBeCloseTo(TOP_BAR + TOAST_GAP, 0);
      expect(alert.getBoundingClientRect().right).toBeCloseTo(window.innerWidth - TOAST_GAP, 0);
      await nextFrame();
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await act(async () => {
      await eventDispatcher.dispatch('toast', {
        type: 'info',
        message: 'Recognizing text',
        placement: 'top',
        progress: 42,
        timeout: 40,
      });
    });
    await act(async () => vi.advanceTimersByTimeAsync(40));
    expect(toast.className).toContain('opacity-0');
    await act(async () => {
      await eventDispatcher.dispatch('toast', {
        type: 'info',
        message: 'Recognizing text: 80%',
        placement: 'top',
        progress: 80,
      });
    });
    expect(document.querySelectorAll('.toast')).toHaveLength(1);
    expect(document.querySelector('.toast')).toBe(toast);
    expect(progress.value).toBe(80);
    expect(alert.getBoundingClientRect().top).toBeCloseTo(TOP_BAR + TOAST_GAP, 0);
    expect(alert.getBoundingClientRect().right).toBeCloseTo(window.innerWidth - TOAST_GAP, 0);
    await act(async () => vi.advanceTimersByTimeAsync(350));
    expect(document.querySelector('.toast')).toBe(toast);
    expect(toast.className).toContain('opacity-100');
    await act(async () => {
      await eventDispatcher.dispatch('toast', {
        type: 'error',
        message: 'Text recognition failed',
        placement: 'top',
      });
    });
    expect(document.querySelectorAll('.toast')).toHaveLength(1);
    expect(document.querySelector('.toast')).toBe(toast);
    for (let frame = 0; frame < 5; frame += 1) {
      expect(alert.getBoundingClientRect().top).toBeCloseTo(TOP_BAR + TOAST_GAP, 0);
      expect(alert.getBoundingClientRect().right).toBeCloseTo(window.innerWidth - TOAST_GAP, 0);
      await nextFrame();
    }
  });

  it('dismisses an owned toast without touching unrelated toasts', async () => {
    await showToast({ type: 'info', message: 'OCR progress', placement: 'top', id: 'ocr-toast' });

    await act(async () => {
      await eventDispatcher.dispatch('toast-dismiss', { id: 'other-toast' });
    });
    expect(screen.getByText('OCR progress')).toBeTruthy();

    await act(async () => {
      await eventDispatcher.dispatch('toast-dismiss', { id: 'ocr-toast' });
      await eventDispatcher.dispatch('toast-dismiss', { id: 'ocr-toast' });
      await eventDispatcher.dispatch('toast', { type: 'info', message: 'Copied to clipboard' });
    });
    await waitFor(() => expect(screen.getByText('Copied to clipboard')).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(screen.getByText('Copied to clipboard')).toBeTruthy();
  });

  it('keeps a zero-timeout toast visible until it is dismissed', async () => {
    vi.useFakeTimers();
    render(<Toast />);
    await act(async () => {
      await eventDispatcher.dispatch('toast', {
        type: 'info',
        message: 'Preparing text recognition...',
        placement: 'top',
        id: 'ocr-toast',
        timeout: 0,
      });
    });

    await act(async () => vi.advanceTimersByTimeAsync(60_001));
    expect(screen.getByText('Preparing text recognition...')).toBeTruthy();

    await act(async () => {
      screen.getByRole('button', { name: 'Dismiss' }).click();
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(screen.queryByText('Preparing text recognition...')).toBeNull();
  });

  it('centers the info toast on the viewport', async () => {
    const toast = await showToast({ type: 'info', message: 'Copied to clipboard' });
    const box = toast.getBoundingClientRect();

    expect(box.left + box.width / 2).toBeCloseTo(window.innerWidth / 2, 0);
    expect(box.top + box.height / 2).toBeCloseTo(window.innerHeight / 2, 0);
  });

  it('keeps a top toast below the top bar', async () => {
    const toast = await showToast({ type: 'error', message: 'Something went wrong' });
    const alert = toast.querySelector('.alert') as HTMLElement;

    expect(alert.getBoundingClientRect().top).toBe(TOP_BAR + TOAST_GAP);
    expect(screen.getByText('Something went wrong').getBoundingClientRect().width).toBeGreaterThan(
      0,
    );
  });

  it('keeps a long error toast inside the mobile viewport gutters', async () => {
    await page.viewport(390, 844);
    const toast = await showToast({
      type: 'error',
      message:
        'The connection could not be completed because the remote server returned an unexpected response.',
    });
    const alert = toast.querySelector('.alert') as HTMLElement;
    const box = alert.getBoundingClientRect();

    expect(box.left).toBeGreaterThanOrEqual(TOAST_GAP);
    expect(box.right).toBeLessThanOrEqual(window.innerWidth - TOAST_GAP);
  });

  it('keeps a long info toast within the desktop width cap', async () => {
    await page.viewport(1024, 768);
    const toast = await showToast({
      type: 'info',
      message: 'A'.repeat(200),
    });

    expect(toast.getBoundingClientRect().width).toBeLessThanOrEqual(TOAST_MAX_WIDTH);
  });

  it.each([
    'ltr',
    'rtl',
  ])('puts a toast with an action at the bottom of a phone (%s)', async (dir) => {
    await page.viewport(390, 844);
    insets.bottom = 34;
    document.documentElement.setAttribute('dir', dir);
    const message = '5 livres marqués comme terminés dans la bibliothèque';
    const toast = await showToast({ message, action: { label: 'Annuler', onClick: () => {} } });
    const box = toast.querySelector('.alert')!.getBoundingClientRect();

    expect(box.left + box.width / 2).toBeCloseTo(390 / 2, 0);
    expect(box.left).toBeGreaterThanOrEqual(TOAST_GAP);
    expect(844 - box.bottom).toBe(34 + TOAST_GAP);
    // The whole message shows: it wraps, unlike the one of a plain toast.
    const text = screen.getByText(message);
    expect(text.scrollWidth).toBeLessThanOrEqual(text.clientWidth);
    const button = screen.getByRole('button', { name: 'Annuler' }).getBoundingClientRect();
    expect(button.height).toBeGreaterThanOrEqual(44);
    expect(button.right).toBeLessThanOrEqual(box.right);
    expect(button.left).toBeGreaterThanOrEqual(box.left);
  });
});
