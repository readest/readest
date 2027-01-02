/**
 * The alert surface must not resize with its own content.
 *
 * Every call site mounts the alert as the lone child of a
 * `fixed inset-x-0 flex justify-center` bar. A flex item sizes to its content
 * unless it is given a definite width, so the alert box measured itself off its
 * longest line and jumped whenever that text changed — most visibly in
 * DeleteConfirmAlert, where flipping the purge toggle swaps in a longer
 * description and relabels the confirm button (issue: the popup grows/shrinks
 * mid-interaction).
 *
 * Needs real layout and real Tailwind, so it runs as a browser test.
 */

import { describe, it, expect, afterEach, beforeAll, onTestFinished, vi } from 'vitest';
import { act, render, cleanup, fireEvent, screen } from '@testing-library/react';
import { page, userEvent } from 'vitest/browser';
import type { FoliateView } from '@/types/view';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: null }),
}));
vi.mock('@/store/deviceStore', () => ({
  useDeviceControlStore: () => ({
    acquireBackKeyInterception: vi.fn(),
    releaseBackKeyInterception: vi.fn(),
  }),
}));

vi.mock('@/utils/open', () => ({ openReadingLink: vi.fn() }));

const { default: Alert } = await import('@/components/Alert');
const { default: ExternalLinkConfirm } = await import(
  '@/app/reader/components/ExternalLinkConfirm'
);
const { default: DeleteConfirmAlert } = await import('@/components/DeleteConfirmAlert');
await import('@/styles/globals.css');

beforeAll(async () => {
  await page.viewport(1024, 768);
});
afterEach(() => cleanup());

// The container both DeleteConfirmAlert call sites (Bookshelf, BookDetailModal)
// and the plain-Alert ones (StorageManager, ClipSignInAlert) render into.
const AlertBar: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className='fixed bottom-0 left-0 right-0 z-50 flex justify-center'>{children}</div>
);

const alertWidth = () => screen.getByRole('alert').getBoundingClientRect().width;

describe('Alert width stability', () => {
  it('keeps the delete popup at one width across the purge toggle', () => {
    render(
      <AlertBar>
        <DeleteConfirmAlert
          title='Confirm Deletion'
          message='Are you sure to delete 1 selected book(s)?'
          showPurgeToggle
          onCancel={vi.fn()}
          onConfirm={vi.fn()}
        />
      </AlertBar>,
    );

    const before = alertWidth();
    fireEvent.click(screen.getByRole('checkbox'));
    // The toggle swapped in the longer warning copy and the longer button label.
    expect(screen.getByText('Purge & Delete')).toBeTruthy();
    expect(alertWidth()).toBe(before);
  });

  it('keeps scope selection safe and the dialog stable in a narrow RTL e-ink view', async () => {
    await page.viewport(360, 640);
    const onConfirm = vi.fn();
    const onConfirmDeviceOnly = vi.fn();
    render(
      <div data-eink='true' dir='rtl'>
        <AlertBar>
          <DeleteConfirmAlert
            title='Confirm Deletion'
            message='Are you sure to delete 4 selected books?'
            showPurgeToggle
            deviceOnlyCount={3}
            onCancel={vi.fn()}
            onConfirm={onConfirm}
            onConfirmDeviceOnly={onConfirmDeviceOnly}
          />
        </AlertBar>
      </div>,
    );

    const before = alertWidth();
    const library = screen.getByRole<HTMLInputElement>('radio', {
      name: 'Remove from Cloud & Device',
    });
    const device = screen.getByRole<HTMLInputElement>('radio', { name: 'Remove from Device Only' });
    library.focus();
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(device.checked).toBe(true);
    expect(library.checked).toBe(false);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onConfirmDeviceOnly).not.toHaveBeenCalled();
    expect(alertWidth()).toBe(before);
    expect(before).toBeLessThanOrEqual(360);

    await page.getByRole('button', { name: 'Remove', exact: true }).click();
    expect(onConfirmDeviceOnly).toHaveBeenCalledOnce();
    expect(onConfirm).not.toHaveBeenCalled();
    await page.viewport(1024, 768);
  });

  // The choices moved under the finger that had just picked one (#10339).
  it.each([
    [360, false],
    [360, true],
    [1024, false],
    [1024, true],
  ])('keeps every choice in place across the scopes at %ipx (purge: %s)', async (width, purge) => {
    await page.viewport(width, 768);
    onTestFinished(() => page.viewport(1024, 768));
    render(
      <AlertBar>
        <DeleteConfirmAlert
          title='Confirm Deletion'
          message='Are you sure to delete 4 selected books?'
          showPurgeToggle
          deviceOnlyCount={3}
          onCancel={vi.fn()}
          onConfirm={vi.fn()}
          onConfirmDeviceOnly={vi.fn()}
        />
      </AlertBar>,
    );
    const tops = () =>
      [screen.getByRole('alert'), ...screen.getAllByRole('radio')].map(
        (element) => element.getBoundingClientRect().top,
      );

    if (purge) fireEvent.click(screen.getByRole('checkbox'));
    const before = tops();
    fireEvent.click(screen.getByRole('radio', { name: 'Remove from Device Only' }));
    expect(tops()).toEqual(before);
  });

  it('sizes the delete popup like every other alert', () => {
    const { unmount } = render(
      <AlertBar>
        <Alert title='Confirm Deletion' message='Short.' onCancel={vi.fn()} onConfirm={vi.fn()} />
      </AlertBar>,
    );
    const plain = alertWidth();
    unmount();

    render(
      <AlertBar>
        <DeleteConfirmAlert
          title='Confirm Deletion'
          message='Are you sure to delete 1 selected book(s)?'
          showPurgeToggle
          onCancel={vi.fn()}
          onConfirm={vi.fn()}
        />
      </AlertBar>,
    );
    expect(alertWidth()).toBe(plain);
  });

  it('does not size a plain alert off its message', () => {
    const { unmount } = render(
      <AlertBar>
        <Alert title='Title' message='Short.' onCancel={vi.fn()} onConfirm={vi.fn()} />
      </AlertBar>,
    );
    const short = alertWidth();
    unmount();

    render(
      <AlertBar>
        <Alert
          title='Title'
          message={'A considerably longer message that would otherwise stretch the alert surface.'}
          onCancel={vi.fn()}
          onConfirm={vi.fn()}
        />
      </AlertBar>,
    );
    expect(alertWidth()).toBe(short);
  });
});

// #8150: daisyUI draws an unselected radio's ring at 20% ink, which nearly
// vanishes on a grayscale e-ink panel. The scope choice must stay readable there.
// A URL has no spaces to wrap at: it ran out of the dialog and off the screen.
describe('the URL of an external link', () => {
  const ask = async (href: string) => {
    await page.viewport(393, 700);
    onTestFinished(() => page.viewport(1024, 768));
    const view = new EventTarget() as unknown as FoliateView;
    render(<ExternalLinkConfirm view={view} />);
    act(() => {
      view.dispatchEvent(new CustomEvent('external-link', { detail: { href }, cancelable: true }));
    });
    return screen.getByText(href);
  };

  it('wraps inside the dialog', async () => {
    const href = `https://books.example/${'a1b2c3d4'.repeat(20)}`;
    const url = await ask(href);
    expect(url.scrollWidth).toBeLessThanOrEqual(url.clientWidth);
    expect(url.scrollHeight).toBeLessThanOrEqual(url.clientHeight);
    expect(url.clientHeight).toBeGreaterThan(40);
  });

  it('scrolls when it is longer than the screen, with the buttons in reach', async () => {
    const url = await ask(`https://books.example/?token=${'a1b2c3d4'.repeat(400)}`);
    expect(url.scrollWidth).toBeLessThanOrEqual(url.clientWidth);
    const dialog = screen.getByRole('alert').getBoundingClientRect();
    expect(dialog.top).toBeGreaterThanOrEqual(0);
    expect(dialog.bottom).toBeLessThanOrEqual(window.innerHeight);
    expect(url.scrollHeight).toBeGreaterThan(url.clientHeight);
    expect(getComputedStyle(url).overflowY).toBe('auto');
  });
});

describe('Delete scope radios on e-ink', () => {
  afterEach(() => {
    document.documentElement.removeAttribute('data-eink');
    document.documentElement.removeAttribute('data-theme');
  });

  it('draws the unselected radio ring in full ink', () => {
    document.documentElement.setAttribute('data-theme', 'default-light');
    document.documentElement.setAttribute('data-eink', 'true');
    render(
      <AlertBar>
        <DeleteConfirmAlert
          title='Confirm Deletion'
          message='Are you sure to delete 4 selected books?'
          deviceOnlyCount={3}
          onCancel={vi.fn()}
          onConfirm={vi.fn()}
          onConfirmDeviceOnly={vi.fn()}
        />
      </AlertBar>,
    );
    const ink = document.createElement('div');
    ink.className = 'text-base-content';
    document.body.appendChild(ink);
    const inkColor = getComputedStyle(ink).color;
    ink.remove();

    const unselected = screen.getByRole('radio', { name: 'Remove from Device Only' });
    expect(getComputedStyle(unselected).borderTopColor).toBe(inkColor);
  });
});
