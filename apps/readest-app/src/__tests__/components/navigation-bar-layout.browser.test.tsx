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

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ appService: { isAndroidApp: true, isMobile: true } }),
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (s: string) => s }));

const { NavigationBar } = await import('@/app/reader/components/footerbar/NavigationBar');
await import('@/styles/globals.css');

const root = document.documentElement;
const setBar = (state: 'beside' | 'over' | null, { right = 0, bottom = 0, left = 0 }) => {
  if (state) root.dataset['navigationBar'] = state;
  root.style.setProperty('--navigation-bar-right', `${right}px`);
  root.style.setProperty('--navigation-bar-bottom', `${bottom}px`);
  root.style.setProperty('--navigation-bar-left', `${left}px`);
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
    expect(box('sheet')).toEqual(above);
    expect(box('dialog')).toEqual(above);
  });

  it('ends them beside a side bar in landscape', async () => {
    await page.viewport(900, 412);
    setBar('beside', { right: 48 });
    render(<Page />);
    const beside = { left: 0, top: 0, right: 852, bottom: 412 };
    expect(box('page')).toEqual(beside);
    expect(box('sheet')).toEqual(beside);
    expect(box('dialog')).toEqual(beside);
  });

  it('keeps the reader full screen and only its dialogs clear', () => {
    setBar('over', { bottom: 48 });
    render(<Page />);
    expect(box('page').bottom).toBe(900);
    expect(box('dialog')).toEqual({ left: 0, top: 0, right: 412, bottom: 852 });
  });

  it('pads the reader side panels on the edges the buttons cover', () => {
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

  it('keeps the reader bottom bar icons above the buttons', () => {
    const bar = (
      <NavigationBar
        bookKey='book'
        actionTab=''
        gridInsets={{ top: 0, right: 0, bottom: 0, left: 0 }}
        forceMobileLayout={false}
        onSetActionTab={vi.fn()}
      />
    );
    const padding = () =>
      getComputedStyle(document.querySelector<HTMLElement>('.z-30')!).paddingBottom;
    const { unmount } = render(bar);
    expect(padding()).toBe('16px');
    unmount();
    setBar('over', { bottom: 48 });
    render(bar);
    expect(padding()).toBe('64px');
  });
});
