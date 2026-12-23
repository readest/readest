import clsx from 'clsx';
import React, { useEffect, useRef, useState } from 'react';
import { useThemeStore } from '@/store/themeStore';
import { eventDispatcher } from '@/utils/event';
import { getHorizontalInsetStyle } from '@/utils/insets';

export type ToastType = 'info' | 'success' | 'warning' | 'error';
type ToastPlacement = 'top' | null;

// The top bar a `toast-top` toast has to clear, plus the gap daisyUI 4 drew as
// `.toast` padding. daisyUI 5 moved that padding into the insets, which the
// `top` below overrides, so the toast carries the gap itself.
const TOP_BAR_HEIGHT = 44;
const TOAST_GAP = 16;
// daisyUI's `.toast-end` gap (`inset-inline-end: 1rem`), which the inline
// `right` below re-applies on top of the safe-area inset.
const TOAST_EDGE_GAP = 16;
// `sm:toast-end` is only active from Tailwind's `sm` breakpoint.
const TOAST_SM_BREAKPOINT = 640;
// Long enough to read the message and reach the action.
const TOAST_ACTION_TIMEOUT = 8000;

interface ToastAction {
  label: string;
  onClick: () => void;
}

interface ToastDetail {
  message: string;
  type?: ToastType;
  timeout?: number;
  /** A button, such as Undo. The toast then shows at the bottom, for 8 seconds. */
  action?: ToastAction;
}

let nextPageToast: ToastDetail | null = null;

/**
 * Show a toast on the page being navigated to. Every page has its own `<Toast />`,
 * so a `toast` event sent right before leaving is gone with the page it was on.
 */
export const showToastAfterNavigation = (detail: ToastDetail) => {
  nextPageToast = detail;
};

export const Toast = () => {
  const { safeAreaInsets, isIPhoneDuo } = useThemeStore();
  const [toastMessage, setToastMessage] = useState('');
  const [toastType, setToastType] = useState<ToastType>('info');
  const [toastPlacement, setToastPlacement] = useState<ToastPlacement>(null);
  const [toastProgress, setToastProgress] = useState<number | null>(null);
  const [toastTimeout, setToastTimeout] = useState(5000);
  const [toastAction, setToastAction] = useState<ToastAction>();
  const [isActionFocused, setIsActionFocused] = useState(false);
  const [messageClass, setMessageClass] = useState('');
  const [isVisible, setIsVisible] = useState(false);
  // Counts the toasts shown, so one repeated while it fades shows and times out again.
  const [toastCount, setToastCount] = useState(0);
  const toastIdRef = useRef<string | undefined>(undefined);
  const toastDismissTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastClearTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);

  const toastClassMap = {
    info: 'toast-info toast-center toast-middle',
    success: 'toast-success toast-top sm:toast-end toast-center',
    warning: 'toast-warning toast-top sm:toast-end toast-center',
    error: 'toast-error toast-top sm:toast-end toast-center',
  };
  const toastPositionClass = toastAction
    ? 'toast-bottom inset-x-0 mx-auto'
    : toastPlacement === 'top'
      ? 'toast-top sm:toast-end toast-center'
      : toastClassMap[toastType];

  const alertClassMap = {
    info: 'alert-primary border-base-300',
    success: 'alert-success not-eink:from-green-500 not-eink:to-emerald-500',
    warning: 'alert-warning not-eink:from-amber-500 not-eink:to-orange-500',
    error: 'alert-error not-eink:from-red-500 not-eink:to-rose-500',
  };

  const iconMap = {
    info: (
      <svg className='h-5 w-5' fill='currentColor' viewBox='0 0 20 20'>
        <path
          fillRule='evenodd'
          d='M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z'
          clipRule='evenodd'
        />
      </svg>
    ),
    success: (
      <svg className='h-5 w-5' fill='currentColor' viewBox='0 0 20 20'>
        <path
          fillRule='evenodd'
          d='M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z'
          clipRule='evenodd'
        />
      </svg>
    ),
    warning: (
      <svg className='h-5 w-5' fill='currentColor' viewBox='0 0 20 20'>
        <path
          fillRule='evenodd'
          d='M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z'
          clipRule='evenodd'
        />
      </svg>
    ),
    error: (
      <svg className='h-5 w-5' fill='currentColor' viewBox='0 0 20 20'>
        <path
          fillRule='evenodd'
          d='M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z'
          clipRule='evenodd'
        />
      </svg>
    ),
  };

  useEffect(() => {
    if (!toastMessage) return;
    const show = setTimeout(() => setIsVisible(true), 0);
    return () => clearTimeout(show);
  }, [toastMessage, toastCount]);

  useEffect(() => {
    if (toastDismissTimeout.current) clearTimeout(toastDismissTimeout.current);
    if (toastMessage && !isActionFocused && toastTimeout !== 0) {
      const timeout = setTimeout(
        () => {
          setIsVisible(false);
          toastClearTimeout.current = setTimeout(() => setToastMessage(''), 300);
        },
        toastAction ? TOAST_ACTION_TIMEOUT : toastTimeout,
      );
      toastDismissTimeout.current = timeout;
      return () => {
        if (timeout) clearTimeout(timeout);
      };
    }
    return;
  }, [toastMessage, toastTimeout, toastCount, toastAction, isActionFocused]);

  const handleShowToast = async (event: CustomEvent) => {
    const {
      id,
      message,
      type = 'info',
      placement,
      progress,
      timeout,
      className = '',
      callback = null,
      action,
    } = event.detail;
    if (toastClearTimeout.current) {
      clearTimeout(toastClearTimeout.current);
      toastClearTimeout.current = null;
    }
    toastIdRef.current = typeof id === 'string' ? id : undefined;
    setToastCount((count) => count + 1);
    setToastMessage(message);
    setToastType(type);
    setToastPlacement(placement === 'top' ? 'top' : null);
    setToastProgress(
      typeof progress === 'number' && Number.isFinite(progress)
        ? Math.min(100, Math.max(0, progress))
        : null,
    );
    setToastAction(action);
    setIsActionFocused(false);
    setToastTimeout(timeout ?? 5000);
    if (callback && typeof callback === 'function') {
      setTimeout(() => callback(), timeout ?? 5000);
    }
    setMessageClass(className);
  };

  const handleDismiss = () => {
    setIsVisible(false);
    if (toastClearTimeout.current) clearTimeout(toastClearTimeout.current);
    toastClearTimeout.current = setTimeout(() => {
      setToastMessage('');
      toastIdRef.current = undefined;
    }, 300);
    if (toastDismissTimeout.current) clearTimeout(toastDismissTimeout.current);
  };

  const handleUserDismiss = () => {
    const id = toastIdRef.current;
    handleDismiss();
    if (toastTimeout === 0 && id) {
      void eventDispatcher.dispatch('toast-dismissed', { id });
    }
  };

  const handleDismissOwnedToast = (event: CustomEvent) => {
    const id = event.detail?.id;
    if (typeof id !== 'string' || id !== toastIdRef.current) return;
    // Free the area over the page as soon as its text can be selected.
    toastIdRef.current = undefined;
    setIsVisible(false);
    setToastMessage('');
  };

  useEffect(() => {
    eventDispatcher.on('toast', handleShowToast);
    eventDispatcher.on('toast-dismiss', handleDismissOwnedToast);
    if (nextPageToast) {
      handleShowToast(new CustomEvent('toast', { detail: nextPageToast }));
      nextPageToast = null;
    }
    return () => {
      eventDispatcher.off('toast', handleShowToast);
      eventDispatcher.off('toast-dismiss', handleDismissOwnedToast);
      if (toastClearTimeout.current) clearTimeout(toastClearTimeout.current);
    };
  }, []);

  return (
    toastMessage && (
      <div
        data-capture-invalidating-overlay='true'
        role={toastAction && 'alert'}
        // Keep daisyUI's content-sized width, but retain the desktop cap
        // without allowing it to override the mobile viewport gutters.
        className={clsx(
          'toast z-[130] max-w-[min(var(--breakpoint-sm),calc(100vw-2rem))] duration-300',
          toastPlacement === 'top' ? 'transition-opacity' : 'transition-[opacity,transform]',
          toastPositionClass,
          isVisible ? 'opacity-100' : 'opacity-0',
          toastPlacement !== 'top' &&
            (isVisible ? 'motion-safe:scale-100' : 'motion-safe:scale-95'),
        )}
        style={{
          top: toastPositionClass.includes('toast-top')
            ? `${(safeAreaInsets?.top || 0) + TOP_BAR_HEIGHT + TOAST_GAP}px`
            : undefined,
          bottom: toastAction ? `${(safeAreaInsets?.bottom || 0) + TOAST_GAP}px` : undefined,
          // Keep a trailing toast clear of a right-side status strip (iPhone
          // Duo, #6307). Below `sm` the toast is centered, so leave `right`
          // unset there or it fights `toast-center`.
          right:
            toastPositionClass.includes('toast-end') && window.innerWidth >= TOAST_SM_BREAKPOINT
              ? getHorizontalInsetStyle(safeAreaInsets, isIPhoneDuo, TOAST_EDGE_GAP).paddingRight
              : undefined,
        }}
      >
        <div
          className={clsx(
            'alert flex items-center gap-3 shadow-2xl backdrop-blur-xs',
            'min-h-0 rounded-2xl px-5 py-4',
            'not-eink:bg-linear-to-r',
            toastAction ? 'bg-base-100 border' : 'border-0',
            alertClassMap[toastType],
            toastPlacement === 'top' && 'animate-none',
            'eink:bg-base-100 eink:border eink:border-base-content',
            toastType !== 'info' && 'text-white',
          )}
        >
          {/* Icon */}
          {!toastAction && <div className='shrink-0'>{iconMap[toastType]}</div>}

          <div className='flex min-w-0 flex-1 flex-col gap-2'>
            {/* Message */}
            <span
              className={clsx(
                'max-h-[50vh] flex-1 overflow-y-auto',
                'font-sans text-base font-medium leading-snug sm:text-sm',
                toastType === 'info'
                  ? toastAction
                    ? 'break-words'
                    : 'max-w-[60vw] truncate sm:max-w-[80vw]'
                  : 'min-w-[60vw] max-w-[80vw] whitespace-normal break-words sm:min-w-40 sm:max-w-80',
                messageClass,
              )}
            >
              {toastMessage.split('\n').map((line, idx) => (
                <React.Fragment key={idx}>
                  {line || <>&nbsp;</>}
                  {idx < toastMessage.split('\n').length - 1 && <br />}
                </React.Fragment>
              ))}
            </span>
            {toastProgress !== null && (
              <progress
                aria-label={toastMessage}
                className='progress h-1.5 w-full'
                value={toastProgress}
                max={100}
              />
            )}
          </div>

          {toastAction && (
            <button
              className='btn btn-ghost eink-bordered -my-2 -me-3 h-11 shrink-0 px-3 text-base sm:text-sm'
              onFocus={() => setIsActionFocused(true)}
              onBlur={() => setIsActionFocused(false)}
              onClick={() => {
                toastAction.onClick();
                handleDismiss();
              }}
            >
              {toastAction.label}
            </button>
          )}

          {/* Close button */}
          <button
            onClick={handleUserDismiss}
            className={clsx(
              'shrink-0 rounded-lg transition-colors',
              toastPlacement === 'top' ? '-m-2.5 p-3.5' : 'p-1',
              toastType === 'info'
                ? toastTimeout === 0
                  ? 'hover:bg-base-300'
                  : 'hover:bg-base-300 hidden'
                : 'hover:bg-white/20 active:bg-white/30',
            )}
            aria-label='Dismiss'
          >
            <svg className='h-4 w-4' fill='currentColor' viewBox='0 0 20 20'>
              <path
                fillRule='evenodd'
                d='M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z'
                clipRule='evenodd'
              />
            </svg>
          </button>
        </div>
      </div>
    )
  );
};
