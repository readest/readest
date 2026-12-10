// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  AnnotationHoverProvider,
  useAnnotationHover,
} from '@/app/reader/components/AnnotationHoverProvider';
import type { FoliateView } from '@/types/view';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const setup = () => {
  const doc = document.implementation.createHTMLDocument();
  let docs: { doc: Document | null }[] = [{ doc }];
  const view = Object.assign(new EventTarget(), {
    renderer: { getContents: vi.fn(() => docs) },
  }) as unknown as FoliateView;
  return {
    doc,
    view,
    replaceDocs: (next: (Document | null)[]) => {
      docs = next.map((doc) => ({ doc }));
    },
  };
};

const renderHover = (view: FoliateView | null, enabled = true) => {
  const result = { current: false };
  const Bar = () => {
    result.current = useAnnotationHover();
    return null;
  };
  const tree = (view: FoliateView | null, enabled: boolean) => (
    <AnnotationHoverProvider view={view} enabled={enabled}>
      <Bar />
    </AnnotationHoverProvider>
  );
  const mounted = render(tree(view, enabled));
  return {
    result,
    unmount: mounted.unmount,
    rerender: ({ view, enabled }: { view: FoliateView | null; enabled: boolean }) =>
      mounted.rerender(tree(view, enabled)),
  };
};

it('follows a cursor written after the mousemove listener, without another mousemove', async () => {
  const { doc, view } = setup();
  const { result } = renderHover(view);
  await act(async () => {
    doc.dispatchEvent(new MouseEvent('mousemove'));
  });
  expect(result.current).toBe(false);
  await act(async () => {
    doc.body.style.cursor = 'pointer';
  });
  expect(result.current).toBe(true);
  await act(async () => {
    doc.body.style.cursor = '';
  });
  expect(result.current).toBe(false);
});

it.each([
  'missing',
  'replaced',
])('observes the current body when the old body was %s', async (previous) => {
  const { doc, view } = setup();
  if (previous === 'missing') doc.body.remove();
  const { result } = renderHover(view);
  await act(async () => {
    doc.dispatchEvent(new MouseEvent('mousemove'));
  });
  const body = doc.createElement('body');
  if (doc.body) doc.body.replaceWith(body);
  else doc.documentElement.append(body);
  await act(async () => {
    doc.dispatchEvent(new MouseEvent('mousemove'));
  });
  await act(async () => {
    body.style.cursor = 'pointer';
  });
  expect(result.current).toBe(true);
});

it.each([
  'mouseleave',
  'window-move',
  'blur',
  'relocate',
])('clears annotation hover on %s even when the cursor stays set', async (exit) => {
  const { doc, view } = setup();
  doc.body.style.cursor = 'pointer';
  const { result } = renderHover(view);
  await act(async () => {
    doc.dispatchEvent(new MouseEvent('mousemove'));
  });
  expect(result.current).toBe(true);
  await act(async () => {
    if (exit === 'mouseleave') doc.dispatchEvent(new MouseEvent('mouseleave'));
    else if (exit === 'window-move') window.dispatchEvent(new MouseEvent('mousemove'));
    else if (exit === 'blur') window.dispatchEvent(new FocusEvent('blur'));
    else view.dispatchEvent(new Event('relocate'));
  });
  expect(doc.body.style.cursor).toBe('pointer');
  expect(result.current).toBe(false);
  // A late style write from the old page must not re-disable the bars.
  await act(async () => {
    doc.body.style.cursor = '';
    doc.body.style.cursor = 'pointer';
  });
  expect(result.current).toBe(false);
});

it('attaches newly loaded pages and detaches evicted pages', async () => {
  const { doc, view, replaceDocs } = setup();
  const { result } = renderHover(view);
  const next = document.implementation.createHTMLDocument();
  next.body.style.cursor = 'pointer';
  await act(async () => {
    // Foliate may emit load before getContents exposes the page.
    view.dispatchEvent(new CustomEvent('load', { detail: { doc: next } }));
    next.dispatchEvent(new MouseEvent('mousemove'));
  });
  expect(result.current).toBe(true);
  await act(async () => {
    replaceDocs([next]);
    view.dispatchEvent(new Event('relocate'));
    doc.body.style.cursor = 'pointer';
    doc.dispatchEvent(new MouseEvent('mousemove'));
  });
  expect(result.current).toBe(false);
  await act(async () => {
    next.dispatchEvent(new MouseEvent('mousemove'));
  });
  expect(result.current).toBe(true);
});

it('ignores null iframe documents while tracking usable pages', async () => {
  const { doc, view, replaceDocs } = setup();
  replaceDocs([null, doc]);
  const { result } = renderHover(view);
  await act(async () => {
    doc.dispatchEvent(new MouseEvent('mousemove'));
    doc.body.style.cursor = 'pointer';
  });
  expect(result.current).toBe(true);
});

it('keeps concurrent loads attached while another page settles', async () => {
  const { doc, view, replaceDocs } = setup();
  const next = document.implementation.createHTMLDocument();
  replaceDocs([]);
  const { result } = renderHover(view);
  await act(async () => {
    // Fixed-layout pages announce load before getContents exposes them.
    view.dispatchEvent(new CustomEvent('load', { detail: { doc } }));
    view.dispatchEvent(new CustomEvent('load', { detail: { doc: next } }));
    doc.dispatchEvent(new MouseEvent('mousemove'));
    doc.body.style.cursor = 'pointer';
  });
  expect(result.current).toBe(true);
  await act(async () => {
    replaceDocs([doc]);
    view.dispatchEvent(new CustomEvent('create-overlay', { detail: { index: 0 } }));
    window.dispatchEvent(new MouseEvent('mousemove'));
  });
  expect(result.current).toBe(false);
  await act(async () => {
    next.dispatchEvent(new MouseEvent('mousemove'));
    next.body.style.cursor = 'pointer';
  });
  expect(result.current).toBe(true);
});

it('reattaches a settled page after relocation prunes its in-flight load', async () => {
  const { doc, view, replaceDocs } = setup();
  replaceDocs([]);
  const { result } = renderHover(view);
  await act(async () => {
    view.dispatchEvent(new CustomEvent('load', { detail: { doc } }));
    view.dispatchEvent(new Event('relocate'));
    replaceDocs([doc]);
    view.dispatchEvent(new CustomEvent('create-overlay', { detail: { index: 0 } }));
    doc.dispatchEvent(new MouseEvent('mousemove'));
    doc.body.style.cursor = 'pointer';
  });
  expect(result.current).toBe(true);
  await act(async () => {
    replaceDocs([]);
    view.dispatchEvent(new Event('relocate'));
    doc.dispatchEvent(new MouseEvent('mousemove'));
  });
  expect(result.current).toBe(false);
});

it('disconnects the old view and ignores input while disabled', async () => {
  const first = setup();
  const second = setup();
  first.doc.body.style.cursor = 'pointer';
  second.doc.body.style.cursor = 'pointer';
  const { result, rerender, unmount } = renderHover(first.view);
  await act(async () => {
    first.doc.dispatchEvent(new MouseEvent('mousemove'));
  });
  expect(result.current).toBe(true);
  rerender({ view: second.view, enabled: true });
  await act(async () => {
    first.doc.dispatchEvent(new MouseEvent('mousemove'));
  });
  expect(result.current).toBe(false);
  await act(async () => {
    second.doc.dispatchEvent(new MouseEvent('mousemove'));
  });
  expect(result.current).toBe(true);
  rerender({ view: second.view, enabled: false });
  await act(async () => {
    second.doc.dispatchEvent(new MouseEvent('mousemove'));
  });
  expect(result.current).toBe(false);
  unmount();
});

it('shares one tracker and only re-renders the bars on hover transitions', async () => {
  const { doc, view } = setup();
  const OriginalObserver = window.MutationObserver;
  const observer = vi.spyOn(window, 'MutationObserver').mockImplementation(function (callback) {
    return new OriginalObserver(callback);
  });
  const observe = vi.spyOn(OriginalObserver.prototype, 'observe');
  const getContents = vi.mocked(view.renderer.getContents);
  const renders = { parent: 0, viewer: 0, header: 0, footer: 0 };
  const Bar = ({ name }: { name: 'header' | 'footer' }) => {
    renders[name]++;
    return <output data-testid={name}>{String(useAnnotationHover())}</output>;
  };
  const Viewer = () => {
    renders.viewer++;
    return null;
  };
  const Book = () => {
    renders.parent++;
    return (
      <AnnotationHoverProvider view={view} enabled={true}>
        <Bar name='header' />
        <Viewer />
        <Bar name='footer' />
      </AnnotationHoverProvider>
    );
  };
  const { getByTestId, unmount } = render(<Book />);
  expect(observer).toHaveBeenCalledTimes(1);
  expect(getContents).toHaveBeenCalledTimes(1);
  const before = { ...renders };
  const style = vi.spyOn(doc.body, 'style', 'get');
  act(() => doc.dispatchEvent(new MouseEvent('mousemove')));
  const initialReads = style.mock.calls.length;
  // No repeated cursor reads, document scans, observer reattachments or renders.
  for (let n = 0; n < 1000; n++) act(() => doc.dispatchEvent(new MouseEvent('mousemove')));
  expect(renders).toEqual(before);
  expect(style).toHaveBeenCalledTimes(initialReads);
  expect(observe).toHaveBeenCalledTimes(1);
  expect(getContents).toHaveBeenCalledTimes(1);
  await act(async () => {
    doc.body.style.cursor = 'pointer';
  });
  expect(getByTestId('header').textContent).toBe('true');
  expect(getByTestId('footer').textContent).toBe('true');
  expect(renders).toEqual({ ...before, header: before.header + 1, footer: before.footer + 1 });
  const hoveredReads = style.mock.calls.length;
  for (let n = 0; n < 1000; n++) act(() => doc.dispatchEvent(new MouseEvent('mousemove')));
  expect(style).toHaveBeenCalledTimes(hoveredReads);
  expect(renders.header).toBe(before.header + 1);
  await act(async () => {
    doc.dispatchEvent(new MouseEvent('mouseleave'));
  });
  expect(getByTestId('header').textContent).toBe('false');
  expect(getByTestId('footer').textContent).toBe('false');
  expect(renders).toEqual({ ...before, header: before.header + 2, footer: before.footer + 2 });
  expect(observe).toHaveBeenCalledTimes(1);
  expect(getContents).toHaveBeenCalledTimes(1);
  unmount();
});

it('keeps split books independent', async () => {
  const first = setup();
  const second = setup();
  const a = renderHover(first.view);
  const b = renderHover(second.view);
  await act(async () => {
    first.doc.body.style.cursor = 'pointer';
    first.doc.dispatchEvent(new MouseEvent('mousemove'));
  });
  expect(a.result.current).toBe(true);
  expect(b.result.current).toBe(false);
  a.unmount();
  await act(async () => {
    second.doc.body.style.cursor = 'pointer';
    second.doc.dispatchEvent(new MouseEvent('mousemove'));
  });
  expect(b.result.current).toBe(true);
});

it('removes all document, view and window listeners on unmount', async () => {
  const { doc, view } = setup();
  const targets = [doc, view, window];
  const listeners = targets.map((target) => ({
    add: vi.spyOn(target, 'addEventListener'),
    remove: vi.spyOn(target, 'removeEventListener'),
  }));
  const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');
  const { unmount } = renderHover(view);
  await act(async () => {
    doc.dispatchEvent(new MouseEvent('mousemove'));
  });
  disconnect.mockClear();
  unmount();
  expect(disconnect).toHaveBeenCalled();
  for (const { add, remove } of listeners) {
    for (const [type, listener] of add.mock.calls) {
      expect(remove).toHaveBeenCalledWith(type, listener);
    }
  }
});

it('does no tracking while disabled and starts when a view becomes available', () => {
  const { view } = setup();
  const getContents = vi.mocked(view.renderer.getContents);
  const { rerender } = renderHover(view, false);
  expect(getContents).not.toHaveBeenCalled();
  rerender({ view: null, enabled: true });
  expect(getContents).not.toHaveBeenCalled();
  rerender({ view, enabled: true });
  expect(getContents).toHaveBeenCalledTimes(1);
});
