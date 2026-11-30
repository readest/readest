// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

const PAGE_1 = 'epubcfi(/6/8!/4/2,/2/1:0,/8/1:9)';
const PAGE_2 = 'epubcfi(/6/8!/4/2,/10/1:0,/16/1:9)';

beforeEach(() => {
  h.markXRayNames.mockReset();
  h.available = true;
  h.entities = [{ name: 'Alice', aliases: ['Miss Alice'] }];
  setInline(true);
});

afterEach(cleanup);

describe('useXRayNames (#8015)', () => {
  it('underlines the names in every section shown, and in one loaded later', async () => {
    const first = document.implementation.createHTMLDocument('1');
    const later = document.implementation.createHTMLDocument('2');
    const view = makeView([first]);
    renderHook(() => useXRayNames('book-1', view, PAGE_1, 0));
    await waitFor(() => expect(markedWith(first)).toEqual([['Alice', 'Miss Alice']]));

    view.dispatchEvent(new CustomEvent('load', { detail: { doc: later, index: 1 } }));
    expect(markedWith(later)).toEqual([['Alice', 'Miss Alice']]);
  });

  it('marks the names a new X-Ray knows', async () => {
    const doc = document.implementation.createHTMLDocument('1');
    const view = makeView([doc]);
    renderHook(() => useXRayNames('book-1', view, PAGE_1, 0));
    await waitFor(() => expect(markedWith(doc)).toHaveLength(1));

    h.entities = [...h.entities, { name: 'Rabbit', aliases: [] }];
    act(() => useXRayStore.setState(({ revision }) => ({ revision: revision + 1 })));
    await waitFor(() => expect(markedWith(doc).at(-1)).toEqual(['Alice', 'Miss Alice', 'Rabbit']));
  });

  // The X-Ray's names stop at the page: a turn within a section can reach more.
  it('marks a name the page reaches, and leaves the page alone on a turn that reaches none', async () => {
    const doc = document.implementation.createHTMLDocument('1');
    const view = makeView([doc]);
    const { rerender } = renderHook(({ location }) => useXRayNames('book-1', view, location, 0), {
      initialProps: { location: PAGE_1 },
    });
    await waitFor(() => expect(markedWith(doc)).toHaveLength(1));

    rerender({ location: PAGE_2 });
    await act(async () => {});
    expect(markedWith(doc)).toHaveLength(1);

    h.entities = [...h.entities, { name: 'Rabbit', aliases: [] }];
    rerender({ location: PAGE_1 });
    await waitFor(() => expect(markedWith(doc).at(-1)).toEqual(['Alice', 'Miss Alice', 'Rabbit']));
  });

  // Word Lens moves a hinted word into a <ruby>, and back out, which empties
  // the underline's range.
  it('marks again once Word Lens or a translation rewrites the text', async () => {
    const doc = document.implementation.createHTMLDocument('1');
    const view = makeView([doc]);
    const { rerender } = renderHook(({ epoch }) => useXRayNames('book-1', view, PAGE_1, epoch), {
      initialProps: { epoch: 0 },
    });
    await waitFor(() => expect(markedWith(doc)).toHaveLength(1));

    rerender({ epoch: 1 });
    await waitFor(() => expect(markedWith(doc)).toHaveLength(2));
    expect(markedWith(doc)[1]).toEqual(['Alice', 'Miss Alice']);
  });

  it.each([
    ['switched off', () => setInline(false)],
    ['without premium', () => (h.available = false)],
  ])('clears the names %s', async (_label, turnOff) => {
    const doc = document.implementation.createHTMLDocument('1');
    const view = makeView([doc]);
    renderHook(() => useXRayNames('book-1', view, PAGE_1, 0));
    await waitFor(() => expect(markedWith(doc)).toHaveLength(1));

    act(() => {
      turnOff();
      useXRayStore.setState(({ revision }) => ({ revision: revision + 1 }));
    });
    await waitFor(() => expect(markedWith(doc).at(-1)).toEqual([]));
  });

  it('leaves the page alone while switched off', async () => {
    setInline(false);
    const doc = document.implementation.createHTMLDocument('1');
    const view = makeView([doc]);
    const { rerender } = renderHook(({ location }) => useXRayNames('book-1', view, location, 0), {
      initialProps: { location: PAGE_1 },
    });
    rerender({ location: PAGE_2 });
    await act(async () => {});
    expect(h.markXRayNames).not.toHaveBeenCalled();
  });
});
