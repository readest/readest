import clsx from 'clsx';
import React, { useState } from 'react';

interface SliderProps {
  label: string;
  min?: number;
  max?: number;
  step?: number;
  initialValue?: number;
  heightPx?: number;
  minLabel?: string;
  maxLabel?: string;
  minIcon?: React.ReactNode;
  maxIcon?: React.ReactNode;
  bubbleElement?: React.ReactNode;
  bubbleLabel?: string;
  className?: string;
  minClassName?: string;
  maxClassName?: string;
  bubbleClassName?: string;
  // A tap on either end moves the value one step, instead of jumping there.
  stepEnds?: boolean;
  disabled?: boolean;
  onChange?: (value: number) => void;
  valueToPosition?: (value: number, min: number, max: number) => number;
  positionToValue?: (position: number, min: number, max: number) => number;
}

const Slider: React.FC<SliderProps> = ({
  label,
  min = 0,
  max: maxOffered = 100,
  step = 1,
  initialValue = 50,
  heightPx = 44,
  minLabel = '',
  maxLabel = '',
  minIcon,
  maxIcon,
  bubbleElement,
  bubbleLabel = '',
  className = '',
  minClassName = '',
  maxClassName = '',
  bubbleClassName = '',
  stepEnds = false,
  disabled = false,
  onChange,
  valueToPosition,
  positionToValue,
}) => {
  const [value, setValue] = useState(initialValue);

  // Default linear mapping functions
  const defaultValueToPosition = (val: number, minVal: number, maxVal: number) => {
    return ((val - minVal) / (maxVal - minVal)) * 100;
  };

  const valueToPos = valueToPosition || defaultValueToPosition;

  const changeValue = (target: number) => {
    const newValue = Math.round(target / step) * step;
    setValue(newValue);
    if (onChange) {
      onChange(newValue);
    }
  };

  const handleChange = (e: React.ChangeEvent) => {
    const input = parseFloat((e.target as HTMLInputElement).value);
    changeValue(positionToValue ? positionToValue(input, min, max) : input);
  };

  // Follows initialValue during render rather than in an effect, so a new
  // value lands in the commit that brings it instead of one commit later.
  const [shownInitialValue, setShownInitialValue] = useState(initialValue);
  // A larger value, set elsewhere, stays within reach after moving down from it.
  const [highest, setHighest] = useState(initialValue);
  if (initialValue !== shownInitialValue) {
    setShownInitialValue(initialValue);
    setValue(initialValue);
    setHighest(Math.max(highest, initialValue));
  }
  const max = Math.max(maxOffered, highest);

  const percentage = Math.max(0, Math.min(100, valueToPos(value, min, max)));
  const thumbRadius = heightPx / 2;
  const thumbOffset = Math.abs((0.5 - percentage / 100) * heightPx);
  const thumbPosition =
    percentage <= 0
      ? `${thumbRadius}px`
      : percentage >= 100
        ? `calc(100% - ${thumbRadius}px)`
        : `calc(${percentage}% ${percentage < 50 ? '+' : '-'} ${thumbOffset}px)`;
  const fillWidth =
    percentage <= 0
      ? '0px'
      : percentage >= 100
        ? '100%'
        : `max(calc(${percentage}% + ${(1 - percentage / 100) * heightPx}px), ${heightPx}px)`;

  // The track, the fill and the thumb are placed with logical properties, so the
  // browser mirrors them from the inherited direction — the same source the
  // native range input reads. Resolving the direction in JS instead (a one-shot
  // ancestor walk for dir='rtl') went stale: the reader's footer bar derives its
  // dir from viewSettings.rtl, which FoliateViewer only computes once the first
  // document loads, and the panels are mounted before that. The input mirrored
  // and the visuals did not, so the thumb ran away from the drag (#6157).
  return (
    <div
      aria-label={label}
      className={clsx(
        'slider eink-bordered bg-base-200 mx-auto w-full rounded-full',
        // The input is invisible, and its focus outline with it.
        'has-focus-visible:ring-base-content/15 eink:has-focus-visible:ring-base-content has-focus-visible:ring-2',
        disabled && 'opacity-50',
        className,
      )}
    >
      <div className='relative' style={{ height: `${heightPx}px` }}>
        {/* Background track */}
        <div className='bg-base-300/40 absolute h-full w-full rounded-full'></div>
        {/* Filled portion */}
        <div
          className='slider-fill bg-base-300 absolute h-full rounded-full'
          style={{
            width: fillWidth,
            insetInlineStart: 0,
          }}
        ></div>
        {/* Min/Max labels */}
        <div className='absolute inset-0 flex items-center justify-between px-4 text-sm'>
          {minIcon ? minIcon : <span className={`ml-2 ${minClassName}`}>{minLabel}</span>}
          {maxIcon ? maxIcon : <span className={`mr-2 ${maxClassName}`}>{maxLabel}</span>}
        </div>
        {/* Thumb bubble */}
        <div
          className='slider-thumb pointer-events-none absolute top-0 z-10'
          style={{
            insetInlineStart: thumbPosition,
            // The bubble is exactly `heightPx` wide, so a negative start margin
            // centers it on `thumbPosition`. `transform: translateX(-50%)` would
            // do the same but has no logical form, and would have to flip sign
            // by hand for right-to-left.
            marginInlineStart: `-${thumbRadius}px`,
            height: '100%',
          }}
        >
          <div
            className={`eink-bordered bg-base-200 flex h-full items-center justify-center rounded-full text-xs shadow-md ${bubbleClassName}`}
            style={{ width: `${heightPx}px` }}
          >
            {bubbleElement || bubbleLabel}
          </div>
        </div>
        <input
          type='range'
          // In values, so that an arrow key moves one step. With a scale of its own, in percent.
          min={positionToValue ? 0 : min}
          max={positionToValue ? 100 : max}
          step={step}
          value={positionToValue ? percentage : value}
          className='slider-input absolute inset-0 h-full min-h-12 w-full cursor-pointer opacity-0'
          disabled={disabled}
          onChange={handleChange}
          aria-label={label}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={value}
          aria-valuetext={bubbleLabel || `${value}`}
          aria-orientation='horizontal'
        />
        {/* Over the input, and never over the thumb, which stays free to drag.
            Not buttons: the arrow keys of the reader's bars stop at those, and
            keyboards and screen readers step the input itself. */}
        {stepEnds &&
          !disabled &&
          [-1, 1].map((direction) => (
            <div
              key={direction}
              aria-hidden='true'
              className={`absolute inset-y-0 touch-manipulation ${direction < 0 ? 'start-0' : 'end-0'}`}
              style={{
                width: `min(${heightPx * 1.5}px, calc((100% - ${heightPx}px) * ${(direction < 0 ? percentage : 100 - percentage) / 100}))`,
              }}
              onClick={() =>
                // From a fraction, to the next whole step.
                changeValue(
                  direction < 0
                    ? Math.max(min, (Math.ceil(value / step) - 1) * step)
                    : Math.min(max, (Math.floor(value / step) + 1) * step),
                )
              }
            />
          ))}
      </div>
    </div>
  );
};

export default Slider;
