import clsx from 'clsx';
import React, { ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { OverlayScrollbarsComponent } from 'overlayscrollbars-react';
import 'overlayscrollbars/overlayscrollbars.css';
import { MdArrowBackIosNew } from 'react-icons/md';
import { useEnv } from '@/context/EnvContext';
import { useDrag } from '@/hooks/useDrag';
import { useThemeStore } from '@/store/themeStore';
import { useTranslation } from '@/hooks/useTranslation';
import { useDeviceControlStore } from '@/store/deviceStore';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { impactFeedback } from '@tauri-apps/plugin-haptics';
import { eventDispatcher } from '@/utils/event';
import { getHorizontalInsetStyle } from '@/utils/insets';
import { isPickerOpen } from '@/utils/picker';
import { focusEnd, hasTabStopAhead, hasVisibleFocus } from '@/utils/tabFocus';
import { Overlay } from './Overlay';

const VELOCITY_THRESHOLD = 0.5;
const SNAP_THRESHOLD = 0.2;
// How far a downward swipe that starts on the sheet body must travel before it
// takes the gesture over from the content. Below it the touch still belongs to
// the content, so taps and scrolls are unaffected.
const SWIPE_DISMISS_THRESHOLD = 8;
// How long the modal takes to fade and scale away once `isOpen` goes false.
const CLOSE_TRANSITION_MS = 300;

interface DialogProps {
  id?: string;
  isOpen: boolean;
  children: ReactNode;
  snapHeight?: number;
  fullScreen?: boolean;
  dismissible?: boolean;
  header?: ReactNode;
  title?: string;
  className?: string;
  bgClassName?: string;
  boxClassName?: string;
  contentClassName?: string;
  /**
   * Replace the body's native `overflow-y-auto` with OverlayScrollbars so
   * the scrollbar is the floating, theme-aware kind instead of the host's
   * native one (which Android/iOS webviews auto-hide entirely, leaving the
   * user with no visible scrollbar). Opt-in per dialog — set true for
   * long-content dialogs like Settings; leave false for short modals where
   * native scrolling is fine.
   */
  useOverlayScroll?: boolean;
  /**
   * Rest a mobile sheet on the on-screen keyboard instead of letting the
   * keyboard cover it. For sheets holding a text field, whose actions would
   * otherwise sit under the keyboard (#6390).
   */
  aboveKeyboard?: boolean;
  onClose: () => void;
  /** A sub-page's way back: the mobile back arrow, Escape and Android Back. Defaults to onClose. */
  onBack?: () => void;
}

// Scrollable content owns the whole gesture, including at its edges where
// native overscroll should remain available.
const hasScrollableAncestor = (target: HTMLElement, root: HTMLElement) => {
  for (let el: HTMLElement | null = target; el && el !== root; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (
      (el.scrollHeight > el.clientHeight && /auto|scroll/.test(style.overflowY)) ||
      (el.scrollWidth > el.clientWidth && /auto|scroll/.test(style.overflowX))
    ) {
      return true;
    }
  }
  return false;
};

// Dragging inside a text field moves the caret; it must never close the sheet
// the field lives in (the Annotate note editor is one).
const isEditable = (target: HTMLElement) =>
  !!target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]');

const Dialog: React.FC<DialogProps> = ({
  id,
  isOpen,
  children,
  snapHeight,
  fullScreen = false,
  dismissible = true,
  header,
  title,
  className,
  bgClassName,
  boxClassName,
  contentClassName,
  useOverlayScroll = false,
  aboveKeyboard = false,
  onClose,
  onBack,
}) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const { systemUIVisible, statusBarHeight, safeAreaInsets, isIPhoneDuo, navigationBarInsets } =
    useThemeStore();
  const { acquireBackKeyInterception, releaseBackKeyInterception } = useDeviceControlStore();
  const [isFullHeightInMobile, setIsFullHeightInMobile] = useState(!snapHeight);
  // A mobile sheet sized by its content (a confirmation) rests at the bottom,
  // short of the screen's top, like a snapped one.
  const [isContentHeightSheet, setIsContentHeightSheet] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  // Where the finger sits relative to the sheet's top edge, so the sheet slides
  // with it instead of snapping its top edge under it — the drag handle sits at
  // that edge, the body does not.
  const dragOffsetRef = useRef(0);
  const pendingSwipeRef = useRef<{ x: number; y: number } | null>(null);
  const previousActiveElementRef = useRef<HTMLElement | null>(null);
  const openedFromKeyboardRef = useRef(false);
  // Read while rendering: a field inside with autoFocus takes focus before any effect.
  if (isOpen && !previousActiveElementRef.current) {
    previousActiveElementRef.current = document.activeElement as HTMLElement;
    openedFromKeyboardRef.current = hasVisibleFocus(document.activeElement);
  }
  // Set while a Tab that started inside the dialog moves focus.
  const tabFromInsideRef = useRef<'forward' | 'back' | null>(null);
  // The key listeners below are bound once per open, so they read the latest handler here.
  const onKeyBackRef = useRef(onBack ?? onClose);
  useLayoutEffect(() => {
    onKeyBackRef.current = onBack ?? onClose;
  });
  const iconSize22 = useResponsiveSize(22);
  const isMobile = window.innerWidth < 640 || window.innerHeight < 640;
  const [keyboardInset, setKeyboardInset] = useState(0);
  // Where a drag that began on a sheet lifted onto the keyboard started: that
  // sheet's top sits far above its resting place, so the usual snap bands
  // would read a short pull down as a pull up to full height.
  const liftedDragStartRef = useRef<number | null>(null);

  useEffect(() => {
    const vv = window.visualViewport;
    if (!isOpen || !aboveKeyboard || !vv) return;
    // The webview learns the keyboard's final height in one step as the
    // keyboard starts to slide in, and the sheet goes straight there: gliding
    // after it left the caret under the keyboard long enough for Android to
    // pan the whole window, and pan it back once the sheet caught up.
    const update = () => {
      const root = document.documentElement;
      // While Android's navigation buttons show, the dialog already ends above them.
      const buttons = root.dataset['navigationBar'] ? (navigationBarInsets?.bottom ?? 0) : 0;
      const inset = root.clientHeight - vv.height - buttons;
      setKeyboardInset(inset > 1 ? inset : 0);
      // Should the webview itself have panned the page up to reveal the
      // caret, resting on the keyboard reveals it anyway; take the pan back.
      if (vv.offsetTop > 0) document.documentElement.scrollIntoView({ block: 'start' });
    };
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    update();
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
      setKeyboardInset(0);
    };
  }, [isOpen, aboveKeyboard, navigationBarInsets]);

  // Callers gate the body on the same flag they pass as `isOpen`
  // (`<Dialog isOpen={open}>{open && <Body />}</Dialog>`), so the body would
  // vanish on the frame the close starts and the box would collapse onto its
  // title bar for the length of the fade. Keep the last body until the fade is
  // over. The closing render picks it up itself rather than an effect handing
  // it back: an effect only runs once React has already committed the tree
  // without it, and a passive one only once the browser may have painted that.
  // The state below just ends the hold.
  const lastBodyRef = useRef<ReactNode>(null);
  const [isBodyHoldOver, setIsBodyHoldOver] = useState(false);
  if (isOpen) lastBodyRef.current = children;
  // On e-ink (no open animation to keep) a dialog that has never opened is its element alone:
  // callers find it by id to open it, and the library's dozen closed ones took ~0.5 s of a Kindle's
  // launch with their chrome.
  const hasOpenedRef = useRef(isOpen || !window.__READEST_IS_EINK);
  if (isOpen) hasOpenedRef.current = true;
  const body = isOpen ? children : isBodyHoldOver ? null : lastBodyRef.current;

  useEffect(() => {
    if (isOpen) {
      setIsBodyHoldOver(false);
      return;
    }
    const timer = setTimeout(() => setIsBodyHoldOver(true), CLOSE_TRANSITION_MS);
    return () => clearTimeout(timer);
  }, [isOpen]);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    const box = dialog?.querySelector<HTMLElement>('.modal-box');
    if (!isOpen || !isMobile || fullScreen || snapHeight || !dialog || !box) {
      setIsContentHeightSheet(false);
      return;
    }
    setIsContentHeightSheet(box.offsetHeight < dialog.clientHeight);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, fullScreen, snapHeight]);

  // Only a sheet covering the screen clears the status bar and offers a back
  // button; a shorter one is dismissed by its handle, backdrop or own actions.
  const isFullHeightSheet = !isContentHeightSheet && (fullScreen || isFullHeightInMobile);

  // `<dialog open>` without showModal() leaves the page behind it focusable, so
  // Tab would walk out to it (#8007). When nothing focusable lies ahead inside
  // the dialog, wrap to its other end. Only a Tab that starts inside acts: a
  // layer above the dialog (a ModalPortal, a toast) keeps its own focus.
  const keepTabInside = (event: KeyboardEvent) => {
    const dialog = dialogRef.current;
    const active = document.activeElement;
    if (!dialog || !active || !dialog.contains(active)) return;
    // A layer opened from inside the dialog (Add OPDS Catalog's ModalPortal)
    // covers it without taking focus: Tab goes up into that layer. What's on
    // top at the dialog's centre tells a layer above from one beneath it.
    const rect = dialog.getBoundingClientRect();
    const top = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    const cover =
      top && !dialog.contains(top)
        ? top.closest<HTMLElement>('[data-capture-blocking-overlay]')
        : null;
    if (cover) {
      event.preventDefault();
      focusEnd(cover, event.shiftKey);
      return;
    }
    if (!hasTabStopAhead(dialog, active, event.shiftKey)) {
      event.preventDefault();
      focusEnd(dialog, event.shiftKey);
      return;
    }
    // Engines differ on Tab stops (macOS WebKit stops only on text fields by
    // default), so watch where this Tab lands and bring it back if it left.
    tabFromInsideRef.current = event.shiftKey ? 'back' : 'forward';
    setTimeout(() => (tabFromInsideRef.current = null));
  };

  const handleFocusIn = (event: FocusEvent) => {
    const dialog = dialogRef.current;
    const direction = tabFromInsideRef.current;
    if (!dialog || !direction || dialog.contains(event.target as Node)) return;
    tabFromInsideRef.current = null;
    focusEnd(dialog, direction === 'back');
  };

  const handleKeyDown = (event: KeyboardEvent | CustomEvent) => {
    // A nested confirmation owns dismissal until it closes.
    if (dialogRef.current?.querySelector('dialog[open]')) return false;
    if (event instanceof CustomEvent) {
      if (event.detail.keyName === 'Back') {
        onKeyBackRef.current();
        return true;
      }
    } else {
      if (event.key === 'Escape') {
        // Escape in an open <select> closes its list, not the dialog around it.
        const select = event.target instanceof Element && event.target.closest('select');
        if (!select || !isPickerOpen(select)) onKeyBackRef.current();
      } else if (event.key === 'Tab') {
        keepTabInside(event);
      }
      event.stopPropagation();
    }
    return false;
  };

  useEffect(() => {
    if (!isOpen) {
      if (previousActiveElementRef.current) {
        previousActiveElementRef.current.focus();
        previousActiveElementRef.current = null;
      }
      return;
    }

    setIsFullHeightInMobile(!snapHeight && isMobile);
    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('focusin', handleFocusIn);
    if (dialogRef.current) {
      dialogRef.current.addEventListener('keydown', handleKeyDown);
    }
    // Back comes from Android's Back key and, everywhere, a controller's B.
    if (appService?.isAndroidApp) acquireBackKeyInterception();
    eventDispatcher.onSync('native-key-down', handleKeyDown);

    const timer = setTimeout(() => {
      if (
        dialogRef.current &&
        !dialogRef.current.querySelector('dialog[open]') &&
        !dialogRef.current.contains(document.activeElement)
      ) {
        dialogRef.current.focus();
      }
    }, 100);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('focusin', handleFocusIn);
      if (appService?.isAndroidApp) releaseBackKeyInterception();
      eventDispatcher.offSync('native-key-down', handleKeyDown);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  // Settings and others are taken away while open. Focus goes back then too, unless it was a
  // click that opened them (Space turns the page again) or something else has it by now.
  useEffect(
    () => () => {
      if (openedFromKeyboardRef.current && document.activeElement === document.body) {
        previousActiveElementRef.current?.focus();
      }
    },
    [],
  );

  const handleDragMove = (data: { clientY: number; deltaY: number }) => {
    if (!dismissible || !isMobile || !dialogRef.current) return;

    const modal = dialogRef.current.querySelector('.modal-box') as HTMLElement;
    const overlay = dialogRef.current.querySelector('.overlay') as HTMLElement;

    const top = data.clientY - dragOffsetRef.current;
    const heightFraction = top / window.innerHeight;
    const newTop = Math.max(0.0, Math.min(1, heightFraction));

    if (modal && overlay) {
      modal.style.height = '100%';
      modal.style.bottom = '0';
      modal.style.transform = `translateY(${newTop * 100}%)`;
      overlay.style.opacity = `${1 - heightFraction}`;

      setIsFullHeightInMobile(top < 44);
      modal.style.transition = `padding-top 0.3s ease-out`;
    }
  };

  const handleDragEnd = (data: { velocity: number; clientY: number; canceled: boolean }) => {
    if (!dismissible || !isMobile || !dialogRef.current) return;
    const modal = dialogRef.current.querySelector('.modal-box') as HTMLElement;
    const overlay = dialogRef.current.querySelector('.overlay') as HTMLElement;
    if (!modal || !overlay) return;

    const top = data.clientY - dragOffsetRef.current;
    const liftedDragStart = liftedDragStartRef.current;
    liftedDragStartRef.current = null;
    const pulledDownFromLift = liftedDragStart !== null && data.clientY >= liftedDragStart;
    const snapUpper = snapHeight ? 1 - snapHeight - SNAP_THRESHOLD : 0.5;
    const snapLower = snapHeight ? 1 - snapHeight + SNAP_THRESHOLD : 0.5;
    // A cancelled drag is the system taking the touch away, not the user letting
    // go: put the sheet back where it was rather than reading a decision into it.
    if (
      !data.canceled &&
      (data.velocity > VELOCITY_THRESHOLD ||
        (data.velocity >= 0 && top >= window.innerHeight * snapLower))
    ) {
      // dialog is dismissed
      const transitionDuration = 0.15 / Math.max(data.velocity, 0.5);
      modal.style.height = '100%';
      modal.style.transition = `transform ${transitionDuration}s ease-out`;
      modal.style.transform = 'translateY(100%)';
      overlay.style.transition = `opacity ${transitionDuration}s ease-out`;
      overlay.style.opacity = '0';
      onClose();
      if (appService?.hasHaptics) {
        impactFeedback('light');
      }
      setTimeout(() => {
        modal.style.transform = 'translateY(0%)';
      }, 300);
    } else if (
      snapHeight &&
      (data.canceled ||
        pulledDownFromLift ||
        (top > window.innerHeight * snapUpper && top < window.innerHeight * snapLower))
    ) {
      // Preserve the visible top while restoring the snapped height. Keeping
      // the drag's percentage transform during that resize would jump the sheet
      // down before the return animation even starts.
      // A drag cancelled near the top had marked the sheet full height; it rests short again.
      setIsFullHeightInMobile(false);
      const currentTop = modal.getBoundingClientRect().top;
      modal.style.transition = 'none';
      modal.style.height = `${snapHeight * 100}%`;
      modal.style.bottom = '0';
      modal.style.transform = '';
      const restingTop = modal.getBoundingClientRect().top;
      modal.style.transform = `translateY(${currentTop - restingTop}px)`;
      // Commit the equivalent position before animating back to rest.
      modal.getBoundingClientRect();
      const reduceMotion =
        window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
        document.documentElement.dataset['eink'] === 'true';
      const easing = '0.3s cubic-bezier(0.22, 1, 0.36, 1)';
      modal.style.transition = reduceMotion ? 'none' : `transform ${easing}`;
      modal.style.transform = '';
      overlay.style.transition = reduceMotion ? 'none' : `opacity ${easing}`;
      overlay.style.opacity = `${1 - snapHeight}`;
    } else {
      // dialog is opened without snap
      setIsFullHeightInMobile(true);
      modal.style.height = '100%';
      modal.style.transition = `transform 0.3s ease-out`;
      modal.style.transform = `translateY(0%)`;
      overlay.style.opacity = '0';
    }
  };

  const handleDragKeyDown = () => {};

  const { handleDragStart } = useDrag(handleDragMove, handleDragKeyDown, handleDragEnd);

  const beginDrag = (e: React.MouseEvent | React.TouchEvent) => {
    // The sheet follows the finger from the bottom of the window; put the
    // keyboard away so it neither covers the sheet nor pans the page meanwhile.
    if (aboveKeyboard) (document.activeElement as HTMLElement | null)?.blur();
    const modal = dialogRef.current?.querySelector('.modal-box') as HTMLElement | null;
    const clientY = 'touches' in e ? e.touches[0]!.clientY : e.clientY;
    dragOffsetRef.current = modal ? clientY - modal.getBoundingClientRect().top : 0;
    liftedDragStartRef.current = keyboardInset > 0 ? clientY : null;
    handleDragStart(e);
  };

  // The drag handle is a 24px strip at the top of the sheet, out of reach of the
  // thumb that just finished reading (#6089), so a downward swipe anywhere on the
  // sheet dismisses it too. It only takes over once the finger has clearly gone
  // down rather than sideways, and only outside scrollable content — so the
  // sheet never steals a tap, a scroll or a page swipe.
  const handleSheetTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    pendingSwipeRef.current = null;
    if (!dismissible || !isMobile || e.touches.length !== 1) return;
    const target = e.target as HTMLElement;
    // React also passes on touches from a layer portalled out of the sheet; they aren't on it.
    if (!e.currentTarget.contains(target)) return;
    // The handle starts its own drag on touchstart; don't arm a second one.
    if (target.closest('.drag-handle')) return;
    if (isEditable(target) || hasScrollableAncestor(target, e.currentTarget)) return;
    const touch = e.touches[0]!;
    pendingSwipeRef.current = { x: touch.clientX, y: touch.clientY };
  };

  const handleSheetTouchMove = (e: React.TouchEvent) => {
    const pending = pendingSwipeRef.current;
    if (!pending || e.touches.length !== 1) return;
    const touch = e.touches[0]!;
    const deltaX = touch.clientX - pending.x;
    const deltaY = touch.clientY - pending.y;
    if (Math.abs(deltaX) > Math.abs(deltaY) || deltaY < -SWIPE_DISMISS_THRESHOLD) {
      // Sideways, or upwards: the gesture belongs to the content.
      pendingSwipeRef.current = null;
      return;
    }
    if (deltaY < SWIPE_DISMISS_THRESHOLD) return;
    pendingSwipeRef.current = null;
    beginDrag(e);
  };

  // Android hands the touch to its own selection handles once a long press turns
  // into a selection drag, and cancels the page's sequence; disarm with it.
  const handleSheetTouchCancel = () => {
    pendingSwipeRef.current = null;
  };

  const dialogProps = {
    ref: dialogRef,
    id: id ?? 'dialog',
    tabIndex: -1,
    open: isOpen,
    'aria-label': title,
    'aria-hidden': !isOpen,
    className: clsx(
      'modal sm:min-w-90 z-50 h-full w-full items-start! bg-transparent! sm:w-full sm:items-center!',
      className,
    ),
  };
  if (!hasOpenedRef.current) return <dialog {...dialogProps} />;

  return (
    <dialog {...dialogProps}>
      <Overlay
        captureBlocking={isOpen}
        className={clsx(
          'dialog-overlay z-10 bg-black/50 sm:bg-black/50',
          appService?.hasRoundedWindow && 'rounded-window',
          bgClassName,
        )}
        onDismiss={onClose}
      />
      {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions */}
      <div
        onTouchStart={handleSheetTouchStart}
        onTouchMove={handleSheetTouchMove}
        onTouchCancel={handleSheetTouchCancel}
        // A custom header reads this to show its back chevron only on a full-height sheet.
        data-full-height={isFullHeightSheet}
        className={clsx(
          'modal-box settings-content group/sheet absolute z-20 flex flex-col rounded-none rounded-tl-2xl rounded-tr-2xl p-0 sm:rounded-2xl',
          'h-full max-h-full w-full max-w-full',
          fullScreen
            ? 'rounded-none!'
            : window.innerWidth < window.innerHeight
              ? 'sm:h-[50%] sm:w-3/4'
              : 'sm:h-[65%] sm:w-1/2 sm:max-w-[600px]',
          boxClassName,
        )}
        style={{
          paddingTop:
            appService?.hasSafeAreaInset && isFullHeightSheet
              ? `${Math.max(safeAreaInsets?.top || 0, systemUIVisible ? statusBarHeight : 0)}px`
              : '0px',
          paddingBottom:
            appService?.hasSafeAreaInset && fullScreen
              ? `${(safeAreaInsets?.bottom || 0) * 0.33}px`
              : undefined,
          // The mobile sheet is edge to edge; pad (not margin) it clear of a
          // side status strip / camera cutout (iPhone Duo, #6307).
          ...(isMobile ? getHorizontalInsetStyle(safeAreaInsets, isIPhoneDuo) : {}),
          ...(isMobile
            ? snapHeight
              ? {
                  height: `${snapHeight * 100}%`,
                  maxHeight: `calc(100% - ${keyboardInset}px)`,
                  top: 'auto',
                  bottom: keyboardInset,
                }
              : { height: '100%', bottom: 0 }
            : {}),
        }}
      >
        {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions */}
        <div
          className={clsx(
            'drag-handle mb-2 h-6 max-h-6 min-h-6 w-full cursor-row-resize items-center justify-center',
            'transition-padding-top flex duration-300 ease-out sm:hidden',
          )}
          onMouseDown={beginDrag}
          onTouchStart={beginDrag}
        >
          <div className='bg-base-content/50 h-1 w-10 rounded-full'></div>
        </div>
        <div className='dialog-header sticky top-1 z-10 flex items-center justify-between px-2 sm:pe-3 sm:ps-2'>
          {header ? (
            header
          ) : (
            <div className='flex h-11 w-full items-center justify-between'>
              <button
                aria-label={onBack ? _('Back') : _('Close')}
                aria-hidden={!isOpen}
                onClick={onBack ?? onClose}
                disabled={!dismissible}
                className={clsx(
                  'btn btn-ghost btn-circle h-8 min-h-8 w-8 hover:bg-transparent focus:outline-hidden disabled:bg-transparent sm:hidden',
                  isFullHeightSheet ? 'flex' : 'hidden',
                )}
              >
                <MdArrowBackIosNew size={iconSize22} className='rtl:-scale-x-100' />
              </button>
              <div className='z-15 pointer-events-none absolute inset-0 flex h-11 items-center justify-center'>
                <span className='line-clamp-1 text-center font-bold'>{title ?? ''}</span>
              </div>
              <button
                aria-label={_('Close')}
                aria-hidden={!isOpen}
                onClick={onClose}
                disabled={!dismissible}
                className={
                  'bg-base-300/65 eink:bg-transparent btn btn-ghost btn-circle ms-auto hidden h-6 min-h-6 w-6 focus:outline-hidden sm:flex'
                }
              >
                <svg
                  xmlns='http://www.w3.org/2000/svg'
                  width='1em'
                  height='1em'
                  viewBox='0 0 24 24'
                >
                  <path
                    fill='currentColor'
                    d='M19 6.41L17.59 5L12 10.59L6.41 5L5 6.41L10.59 12L5 17.59L6.41 19L12 13.41L17.59 19L19 17.59L13.41 12z'
                  />
                </svg>
              </button>
            </div>
          )}
        </div>

        {useOverlayScroll ? (
          // OverlayScrollbarsComponent owns the scroller; the inner viewport
          // gets `overflow-y-auto` automatically. Keep the same flex /
          // padding chassis so the body still occupies remaining height
          // and the children's horizontal rhythm is unchanged.
          <OverlayScrollbarsComponent
            className={clsx('text-base-content my-2 grow px-6 sm:px-[10%]', contentClassName)}
            options={{
              scrollbars: { autoHide: 'scroll', clickScroll: true },
              showNativeOverlaidScrollbars: false,
            }}
            defer
          >
            {body}
          </OverlayScrollbarsComponent>
        ) : (
          <div
            className={clsx(
              'text-base-content my-2 grow overflow-y-auto px-6 sm:px-[10%]',
              contentClassName,
            )}
          >
            {body}
          </div>
        )}
      </div>
    </dialog>
  );
};

export default Dialog;
