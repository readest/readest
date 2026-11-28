// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FoliateView } from '@/types/view';

const h = vi.hoisted(() => ({
  markXRayNames: vi.fn(),
  available: true,
  entities: [{ name: 'Alice', aliases: ['Miss Alice'] }] as { name: string; aliases: string[] }[],
}));

vi.mock('@/app/reader/utils/xrayNames', () => ({ markXRayNames: h.markXRayNames }));
vi.mock('@/services/xray/xrayService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/xray/xrayService')>()),
  isXRayAvailable: () => h.available,
  getBookXRay: async () => ({ entities: h.entities }),
}));

import { useXRayNames } from '@/app/reader/hooks/useXRayNames';
import { useXRayStore } from '@/services/xray/xrayService';
import { useCustomDictionaryStore } from '@/store/customDictionaryStore';

const setInline = (xrayInline: boolean) =>
  useCustomDictionaryStore.setState((state) => ({ settings: { ...state.settings, xrayInline } }));

const makeView = (docs: Document[]) => {
  const view = new EventTarget() as unknown as FoliateView & EventTarget;
  Object.assign(view, {
    renderer: { getContents: () => docs.map((doc, index) => ({ doc, index })) },
  });
  return view;
};

const markedWith = (doc: Document) =>
  h.markXRayNames.mock.calls.filter(([marked]) => marked === doc).map(([, names]) => names);

beforeEach(() => {
  h.markXRayNames.mockReset();
  h.available = true;
  h.entities = [{ name: 'Alice', aliases: ['Miss Alice'] }];
  setInline(true);
});

describe('useXRayNames (#8015)', () => {
  it('underlines the names in every section shown, and in one loaded later', async () => {
    const first = document.implementation.createHTMLDocument('1');
    const later = document.implementation.createHTMLDocument('2');
    const view = makeView([first]);
    renderHook(() => useXRayNames('book-1', view, 'chapter1.xhtml'));
    await waitFor(() => expect(markedWith(first)).toEqual([['Alice', 'Miss Alice']]));

    view.dispatchEvent(new CustomEvent('load', { detail: { doc: later, index: 1 } }));
    expect(markedWith(later)).toEqual([['Alice', 'Miss Alice']]);
  });

  it('marks the names a new X-Ray knows', async () => {
    const doc = document.implementation.createHTMLDocument('1');
    renderHook(() => useXRayNames('book-1', makeView([doc]), 'chapter1.xhtml'));
    await waitFor(() => expect(markedWith(doc)).toHaveLength(1));

    h.entities = [...h.entities, { name: 'Rabbit', aliases: [] }];
    act(() => useXRayStore.setState(({ revision }) => ({ revision: revision + 1 })));
    await waitFor(() => expect(markedWith(doc).at(-1)).toEqual(['Alice', 'Miss Alice', 'Rabbit']));
  });

  it.each([
    ['switched off', () => setInline(false)],
    ['without premium', () => (h.available = false)],
  ])('clears the names %s', async (_label, turnOff) => {
    const doc = document.implementation.createHTMLDocument('1');
    renderHook(() => useXRayNames('book-1', makeView([doc]), 'chapter1.xhtml'));
    await waitFor(() => expect(markedWith(doc)).toHaveLength(1));

    act(() => {
      turnOff();
      useXRayStore.setState(({ revision }) => ({ revision: revision + 1 }));
    });
    await waitFor(() => expect(markedWith(doc).at(-1)).toEqual([]));
  });
});
