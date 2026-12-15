interface DebounceOptions {
  emitLast?: boolean;
  /** Runs a call that keeps being put off at most this many ms after the first one. */
  maxWait?: number;
}

/**
 * Debounces a function by waiting `delay` ms after the last call before executing it.
 * If `emitLast` is false, it cancels the call instead of delaying it.
 * With `maxWait`, calls that keep coming still run every `maxWait` ms.
 *
 * @returns A debounced function with additional `flush`, `cancel` and `pending` methods.
 */
export const debounce = <T extends (...args: Parameters<T>) => void | Promise<void>>(
  func: T,
  delay: number,
  options: DebounceOptions = { emitLast: true },
): ((...args: Parameters<T>) => void) & {
  flush: () => void;
  cancel: () => void;
  pending: () => boolean;
} => {
  let timeout: ReturnType<typeof setTimeout> | null = null;
  let lastArgs: Parameters<T> | null = null;
  let firstCallAt = 0;

  const debounced = (...args: Parameters<T>): void => {
    lastArgs = args;
    if (timeout) {
      clearTimeout(timeout);
    } else {
      firstCallAt = Date.now();
    }
    const { maxWait } = options;
    const wait =
      maxWait === undefined ? delay : Math.min(delay, firstCallAt + maxWait - Date.now());

    if (options.emitLast) {
      timeout = setTimeout(() => {
        if (lastArgs) {
          func(...(lastArgs as Parameters<T>));
          lastArgs = null;
        }
        timeout = null;
      }, wait);
    } else {
      timeout = setTimeout(() => {
        func(...args);
        timeout = null;
      }, wait);
    }
  };

  /**
   * Immediately executes the last pending debounced function call.
   */
  debounced.flush = () => {
    if (timeout) {
      clearTimeout(timeout);
      timeout = null;
      if (lastArgs) {
        func(...(lastArgs as Parameters<T>));
        lastArgs = null;
      }
    }
  };

  /**
   * Cancels the pending debounced function call.
   */
  debounced.cancel = () => {
    if (timeout) {
      clearTimeout(timeout);
      timeout = null;
      lastArgs = null;
    }
  };

  /**
   * Whether a call is waiting to run.
   */
  debounced.pending = () => timeout !== null;

  return debounced;
};
