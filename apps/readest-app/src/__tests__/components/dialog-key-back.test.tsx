import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { eventDispatcher } from '@/utils/event';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (value: string) => value,
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: null }),
}));

const { default: Dialog } = await import('@/components/Dialog');

afterEach(cleanup);

// The key listeners are bound once per open; a dialog with pages of its own
// passes onBack only while it is on an inner one.
describe('Dialog key Back', () => {
  it.each([
    ['Escape', () => fireEvent.keyDown(window, { key: 'Escape' })],
    [
      'Back',
      () => act(() => void eventDispatcher.dispatchSync('native-key-down', { keyName: 'Back' })),
    ],
  ])('calls the onBack or onClose of the moment on %s', (_name, press) => {
    const onBack = vi.fn();
    const onClose = vi.fn();
    const { rerender } = render(
      <Dialog isOpen onClose={onClose}>
        page
      </Dialog>,
    );
    rerender(
      <Dialog isOpen onClose={onClose} onBack={onBack}>
        page
      </Dialog>,
    );
    press();
    expect([onBack.mock.calls.length, onClose.mock.calls.length]).toEqual([1, 0]);

    rerender(
      <Dialog isOpen onClose={onClose}>
        page
      </Dialog>,
    );
    press();
    expect([onBack.mock.calls.length, onClose.mock.calls.length]).toEqual([1, 1]);
  });
});
