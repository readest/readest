import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import HandwritingOptions from '@/app/reader/components/handwriting/HandwritingOptions';
import { useState } from 'react';

await import('@/styles/globals.css');

const h = vi.hoisted(() => ({ isEink: false }));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (size: number) => size }));
vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({ settings: { globalViewSettings: { isEink: h.isEink } } }),
}));

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-eink');
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('dir');
});

const Options = ({ marker = false }) => {
  const [width, setWidth] = useState(marker ? 0.03 : 0.006);
  return (
    <div className='eink-bordered bg-base-100 text-base-content inline-flex rounded-2xl p-3'>
      <HandwritingOptions
        tool={marker ? 'marker' : 'pen'}
        color='#1a1a1a'
        width={width}
        onSelectWidth={setWidth}
        onSelectColor={() => {}}
      />
      <output>{width}</output>
    </div>
  );
};

describe('handwriting width slider in Chromium', () => {
  for (const theme of ['default-light', 'default-dark']) {
    for (const eink of [false, true]) {
      for (const direction of ['ltr', 'rtl']) {
        it(`fits on a phone in ${theme}, eink=${eink}, ${direction}`, async () => {
          await page.viewport(320, 640);
          h.isEink = eink;
          document.documentElement.setAttribute('data-theme', theme);
          document.documentElement.setAttribute('data-eink', String(eink));
          document.documentElement.setAttribute('dir', direction);
          render(<Options />);
          const slider = screen.getByRole('slider', { name: 'Pen Size' }) as HTMLInputElement;
          fireEvent.change(slider, { target: { value: '0.0005' } });
          expect(slider.value).toBe('0.0005');
          expect(slider.getBoundingClientRect().width).toBeGreaterThan(100);
          expect(slider.getBoundingClientRect().left).toBeGreaterThanOrEqual(0);
          expect(slider.getBoundingClientRect().right).toBeLessThanOrEqual(320);
          expect(getComputedStyle(slider).display).not.toBe('none');
          expect(screen.queryAllByRole('button', { name: 'Ink Color' })).toHaveLength(eink ? 0 : 5);
        });
      }
    }
  }

  it('steps the marker below the narrowest preset and still accepts broad strokes', async () => {
    await page.viewport(1024, 768);
    h.isEink = false;
    render(<Options marker />);
    const slider = screen.getByRole('slider', { name: 'Pen Size' }) as HTMLInputElement;
    fireEvent.change(slider, { target: { value: '0.0055' } });
    const decrease = screen.getByRole('button', { name: 'Decrease' });
    fireEvent.click(decrease);
    expect(slider.value).toBe('0.005');
    expect(decrease.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(decrease);
    expect(slider.value).toBe('0.005');
    fireEvent.click(screen.getByRole('button', { name: 'Increase' }));
    expect(slider.value).toBe('0.0055');
    fireEvent.change(slider, { target: { value: '0.04' } });
    expect(slider.value).toBe('0.04');
  });

  it('takes the slider back to the width it had before a step', () => {
    render(<Options marker />);
    fireEvent.click(screen.getByRole('button', { name: 'Increase' }));
    expect(screen.getByRole('status').textContent).toBe('0.0305');
    fireEvent.change(screen.getByRole('slider'), { target: { value: '0.03' } });
    expect(screen.getByRole('status').textContent).toBe('0.03');
  });

  it.each([false, true])('dims a button at its limit once, eink=%s', (eink) => {
    h.isEink = eink;
    document.documentElement.setAttribute('data-eink', String(eink));
    render(<Options marker />);
    fireEvent.change(screen.getByRole('slider'), { target: { value: '0.005' } });
    const opacity = (name: string) =>
      getComputedStyle(screen.getByRole('button', { name })).opacity;
    // daisyUI pales the icon, but on e-ink every icon is drawn in full ink.
    expect(opacity('Decrease')).toBe(eink ? '0.4' : '1');
    expect(opacity('Increase')).toBe('1');
  });

  // Without the focus, the next Space would turn the page.
  it('keeps the focus on a button that reaches the limit', async () => {
    render(<Options marker />);
    fireEvent.change(screen.getByRole('slider'), { target: { value: '0.0055' } });
    const decrease = screen.getByRole('button', { name: 'Decrease' });
    decrease.focus();
    fireEvent.click(decrease);
    expect(screen.getByRole('status').textContent).toBe('0.005');
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    expect(document.activeElement).toBe(decrease);
  });
});
