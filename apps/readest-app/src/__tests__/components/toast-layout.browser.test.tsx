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
  insets.bottom = 0;
  document.documentElement.removeAttribute('dir');
});

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

// The toast fades and scales in, and daisyUI 5 gives the alert an entrance
// animation of its own. Both move the box while they run and
// `getBoundingClientRect` sees them, so run every animation under the toast to
// its end state instead of waiting on the clock.
const showToast = async (detail: Record<string, unknown>) => {
  render(<Toast />);
  await act(async () => {
    await eventDispatcher.dispatch('toast', detail);
  });
  const toast = document.querySelector('.toast') as HTMLElement;
  await waitFor(() => expect(toast.className).toContain('opacity-100'));
  await nextFrame();
  for (const animation of toast.getAnimations({ subtree: true })) animation.finish();
  await nextFrame();
  return toast;
};

describe('Toast layout', () => {
  it('keeps progress in place as the percentage changes', async () => {
    const detail = { id: 'ocr', timeout: 0, message: 'Preparing OCR' };
    const toast = await showToast(detail);
    const before = toast.getBoundingClientRect();
    expect(before.top).toBeCloseTo(TOP_BAR + TOAST_GAP, 0);
    await act(() =>
      eventDispatcher.dispatch('toast', {
        ...detail,
        message: 'Recognizing text: 80%',
        progress: 80,
      }),
    );
    expect(screen.getByRole('progressbar')).toHaveProperty('value', 80);
    expect(toast.getBoundingClientRect().left).toBeCloseTo(before.left, 0);
    expect(toast.getBoundingClientRect().height).toBeCloseTo(before.height, 0);
  });

  it('sizes an info toast to its message', async () => {
    const toast = await showToast({ type: 'info', message: 'Copied to clipboard' });
    const message = screen.getByText('Copied to clipboard');

    expect(message.getBoundingClientRect().width).toBeGreaterThan(0);
    // The whole message fits: `truncate` hides any overflow, so a collapsed
    // box shows an ellipsis at best and nothing at worst.
    expect(message.scrollWidth).toBeLessThanOrEqual(message.clientWidth);
    expect(toast.getBoundingClientRect().width).toBeGreaterThanOrEqual(
      message.getBoundingClientRect().width,
    );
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

  // Every toast is drawn in the same element, so a transition that covers its
  // position makes a new toast travel across the screen from the last one's place.
  it.each([
    [1024, 'info', { message: 'Syncing' }],
    [390, 'info', { message: 'Syncing' }],
    [1024, 'action', { message: 'Changed', action: { label: 'Undo', onClick: () => {} } }],
  ])('shows an error in its own place at once (%i px, after an %s toast)', async (width, _, last) => {
    await page.viewport(width, 768);
    const toast = await showToast(last);
    await act(async () => {
      await eventDispatcher.dispatch('toast', { type: 'error', message: 'Something went wrong' });
    });
    await nextFrame();
    const { left, top } = toast.getBoundingClientRect();
    for (const animation of toast.getAnimations({ subtree: true })) animation.finish();
    const end = toast.getBoundingClientRect();

    expect({ left, top }).toEqual({ left: end.left, top: end.top });
    expect(end.top).toBe(TOP_BAR + TOAST_GAP);
  });

  it.each(['info', 'error'])('centers an %s toast on a right-to-left phone', async (type) => {
    await page.viewport(390, 844);
    document.documentElement.setAttribute('dir', 'rtl');
    const box = (await showToast({ type, message: 'Copied to clipboard' })).getBoundingClientRect();

    expect(box.left + box.width / 2).toBeCloseTo(390 / 2, 0);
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

  // The bottom is where the Read Aloud player sits, with its pause button.
  it.each([
    [390, 'ltr'],
    [390, 'rtl'],
    [1024, 'ltr'],
  ])('puts a warning with an action under the top bar (%i px, %s)', async (width, dir) => {
    await page.viewport(width, 844);
    document.documentElement.setAttribute('dir', dir);
    const message = 'Narration unavailable, reading with another voice';
    const toast = await showToast({
      type: 'warning',
      message,
      action: { label: 'Retry', onClick: () => {} },
    });
    const box = toast.querySelector('.alert')!.getBoundingClientRect();

    expect(box.top).toBe(TOP_BAR + TOAST_GAP);
    expect(box.left).toBeGreaterThanOrEqual(TOAST_GAP);
    expect(box.right).toBeLessThanOrEqual(width - TOAST_GAP);
    expect(toast.querySelector('svg')).toBeTruthy();
    for (const name of ['Retry', 'Dismiss']) {
      const button = screen.getByRole('button', { name }).getBoundingClientRect();
      expect(button.left).toBeGreaterThanOrEqual(box.left);
      expect(button.right).toBeLessThanOrEqual(box.right);
    }
  });
});
