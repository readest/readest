import { renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { useOcrProgress } from '@/app/reader/hooks/useOcrProgress';
import { eventDispatcher } from '@/utils/event';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (text: string, values?: { progress: number }) =>
    text.replace('{{progress}}', String(values?.progress)),
}));

afterEach(() => vi.restoreAllMocks());

it('shows preparation once, monotonic page progress, then keeps background pages silent', () => {
  const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
  const { result, rerender } = renderHook(({ enabled }) => useOcrProgress(enabled, 'ja'), {
    initialProps: { enabled: true },
  });
  const progress = (status: string, value: number) =>
    result.current.onProgress({ status, progress: value });
  progress('loading model', 1);
  progress('loading language', 0);
  progress('loading language', 1);
  expect(dispatch).toHaveBeenCalledTimes(1);
  expect(dispatch.mock.calls[0]?.[1]).toMatchObject({
    message: 'Preparing text recognition...',
    placement: 'top',
    timeout: 0,
  });
  expect(dispatch.mock.calls[0]?.[1]).not.toHaveProperty('progress');
  progress('recognizing text', 0.6);
  expect(dispatch.mock.calls[1]?.[1]).toMatchObject({ timeout: 0 });
  progress('loading model', 0);
  progress('recognizing text', 0.2);
  progress('recognizing text', 1);
  result.current.onPageRecognized();
  progress('recognizing text', 0);
  result.current.onPageRecognized();
  expect(dispatch.mock.calls.map((call) => (call[1] as { progress?: number }).progress)).toEqual([
    undefined,
    60,
    99,
    100,
  ]);
  expect(dispatch.mock.calls.at(-1)?.[1]).toMatchObject({
    message: 'Text recognition continues in the background.',
  });
  rerender({ enabled: false });
  rerender({ enabled: true });
  progress('loading model', 0);
  expect(dispatch.mock.calls.filter(([event]) => event === 'toast')).toHaveLength(5);
  rerender({ enabled: false });
  rerender({ enabled: true });
  result.current.onPageRecognized();
  expect(dispatch.mock.calls.filter(([event]) => event === 'toast')).toHaveLength(5);
});

it('dismisses only its owned toast when disabled or unmounted', async () => {
  const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
  const { result, rerender, unmount } = renderHook(({ enabled }) => useOcrProgress(enabled, 'ja'), {
    initialProps: { enabled: true },
  });

  result.current.onProgress({ status: 'loading model', progress: 1 });
  const ocrToastId = (dispatch.mock.calls[0]?.[1] as { id?: string }).id;
  expect(ocrToastId).toEqual(expect.any(String));

  await eventDispatcher.dispatch('toast-dismissed', { id: ocrToastId });
  result.current.onProgress({ status: 'recognizing text', progress: 0.6 });
  result.current.onPageRecognized();
  expect(dispatch.mock.calls.filter(([event]) => event === 'toast')).toHaveLength(1);

  rerender({ enabled: false });
  expect(dispatch).toHaveBeenCalledWith('toast-dismiss', { id: ocrToastId });

  rerender({ enabled: true });
  result.current.onProgress({ status: 'loading model', progress: 1 });
  unmount();
  expect(dispatch.mock.calls.filter(([event]) => event === 'toast-dismiss')).toHaveLength(3);
});

it('drops the progress of a page turned away from before its text came', () => {
  const dispatch = vi.spyOn(eventDispatcher, 'dispatch');
  const { result } = renderHook(() => useOcrProgress(true, 'en'));
  result.current.onProgress({ status: 'recognizing text', progress: 0.4, pageIndex: 4 });
  const id = (dispatch.mock.calls[0]?.[1] as { id?: string }).id;

  result.current.onPageShown(4);
  expect(dispatch).not.toHaveBeenCalledWith('toast-dismiss', { id });
  result.current.onPageShown(5);
  expect(dispatch).toHaveBeenCalledWith('toast-dismiss', { id });
});
