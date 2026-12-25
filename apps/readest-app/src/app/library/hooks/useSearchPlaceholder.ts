import { type RefObject, useLayoutEffect, useState } from 'react';

/**
 * The first of `texts`, longest first, that the search field shows without
 * cutting into `count`; the last one if none does. How much room the count
 * needs depends on the language, so the field is measured. The words after the
 * count may still be cut.
 */
export const useSearchPlaceholder = (
  inputRef: RefObject<HTMLInputElement | null>,
  texts: string[],
  count: number,
  isShown: boolean,
) => {
  const [index, setIndex] = useState(0);

  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!isShown || !input) return;
    // Readest Lite has no canvas: it keeps the first text.
    const context = document.createElement('canvas').getContext('2d');
    if (!context) return;
    const measure = () => {
      const style = getComputedStyle(input);
      context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      // Not clientWidth: newer Chromium (159, not 148) leaves the padding of an
      // input out of it. The field has no border.
      const room =
        input.offsetWidth -
        Number.parseFloat(style.paddingLeft) -
        Number.parseFloat(style.paddingRight);
      const fitting = texts.findIndex((text) => {
        const start = text.indexOf(String(count));
        const needed = start < 0 ? text : `${text.slice(0, start + String(count).length)}…`;
        return context.measureText(needed).width <= room;
      });
      setIndex(fitting < 0 ? texts.length - 1 : fitting);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(input);
    // Inter replaces the fallback font once it is loaded, at another width.
    // WebKit never fires loadingdone, so wait for the font itself.
    let isStale = false;
    document.fonts.load(context.font).then(
      () => !isStale && measure(),
      () => {},
    );
    return () => {
      isStale = true;
      observer.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [texts.join('\n'), count, isShown]);

  return texts[Math.min(index, texts.length - 1)];
};
