/**
 * Android's navigation buttons (#9231) cover the bottom of the screen, or a side
 * of a phone held landscape. A page and its fixed dialogs and sheets are laid
 * out beside them; the reader keeps the whole screen and only what shows with
 * its toolbars stays clear.
 *
 * Needs real layout and the real stylesheet, so it runs as a browser test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { page } from 'vitest/browser';

import '@/styles/globals.css';

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { isAndroidApp: true, isMobile: true } }),
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));
vi.mock('@/hooks/useKeyDownActions', () => ({ useKeyDownActions: () => {} }));

const { useThemeStore } = await import('@/store/themeStore');
const { default: ImageViewer } = await import('@/app/reader/components/ImageViewer');
const { default: TableViewer } = await import('@/app/reader/components/TableViewer');
const { default: BookContextMenuPopup } = await import(
  '@/app/library/components/BookContextMenuPopup'
);

const root = document.documentElement;
const setBar = (state: 'beside' | 'over' | null, { right = 0, bottom = 0, left = 0 }) => {
  if (state) root.dataset['navigationBar'] = state;
  root.style.setProperty('--navigation-bar-right', `${right}px`);
  root.style.setProperty('--navigation-bar-bottom', `${bottom}px`);
  root.style.setProperty('--navigation-bar-left', `${left}px`);
  useThemeStore.setState({ navigationBarInsets: { top: 0, right, bottom, left } });
};
const box = (id: string) => {
  const { left, top, right, bottom } = document
    .querySelector(`[data-testid="${id}"]`)!
    .getBoundingClientRect();
  return { left, top, right, bottom };
};
const Page = () => (
  <>
    <div data-testid='page' className='full-height' />
    <div data-testid='catalog' className='absolute inset-x-0 top-0 h-screen' />
    <div data-testid='toast' className='toast toast-top sm:toast-end toast-center'>
      <div className='w-20' />
    </div>
    <div data-testid='sheet' className='fixed inset-0' />
    <dialog data-testid='dialog' open className='modal h-full w-full sm:w-full' />
  </>
);

beforeEach(async () => {
  root.className = 'edge-to-edge';
  // The test runner's page gives the body a minimum height, which the app does not.
  document.body.style.minHeight = '0';
  await page.viewport(412, 900);
});
afterEach(() => {
  cleanup();
  root.className = '';
  delete root.dataset['navigationBar'];
  useThemeStore.setState({ navigationBarInsets: null });
  root.removeAttribute('style');
  root.removeAttribute('dir');
  document.body.removeAttribute('style');
});

describe('layout with the navigation buttons', () => {
  it('ends a page, its sheets and its dialogs above a bottom bar', () => {
    setBar('beside', { bottom: 48 });
    render(<Page />);
    const above = { left: 0, top: 0, right: 412, bottom: 852 };
    expect(box('page')).toEqual(above);
    expect(box('catalog')).toEqual(above);
    expect(box('sheet')).toEqual(above);
    expect(box('dialog')).toEqual(above);
  });

  it('ends them beside a side bar in landscape', async () => {
    await page.viewport(900, 412);
    setBar('beside', { right: 48 });
    render(<Page />);
    const beside = { left: 0, top: 0, right: 852, bottom: 412 };
    expect(box('page')).toEqual(beside);
    expect(box('catalog')).toEqual(beside);
    expect(box('toast').right).toBe(836);
    expect(box('sheet')).toEqual(beside);
    expect(box('dialog')).toEqual(beside);
  });

  it('keeps the reader full screen and only its dialogs clear', () => {
    setBar('over', { bottom: 48 });
    render(<Page />);
    expect(box('page').bottom).toBe(900);
    expect(box('dialog')).toEqual({ left: 0, top: 0, right: 412, bottom: 852 });
  });

  it('keeps a toast at the side of the reader clear of the buttons', async () => {
    await page.viewport(900, 412);
    render(<Page />);
    expect(box('toast').right).toBe(884);
    setBar('over', { right: 48 });
    expect(box('toast').right).toBe(836);
    root.dir = 'rtl';
    setBar('over', { left: 48 });
    expect(box('toast').left).toBe(64);
  });

  // Both open over the toolbars, by a tap in the page.
  it('ends the image and table viewers beside the buttons', async () => {
    await page.viewport(900, 412);
    const insets = { top: 0, right: 0, bottom: 0, left: 0 };
    render(
      <>
        <ImageViewer
          gridInsets={insets}
          src='data:image/gif;base64,R0lGODlhAQABAAAAACw='
          onClose={() => {}}
        />
        <TableViewer gridInsets={insets} html='<table />' isDarkMode={false} onClose={() => {}} />
      </>,
    );
    const right = () =>
      ['Image viewer', 'Table viewer'].map(
        (label) => document.querySelector(`[aria-label="${label}"]`)!.getBoundingClientRect().right,
      );
    expect(right()).toEqual([900, 900]);
    setBar('over', { right: 48 });
    expect(right()).toEqual([852, 852]);
  });

  it('opens a menu at the point that was pressed, clear of the buttons', async () => {
    await page.viewport(900, 412);
    const menuAt = (x: number) => {
      const { unmount } = render(
        <BookContextMenuPopup
          position={{ x, y: 100 }}
          items={[{ text: 'Save Image', action: () => {} }]}
          onClose={() => {}}
        />,
      );
      const { left, right } = document
        .querySelector('.menu-container')!
        .parentElement!.getBoundingClientRect();
      unmount();
      return { left, right };
    };
    const { left: start, right: end } = menuAt(300);
    const width = end - start;
    expect(start).toBe(300);
    setBar('over', { left: 48 });
    expect(menuAt(300).left).toBe(300);
    expect(menuAt(20).left).toBe(56);
    setBar('over', { right: 48 });
    // Where it would just run under them, it opens to the other side.
    const beside = 852 - width + 10;
    expect(menuAt(beside).right).toBe(beside);
  });

  // Turning the phone resizes the window before Android moves the buttons.
  it('fits an open image again when the buttons move', async () => {
    await page.viewport(900, 412);
    const canvas = document.createElement('canvas');
    canvas.width = 2000;
    canvas.height = 500;
    render(
      <ImageViewer
        gridInsets={{ top: 0, right: 0, bottom: 0, left: 0 }}
        src={canvas.toDataURL()}
        onClose={() => {}}
      />,
    );
    const width = () => document.querySelector('.image-viewer img')!.getBoundingClientRect().width;
    await vi.waitFor(() => expect(width()).toBe(900));
    setBar('over', { right: 48 });
    await vi.waitFor(() => expect(width()).toBe(852));
  });

  it('pads the reader side panels on the edges the buttons cover', async () => {
    await page.viewport(900, 412);
    render(
      <>
        <div className='sidebar-container' />
        <div className='notebook-container' />
      </>,
    );
    const padding = (panel: string) => {
      const style = getComputedStyle(document.querySelector(`.${panel}-container`)!);
      return [style.paddingRight, style.paddingBottom, style.paddingLeft];
    };
    setBar('over', { bottom: 48 });
    expect(padding('sidebar')).toEqual(['0px', '48px', '0px']);
    expect(padding('notebook')).toEqual(['0px', '48px', '0px']);
    // The sidebar is at the left and the notebook at the right, swapped in RTL.
    setBar('over', { left: 48 });
    expect(padding('sidebar')).toEqual(['0px', '0px', '48px']);
    expect(padding('notebook')).toEqual(['0px', '0px', '0px']);
    root.dir = 'rtl';
    expect(padding('sidebar')).toEqual(['0px', '0px', '0px']);
    expect(padding('notebook')).toEqual(['0px', '0px', '48px']);
    // Below the sm breakpoint a panel is a sheet from edge to edge.
    await page.viewport(412, 900);
    for (const dir of ['ltr', 'rtl']) {
      root.dir = dir;
      expect(padding('sidebar')).toEqual(['0px', '0px', '48px']);
      expect(padding('notebook')).toEqual(['0px', '0px', '48px']);
    }
    delete root.dataset['navigationBar'];
    expect(padding('notebook')).toEqual(['0px', '0px', '0px']);
  });

  it('changes nothing without the buttons', () => {
    render(<Page />);
    const full = { left: 0, top: 0, right: 412, bottom: 900 };
    expect(box('page')).toEqual(full);
    expect(box('sheet')).toEqual(full);
    expect(box('dialog')).toEqual(full);
  });
});
