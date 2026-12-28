// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

const h = vi.hoisted(() => ({
  endQuoteVisit: vi.fn(),
  syncBookXRay: vi.fn(),
  updateXRay: vi.fn(),
}));

vi.mock('@/services/xray/xrayService', () => ({
  endQuoteVisit: h.endQuoteVisit,
  syncBookXRay: h.syncBookXRay,
  updateXRay: h.updateXRay,
}));

import { useXRayAutoUpdate } from '@/app/reader/hooks/useXRayAutoUpdate';
import { BUILTIN_PROVIDER_IDS } from '@/services/dictionaries/types';
import { useCustomDictionaryStore } from '@/store/customDictionaryStore';
import { useReaderStore } from '@/store/readerStore';

afterEach(cleanup);

test('syncs the X-Ray again once the dictionary settings that switch it on load', () => {
  renderHook(() => useXRayAutoUpdate('hash-1', undefined));
  expect(h.syncBookXRay).toHaveBeenCalledTimes(1);
  // The settings of a reader just opened load after its first render.
  act(() =>
    useCustomDictionaryStore.setState(({ settings }) => ({
      settings: {
        ...settings,
        providerEnabled: { ...settings.providerEnabled, [BUILTIN_PROVIDER_IDS.xray]: true },
      },
    })),
  );
  expect(h.syncBookXRay).toHaveBeenCalledTimes(2);
  expect(h.syncBookXRay).toHaveBeenLastCalledWith('hash-1');
});

test.each([
  ['the selection toolbar', { annotationToolbarItems: ['xray'] }],
  ['its More drawer', { annotationToolbarItems: [], annotationToolbarMoreItems: ['xray'] }],
])('syncs the X-Ray again once X-Ray is added to %s', (_place, viewSettings) => {
  h.syncBookXRay.mockClear();
  useReaderStore.setState({ viewStates: {} });
  renderHook(() => useXRayAutoUpdate('hash-2', undefined));
  expect(h.syncBookXRay).toHaveBeenCalledTimes(1);
  act(() =>
    useReaderStore.setState(({ viewStates }) => ({
      viewStates: {
        ...viewStates,
        'hash-2': { viewSettings } as unknown as (typeof viewStates)[string],
      },
    })),
  );
  expect(h.syncBookXRay).toHaveBeenCalledTimes(2);
});

test('tells of every page, also with updating while reading off', () => {
  const { rerender } = renderHook(({ location }) => useXRayAutoUpdate('hash-3', location), {
    initialProps: { location: undefined as string | undefined },
  });
  rerender({ location: 'cfi-1' });
  rerender({ location: 'cfi-2' });
  expect(h.endQuoteVisit.mock.calls).toEqual([
    ['hash-3', 'cfi-1'],
    ['hash-3', 'cfi-2'],
  ]);
});
