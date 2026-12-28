import { useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { userEvent } from 'vitest/browser';

import '@/styles/globals.css';

import Slider from '@/components/Slider';
import { useSpatialNavigation } from '@/app/reader/hooks/useSpatialNavigation';

afterEach(cleanup);

// The width of Page Margin and Line Spacing, side by side on a phone (#9600).
const WIDTH = 157;

const mount = (
  initialValue: number,
  { dir = 'ltr', stepEnds = true, step = 1, disabled = false } = {},
) => {
  const onChange = vi.fn();
  const { container } = render(
    <div dir={dir} style={{ width: `${WIDTH}px` }}>
      <Slider
        label='Font Size'
        min={8}
        max={30}
        step={step}
        initialValue={initialValue}
        minLabel='Small'
        maxLabel='Large'
        onChange={onChange}
        stepEnds={stepEnds}
        disabled={disabled}
      />
    </div>,
  );
  const track = container.querySelector<HTMLElement>('.slider')!;
  const click = (x: number) => userEvent.click(track, { position: { x, y: 22 } });
  return { container, track, click, onChange };
};

// The arrow keys of the reader's bottom bar go through the buttons in it.
const Bar = () => {
  const ref = useRef<HTMLDivElement>(null);
  useSpatialNavigation(ref, true);
  return (
    <div ref={ref}>
      <button type='button'>Before</button>
      <Slider label='Font Size' initialValue={50} stepEnds />
      <button type='button'>After</button>
    </div>
  );
};

describe('Slider with stepping ends (#9600)', () => {
  it.each([
    ['ltr', 'smaller', 40, 18],
    ['ltr', 'larger', WIDTH - 40, 20],
    ['rtl', 'smaller', WIDTH - 40, 18],
    ['rtl', 'larger', 40, 20],
  ])('%s: a tap on the %s end moves one step', async (dir, _end, x, value) => {
    const { click, onChange } = mount(19, { dir });
    await click(x);
    expect(onChange.mock.calls).toEqual([[value]]);
  });

  it('steps on from the last value, and stops at the limit', async () => {
    const { click, onChange } = mount(28);
    for (let i = 0; i < 4; i++) await click(WIDTH - 5);
    expect(onChange.mock.calls.map(([value]) => value)).toEqual([29, 30]);
  });

  it('stays within the limits from a value between two steps', async () => {
    const { click, onChange } = mount(25, { step: 10 });
    await click(WIDTH - 5);
    expect(onChange.mock.calls).toEqual([[30]]);
  });

  it('goes back one step from a value set beyond the limits', async () => {
    const { click, onChange } = mount(36);
    await click(20);
    expect(onChange.mock.calls).toEqual([[35]]);
  });

  it.each([8, 9, 19, 29, 30])('leaves the thumb at %d to the finger that drags it', (value) => {
    const { container } = mount(value);
    const { left, right, top } = container.querySelector('.slider-thumb')!.getBoundingClientRect();
    for (const x of [left + 1, (left + right) / 2, right - 1])
      expect(document.elementFromPoint(x, top + 22)).toBe(container.querySelector('input'));
  });

  it('jumps to where it is tapped without them, as before', async () => {
    const { click, onChange } = mount(19, { stepEnds: false });
    await click(WIDTH - 2);
    expect(onChange).toHaveBeenLastCalledWith(30);
  });

  it('moves one step with an arrow key', async () => {
    const { container, onChange } = mount(19);
    container.querySelector('input')!.focus();
    await userEvent.keyboard('{ArrowRight}{ArrowRight}{ArrowLeft}');
    expect(onChange.mock.calls.map(([value]) => value)).toEqual([20, 21, 20]);
  });

  it('does nothing while it is disabled', async () => {
    const { container, click, onChange } = mount(19, { disabled: true });
    await click(WIDTH - 5);
    expect(onChange).not.toHaveBeenCalled();
    expect(container.querySelector('input')!.disabled).toBe(true);
  });

  it('stays out of the way of the arrow keys in a toolbar', async () => {
    const { getByText } = render(<Bar />);
    getByText('Before').focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(getByText('After'));
  });
});
