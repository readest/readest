/**
 * Color picker popup in an RTL UI. On narrow screens it is a fixed card centered
 * with `start-1/2 -translate-x-1/2`; in RTL `start` is the right edge, so the
 * card must shift right by half its width instead, or it is cut off the left
 * edge of the screen. From `sm` up it is anchored under the swatch and must not
 * shift at all.
 */

import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { page } from 'vitest/browser';

import ColorInput from '@/components/settings/theme/ColorInput';
import '@/styles/globals.css';

const setDir = (dir: 'ltr' | 'rtl') => {
  document.documentElement.dir = dir;
};

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('dir');
});

const openPicker = (pickerPosition?: 'left' | 'right') => {
  const { container } = render(
    <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 40 }}>
      <ColorInput
        label='Text Color'
        value='#808080'
        onChange={() => {}}
        pickerPosition={pickerPosition}
      />
    </div>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Text Color' }));
  const wrapper = container.querySelector('.relative') as HTMLElement;
  const popup = wrapper.lastElementChild as HTMLElement;
  return { wrapper: wrapper.getBoundingClientRect(), popup: popup.getBoundingClientRect() };
};

it('centers the picker on a narrow screen in RTL', async () => {
  await page.viewport(390, 800);
  setDir('rtl');
  const { popup } = openPicker();
  expect(popup.left).toBeGreaterThanOrEqual(0);
  expect(popup.right).toBeLessThanOrEqual(390);
  expect(Math.abs((popup.left + popup.right) / 2 - 195)).toBeLessThan(2);
});

it('anchors the picker under the swatch on a wide screen in RTL', async () => {
  await page.viewport(1200, 800);
  setDir('rtl');
  const start = openPicker();
  expect(Math.abs(start.popup.right - start.wrapper.right)).toBeLessThan(2);
  cleanup();
  const end = openPicker('right');
  expect(Math.abs(end.popup.left - end.wrapper.left)).toBeLessThan(2);
});

it('keeps the LTR positions', async () => {
  await page.viewport(390, 800);
  setDir('ltr');
  const narrow = openPicker();
  expect(Math.abs((narrow.popup.left + narrow.popup.right) / 2 - 195)).toBeLessThan(2);
  cleanup();
  await page.viewport(1200, 800);
  const wide = openPicker();
  expect(Math.abs(wide.popup.left - wide.wrapper.left)).toBeLessThan(2);
});
