// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WholePageButton from '@/app/reader/components/WholePageButton';
import { panelRenderers } from '@/app/reader/utils/pageOverflow';

const h = vi.hoisted(() => {
  const docs = [{ name: 'next page' }, { name: 'page on screen' }];
  const renderer = Object.assign(new EventTarget(), {
    getContents: () => docs.map((doc) => ({ doc })),
  });
  return {
    docs,
    renderer,
    closePanel: vi.fn((doc: unknown) => doc === docs[1]),
    store: { hoveredBookKey: '', bottomBarTab: '', drawingEnabled: false },
  };
});

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/app/reader/utils/comicPanels', () => ({ closePanel: h.closePanel }));
vi.mock('@/store/readerStore', () => ({
  useReaderStore: (select: (s: unknown) => unknown) =>
    select({
      ...h.store,
      getView: () => ({ renderer: h.renderer }),
      viewStates: { book1: { drawingEnabled: h.store.drawingEnabled } },
    }),
}));

const show = (isPanel: boolean) =>
  act(() => {
    if (isPanel) panelRenderers.add(h.renderer);
    else panelRenderers.delete(h.renderer);
    h.renderer.dispatchEvent(new Event('panel-change'));
  });
const renderButton = () =>
  render(<WholePageButton bookKey='book1' gridInsets={{ top: 0, right: 0, bottom: 0, left: 0 }} />);
const button = () => screen.queryByRole('button', { name: 'Show Whole Page' });

afterEach(() => {
  cleanup();
  panelRenderers.delete(h.renderer);
  Object.assign(h.store, { hoveredBookKey: '', bottomBarTab: '', drawingEnabled: false });
  vi.clearAllMocks();
});

describe('WholePageButton', () => {
  it('shows only while a panel does', () => {
    renderButton();
    expect(button()).toBeNull();
    show(true);
    expect(button()).not.toBeNull();
    show(false);
    expect(button()).toBeNull();
  });

  it('shows for a panel that was there first, and goes back from it', () => {
    show(true);
    renderButton();
    fireEvent.click(button()!);
    expect(h.closePanel).toHaveLastReturnedWith(true);
  });

  it('stays out of the way of drawing and of an open phone toolbar panel', () => {
    show(true);
    h.store.drawingEnabled = true;
    renderButton();
    expect(button()).toBeNull();
    cleanup();
    Object.assign(h.store, {
      drawingEnabled: false,
      hoveredBookKey: 'book1',
      bottomBarTab: 'progress',
    });
    renderButton();
    expect(button()).toBeNull();
  });
});
