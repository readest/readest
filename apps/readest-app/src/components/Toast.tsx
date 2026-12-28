import clsx from 'clsx';
import React, { useEffect, useRef, useState } from 'react';
import type { IconType } from 'react-icons';
import { MdCheckCircle, MdClose, MdError, MdInfo, MdWarning } from 'react-icons/md';
import { useThemeStore } from '@/store/themeStore';
import { eventDispatcher } from '@/utils/event';
import { getHorizontalInsetStyle } from '@/utils/insets';

export type ToastType = 'info' | 'success' | 'warning' | 'error';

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
// Shades that keep 3:1 on the paper of every built-in theme. The state colors
// (`text-warning`) don't: they are close to 1:1 on some light ones.
const TOAST_ICONS: Record<ToastType, { Icon: IconType; color: string }> = {
  info: { Icon: MdInfo, color: 'text-base-content' },
  success: { Icon: MdCheckCircle, color: 'text-green-700 theme-dark:text-green-400' },
  warning: { Icon: MdWarning, color: 'text-amber-700 theme-dark:text-amber-400' },
  // Not a cross: that is the close button's.
  error: { Icon: MdError, color: 'text-red-600 theme-dark:text-red-400' },
};
const TOAST_TIMEOUT = 5000;
// Long enough to read the message and reach the action.
const TOAST_ACTION_TIMEOUT = 8000;

interface ToastAction {
  label: string;
  onClick: () => void;
}

interface ToastDetail {
  id?: string;
  progress?: number;
  onDismiss?: () => void;
  message: string;
  type?: ToastType;
  timeout?: number;
  className?: string;
  /** Runs when the toast's time is up, even if it was closed or replaced. */
  callback?: () => void;
  /** A button, such as Undo. The toast then shows for 8 seconds, an info one at the bottom. */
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
  const [toast, setToast] = useState<ToastDetail | null>(null);
  const [isActionFocused, setIsActionFocused] = useState(false);
  const [isVisible, setIsVisible] = useState(false);
  // The toast whose action ran. Its button stays while the toast fades out.
  const actedToastRef = useRef<ToastDetail | null>(null);

  const hide = (faded: ToastDetail) => {
    setIsVisible(false);
    // Take away this toast only: another may have come while it faded out.
    setTimeout(() => setToast((current) => (current === faded ? null : current)), 300);
  };

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setIsVisible(true), 0);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (!toast || isActionFocused || toast.timeout === 0) return;
    const timer = setTimeout(
      () => hide(toast),
      toast.action ? TOAST_ACTION_TIMEOUT : toast.timeout || TOAST_TIMEOUT,
    );
    return () => clearTimeout(timer);
  }, [toast, isActionFocused]);

  const handleShowToast = async (event: CustomEvent<ToastDetail>) => {
    const { callback, timeout } = event.detail;
    // A copy, so that a repeated toast is a new one with its own time.
    setToast({ ...event.detail });
    setIsActionFocused(false);
    if (callback) setTimeout(() => callback(), timeout || TOAST_TIMEOUT);
  };

  useEffect(() => {
    const dismiss = ({ detail }: CustomEvent<{ id: string }>) => {
      setToast((current) => (current?.id && current.id === detail.id ? null : current));
    };
    eventDispatcher.on('toast-dismiss', dismiss);
    eventDispatcher.on('toast', handleShowToast);
    if (nextPageToast) {
      handleShowToast(new CustomEvent('toast', { detail: nextPageToast }));
      nextPageToast = null;
    }
    return () => {
      eventDispatcher.off('toast-dismiss', dismiss);
      eventDispatcher.off('toast', handleShowToast);
    };
  }, []);

  if (!toast?.message) return null;

  const {
    message: toastMessage,
    type: toastType = 'info',
    className: messageClass,
    action: toastAction,
  } = toast;
  const persistent = toast.timeout === 0;
  const { Icon, color } = TOAST_ICONS[toastType];
  // Not `toast-center`: daisyUI 5 pushes it off the start of a right-to-left screen.
  const isAtBottom = toastAction && toastType === 'info';
  const positionClass = isAtBottom
    ? 'toast-bottom inset-x-0 mx-auto'
    : toastType === 'info' && !persistent
      ? 'toast-middle inset-x-0 mx-auto'
      : 'toast-top sm:toast-end max-sm:inset-x-0 max-sm:mx-auto';

  return (
    <div
      data-capture-invalidating-overlay='true'
      role={toastAction && 'alert'}
      // Keep daisyUI's content-sized width, but retain the desktop cap
      // without allowing it to override the mobile viewport gutters. Only the
      // opacity may transition: the next toast reuses this element, and would
      // fly over from where the last one was.
      className={clsx(
        'toast z-[130] max-w-[min(var(--breakpoint-sm),calc(100vw-2rem))] transition-opacity duration-300',
        positionClass,
        isVisible ? 'opacity-100' : 'opacity-0',
      )}
      style={{
        top: positionClass.includes('toast-top')
          ? `${(safeAreaInsets?.top || 0) + TOP_BAR_HEIGHT + TOAST_GAP}px`
          : undefined,
        bottom: isAtBottom ? `${(safeAreaInsets?.bottom || 0) + TOAST_GAP}px` : undefined,
        // Keep a trailing toast clear of a right-side status strip (iPhone
        // Duo, #6307). Below `sm` the toast is centered, so leave `right`
        // unset there or it fights the centering.
        right:
          positionClass.includes('toast-end') && window.innerWidth >= TOAST_SM_BREAKPOINT
            ? getHorizontalInsetStyle(safeAreaInsets, isIPhoneDuo, TOAST_EDGE_GAP).paddingRight
            : undefined,
      }}
    >
      <div
        className={clsx(
          'alert eink-bordered bg-base-100 border-base-300 flex gap-3 border shadow-lg',
          'min-h-0 rounded-lg px-4 py-3',
          persistent && 'animate-none!',
          toastAction ? 'items-center' : 'items-start',
        )}
      >
        {/* Icon, centered on the first line of the message */}
        {!isAtBottom && (
          <span
            className={clsx(
              'flex h-6 shrink-0 items-center sm:h-5',
              color,
              'eink:text-base-content',
            )}
          >
            <Icon className='h-5 w-5' aria-hidden='true' />
          </span>
        )}

        {/* Message */}
        <span
          className={clsx(
            'max-h-[50vh] flex-1 overflow-y-auto',
            'font-sans text-base/6 font-medium sm:text-sm/5',
            persistent
              ? 'w-56 min-w-0 break-words tabular-nums'
              : toastAction
                ? 'break-words'
                : toastType === 'info'
                  ? 'max-w-[60vw] truncate sm:max-w-[80vw]'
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
          {persistent && (
            <progress
              aria-label={toastMessage}
              className={clsx(
                'progress block h-1.5 w-full',
                toast.progress === undefined && 'invisible',
              )}
              value={toast.progress ?? 0}
              max={100}
            />
          )}
        </span>

        {toastAction && (
          <button
            className='btn btn-ghost eink-bordered -my-1 -me-2 h-11 shrink-0 px-3 text-base sm:text-sm'
            onFocus={() => setIsActionFocused(true)}
            onBlur={() => setIsActionFocused(false)}
            onClick={() => {
              if (actedToastRef.current === toast) return;
              actedToastRef.current = toast;
              toastAction.onClick();
              hide(toast);
            }}
          >
            {toastAction.label}
          </button>
        )}

        {(persistent || toastType !== 'info') && (
          <button
            onClick={() => {
              toast.onDismiss?.();
              hide(toast);
            }}
            className='btn btn-ghost btn-circle touch-target -my-1 -me-1.5 h-8 min-h-8 w-8 shrink-0 p-0 sm:-my-1.5'
            aria-label='Dismiss'
          >
            <MdClose className='h-4.5 w-4.5' aria-hidden='true' />
          </button>
        )}
      </div>
    </div>
  );
};
