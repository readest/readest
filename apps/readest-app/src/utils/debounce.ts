interface DebounceOptions {
  emitLast?: boolean;
  /** Maximum time (ms) a pending call can be delayed by repeated invocations. */
  maxWait?: number;
}

/**
 * Debounces a function by waiting `delay` ms after the last call before executing it.
 * If `emitLast` is false, it cancels the call instead of delaying it.
 * If `maxWait` is set, guarantees invocation at least once every `maxWait` ms during
 * continuous bursts.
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
  const emitLast = options.emitLast ?? true;
  const maxWait =
    typeof options.maxWait === 'number' && Number.isFinite(options.maxWait) && options.maxWait >= 0
      ? options.maxWait
      : undefined;

  let timeout: ReturnType<typeof setTimeout> | null = null;
  let maxWaitTimeout: ReturnType<typeof setTimeout> | null = null;
  let lastArgs: Parameters<T> | null = null;

  const clearTimers = () => {
    if (timeout) {
      clearTimeout(timeout);
      timeout = null;
    }
    if (maxWaitTimeout) {
      clearTimeout(maxWaitTimeout);
      maxWaitTimeout = null;
    }
  };

  const invoke = (argsOverride?: Parameters<T>) => {
    clearTimers();
    const argsToUse = argsOverride ?? lastArgs;
    lastArgs = null;
    if (argsToUse) {
      func(...(argsToUse as Parameters<T>));
    }
  };

  const debounced = (...args: Parameters<T>): void => {
    lastArgs = args;
    if (timeout) {
      clearTimeout(timeout);
    }

    if (emitLast) {
      timeout = setTimeout(() => {
        invoke();
      }, delay);
    } else {
      timeout = setTimeout(() => {
        invoke(args);
      }, delay);
    }

    if (maxWait !== undefined && !maxWaitTimeout) {
      maxWaitTimeout = setTimeout(() => {
        invoke();
      }, maxWait);
    }
  };

  /**
   * Immediately executes the last pending debounced function call.
   */
  debounced.flush = () => {
    if (timeout || maxWaitTimeout) {
      invoke();
    }
  };

  /**
   * Cancels the pending debounced function call.
   */
  debounced.cancel = () => {
    clearTimers();
    lastArgs = null;
  };

  /**
   * Whether a call is waiting to run.
   */
  debounced.pending = () => timeout !== null || maxWaitTimeout !== null;

  return debounced;
};
