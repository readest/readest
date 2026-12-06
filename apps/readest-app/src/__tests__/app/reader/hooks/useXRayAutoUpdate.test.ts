// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

const h = vi.hoisted(() => ({ syncBookXRay: vi.fn(), updateXRay: vi.fn() }));

vi.mock('@/services/xray/xrayService', () => ({
  syncBookXRay: h.syncBookXRay,
  updateXRay: h.updateXRay,
}));

import { useXRayAutoUpdate } from '@/app/reader/hooks/useXRayAutoUpdate';
import { BUILTIN_PROVIDER_IDS } from '@/services/dictionaries/types';
import { useCustomDictionaryStore } from '@/store/customDictionaryStore';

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
