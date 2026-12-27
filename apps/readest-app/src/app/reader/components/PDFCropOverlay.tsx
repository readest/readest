import clsx from 'clsx';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  MdAutoFixHigh,
  MdCheck,
  MdChevronLeft,
  MdChevronRight,
  MdClose,
  MdRefresh,
} from 'react-icons/md';
import { useEnv } from '@/context/EnvContext';
import { saveViewSettings } from '@/helpers/settings';
import { useKeyDownActions } from '@/hooks/useKeyDownActions';
import { useTranslation } from '@/hooks/useTranslation';
import type { BookDoc } from '@/libs/document';
import { useReaderStore } from '@/store/readerStore';
import { useThemeStore } from '@/store/themeStore';
import type { PageInsets, PDFCrop } from '@/types/book';
import type { Insets } from '@/types/misc';
import { getHorizontalInsetStyle } from '@/utils/insets';
import { clampInsets, insetsForPage, measurePreviewInsets } from '../utils/pdfCrop';
import { LONG_EDGE } from '../utils/trimPDFMargins';

const ZERO_INSETS: PageInsets = { top: 0, right: 0, bottom: 0, left: 0 };
const FALLBACK_PAGE_SIZE = { width: 600, height: 848 };
const MIN_KEPT = 0.25;
const EPSILON = 1e-4;

const ICON_BTN =
  'hover:bg-base-200 text-base-content focus-visible:ring-base-content/15 flex min-h-11 min-w-11 items-center justify-center rounded-full transition-colors duration-150 focus-visible:ring-2 focus-visible:outline-hidden';
const PILL_BTN =
  'eink-bordered hover:bg-base-200 text-base-content focus-visible:ring-base-content/15 flex min-h-11 items-center gap-1.5 rounded-full px-3 text-sm transition-colors duration-150 focus-visible:ring-2 focus-visible:outline-hidden';

type HandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
type DragMode = HandleId | 'move';

const HANDLES: readonly [HandleId, string, React.CSSProperties][] = [
  ['nw', 'cursor-nwse-resize', { left: 0, top: 0 }],
  ['n', 'cursor-ns-resize', { left: '50%', top: 0 }],
  ['ne', 'cursor-nesw-resize', { left: '100%', top: 0 }],
  ['e', 'cursor-ew-resize', { left: '100%', top: '50%' }],
  ['se', 'cursor-nwse-resize', { left: '100%', top: '100%' }],
  ['s', 'cursor-ns-resize', { left: '50%', top: '100%' }],
  ['sw', 'cursor-nesw-resize', { left: 0, top: '100%' }],
  ['w', 'cursor-ew-resize', { left: 0, top: '50%' }],
];

interface PDFCropOverlayProps {
  bookKey: string;
  bookDoc: BookDoc;
  gridInsets: Insets;
  onClose: () => void;
}

const hasSavedArea = (crop: PDFCrop | undefined) =>
  !!crop &&
  (crop.top > EPSILON || crop.right > EPSILON || crop.bottom > EPSILON || crop.left > EPSILON);

const applyDelta = (start: PageInsets, mode: DragMode, dx: number, dy: number): PageInsets => {
  if (mode === 'move') {
    const hSum = start.left + start.right;
    const vSum = start.top + start.bottom;
    const left = Math.min(hSum, Math.max(0, start.left + dx));
    const top = Math.min(vSum, Math.max(0, start.top + dy));
    return { top, right: hSum - left, bottom: vSum - top, left };
  }
  let { top, right, bottom, left } = start;
  if (mode.includes('w')) left = Math.min(1 - right - MIN_KEPT, Math.max(0, start.left + dx));
  if (mode.includes('e')) right = Math.min(1 - left - MIN_KEPT, Math.max(0, start.right - dx));
  if (mode.includes('n')) top = Math.min(1 - bottom - MIN_KEPT, Math.max(0, start.top + dy));
  if (mode.includes('s')) bottom = Math.min(1 - top - MIN_KEPT, Math.max(0, start.bottom - dy));
  return { top, right, bottom, left };
};

const PDFCropOverlay: React.FC<PDFCropOverlayProps> = ({
  bookKey,
  bookDoc,
  gridInsets,
  onClose,
}) => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const isIPhoneDuo = useThemeStore((s) => s.isIPhoneDuo);
  const { getView, getViewSettings } = useReaderStore();

  const viewSettings = getViewSettings(bookKey);
  const savedCrop = viewSettings?.pdfCrop;
  const pageCount = Math.max(1, bookDoc.sections?.length ?? 1);
  const initialPage = Math.max(
    0,
    Math.min(pageCount - 1, getView(bookKey)?.renderer?.primaryIndex ?? 0),
  );
  const hadSaved = hasSavedArea(savedCrop);

  const [pageIndex, setPageIndex] = useState(initialPage);
  const [mirror, setMirror] = useState(savedCrop?.mirror ?? false);
  const [box, setBox] = useState<PageInsets>(() =>
    hadSaved && savedCrop ? insetsForPage(savedCrop, initialPage) : ZERO_INSETS,
  );
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [detecting, setDetecting] = useState(!hadSaved);
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const [area, setArea] = useState<{ width: number; height: number } | null>(null);

  const areaRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const previewBlobRef = useRef<Blob | null>(null);
  const needsAutoDetectRef = useRef(!hadSaved);
  const detectTokenRef = useRef(0);
  const dragRef = useRef<{
    mode: DragMode;
    startX: number;
    startY: number;
    width: number;
    height: number;
    startBox: PageInsets;
  } | null>(null);

  const detectFromBlob = useCallback(async (blob: Blob) => {
    const token = ++detectTokenRef.current;
    setDetecting(true);
    let detected: PageInsets | null = null;
    let size: { width: number; height: number } | null = null;
    try {
      const bitmap = await createImageBitmap(blob);
      try {
        if (bitmap.width > 0 && bitmap.height > 0) {
          size = { width: bitmap.width, height: bitmap.height };
        }
        detected = measurePreviewInsets(bitmap);
      } finally {
        bitmap.close();
      }
    } catch {
      // A WebView may refuse pixel reads: fall back to the whole page.
    }
    if (detectTokenRef.current !== token) return false;
    if (size) setNatural((prev) => prev ?? size);
    setBox(detected ?? ZERO_INSETS);
    setDetecting(false);
    return true;
  }, []);

  // Margins found later must not replace what the reader has set by now.
  const stopDetecting = () => {
    ++detectTokenRef.current;
    needsAutoDetectRef.current = false;
    setDetecting(false);
  };

  useEffect(() => {
    const el = areaRef.current;
    if (!el) return;
    const measure = () => setArea({ width: el.clientWidth, height: el.clientHeight });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    previewBlobRef.current = null;
    setPreviewUrl(null);
    setNatural(null);
    setDetecting(needsAutoDetectRef.current);

    const finishFallback = () => {
      setNatural(FALLBACK_PAGE_SIZE);
      if (needsAutoDetectRef.current) {
        needsAutoDetectRef.current = false;
        setDetecting(false);
      }
    };

    void (async () => {
      try {
        const blob = await bookDoc.getPageThumbnail?.(pageIndex, LONG_EDGE);
        if (cancelled) return;
        if (!blob) return finishFallback();
        previewBlobRef.current = blob;
        objectUrl = URL.createObjectURL(blob);
        setPreviewUrl(objectUrl);
        if (needsAutoDetectRef.current && (await detectFromBlob(blob))) {
          needsAutoDetectRef.current = false;
        }
      } catch {
        if (!cancelled) finishFallback();
      }
    })();

    return () => {
      cancelled = true;
      ++detectTokenRef.current;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [bookDoc, pageIndex, detectFromBlob]);

  const goToPage = (nextIndex: number) => {
    const clamped = Math.max(0, Math.min(pageCount - 1, nextIndex));
    if (clamped === pageIndex) return;
    if (mirror && clamped % 2 !== pageIndex % 2) {
      setBox((prev) => ({ ...prev, left: prev.right, right: prev.left }));
    }
    setPageIndex(clamped);
  };

  const handleApply = useCallback(() => {
    const stored = insetsForPage({ ...clampInsets(box), enabled: true, mirror }, pageIndex);
    const isFullPage =
      stored.top < EPSILON &&
      stored.right < EPSILON &&
      stored.bottom < EPSILON &&
      stored.left < EPSILON;
    // Saved along with the crop: two saves at once could end in either order.
    if (viewSettings) viewSettings.trimPDFMargins = false;
    saveViewSettings(
      envConfig,
      bookKey,
      'pdfCrop',
      { ...stored, enabled: !isFullPage, mirror },
      true,
      false,
    );
    onClose();
  }, [bookKey, box, envConfig, mirror, onClose, pageIndex, viewSettings]);

  const dialogRef = useKeyDownActions({ onCancel: onClose, onConfirm: handleApply });

  useEffect(() => {
    const el = dialogRef.current;
    if (el && !el.contains(document.activeElement)) el.focus();
  }, [dialogRef]);

  const startDrag = (mode: DragMode, e: React.PointerEvent<HTMLElement>) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect?.width || !rect.height) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    stopDetecting();
    dragRef.current = {
      mode,
      startX: e.clientX,
      startY: e.clientY,
      width: rect.width,
      height: rect.height,
      startBox: box,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    setBox(
      applyDelta(
        drag.startBox,
        drag.mode,
        (e.clientX - drag.startX) / drag.width,
        (e.clientY - drag.startY) / drag.height,
      ),
    );
  };

  const endDrag = (e: React.PointerEvent<HTMLElement>) => {
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    dragRef.current = null;
  };

  const handleKeyDown = (handle: HandleId, e: React.KeyboardEvent<HTMLButtonElement>) => {
    const step = e.shiftKey ? 0.05 : 0.01;
    const delta: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const move = delta[e.key];
    if (!move) return;
    e.preventDefault();
    e.stopPropagation();
    stopDetecting();
    setBox((prev) => applyDelta(prev, handle, move[0], move[1]));
  };

  const scale =
    natural && natural.width > 0 && natural.height > 0 && area && area.width > 0 && area.height > 0
      ? Math.min(area.width / natural.width, area.height / natural.height)
      : 0;
  const stageSize = scale
    ? { width: natural!.width * scale, height: natural!.height * scale }
    : undefined;
  const boxStyle: React.CSSProperties = {
    top: `${box.top * 100}%`,
    right: `${box.right * 100}%`,
    bottom: `${box.bottom * 100}%`,
    left: `${box.left * 100}%`,
  };
  const hasSafeArea = !!appService?.hasSafeAreaInset;

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role='dialog'
      aria-modal='true'
      aria-label={_('Edit Crop Area')}
      data-capture-blocking-overlay='true'
      className='no-context-menu bg-base-200/95 eink:bg-base-100 absolute inset-0 z-50 flex flex-col outline-hidden select-none'
      style={{
        paddingTop: hasSafeArea ? `${gridInsets.top}px` : '0px',
        paddingBottom: hasSafeArea ? `${gridInsets.bottom * 0.33}px` : '0px',
        ...getHorizontalInsetStyle(gridInsets, isIPhoneDuo),
      }}
    >
      <div className='eink-bordered bg-base-100/95 border-base-200 flex shrink-0 items-center justify-between gap-2 border-b px-2 py-1.5 sm:px-4'>
        <button
          type='button'
          aria-label={_('Back')}
          title={_('Back')}
          onClick={onClose}
          className={ICON_BTN}
        >
          <MdChevronLeft size={24} className='rtl:-scale-x-100' />
        </button>

        <div className='flex items-center gap-1'>
          <button
            type='button'
            aria-label={_('Previous Page')}
            title={_('Previous Page')}
            disabled={pageIndex <= 0}
            onClick={() => goToPage(pageIndex - 1)}
            className={clsx(ICON_BTN, pageIndex <= 0 && 'btn-disabled opacity-40')}
          >
            <MdChevronLeft size={20} className='rtl:-scale-x-100' />
          </button>
          <span className='text-base-content min-w-[4.5rem] text-center text-sm tabular-nums'>
            {pageIndex + 1} / {pageCount}
          </span>
          <button
            type='button'
            aria-label={_('Next Page')}
            title={_('Next Page')}
            disabled={pageIndex >= pageCount - 1}
            onClick={() => goToPage(pageIndex + 1)}
            className={clsx(ICON_BTN, pageIndex >= pageCount - 1 && 'btn-disabled opacity-40')}
          >
            <MdChevronRight size={20} className='rtl:-scale-x-100' />
          </button>
        </div>

        <div className='flex items-center gap-1'>
          <button
            type='button'
            aria-label={_('Auto Detect')}
            title={_('Auto Detect')}
            disabled={detecting || !previewUrl}
            onClick={() => previewBlobRef.current && void detectFromBlob(previewBlobRef.current)}
            className={clsx(PILL_BTN, (detecting || !previewUrl) && 'btn-disabled opacity-40')}
          >
            <MdAutoFixHigh size={18} />
            <span className='hidden sm:inline'>{_('Auto Detect')}</span>
          </button>
          <button
            type='button'
            aria-label={_('Reset')}
            title={_('Reset')}
            onClick={() => {
              stopDetecting();
              setBox(ZERO_INSETS);
            }}
            className={PILL_BTN}
          >
            <MdRefresh size={18} />
            <span className='hidden sm:inline'>{_('Reset')}</span>
          </button>
        </div>
      </div>

      <div ref={areaRef} className='relative m-5 min-h-0 flex-1 sm:m-8'>
        {!stageSize && (
          <div className='absolute inset-0 flex items-center justify-center'>
            <span className='loading loading-spinner loading-md not-eink:text-base-content/60 eink:text-base-content' />
          </div>
        )}
        <div
          ref={stageRef}
          className={clsx(
            'eink-bordered bg-base-100 absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2',
            !stageSize && 'invisible',
          )}
          style={stageSize ?? { width: 0, height: 0 }}
        >
          {previewUrl && (
            <img
              src={previewUrl}
              alt=''
              draggable={false}
              onLoad={(e) =>
                setNatural({
                  width: e.currentTarget.naturalWidth,
                  height: e.currentTarget.naturalHeight,
                })
              }
              className='pointer-events-none block h-full w-full'
            />
          )}
          {/* Clipped shadow dims the trimmed margins; e-ink's global box-shadow reset drops it. */}
          <div aria-hidden='true' className='pointer-events-none absolute inset-0 overflow-hidden'>
            <div className='absolute shadow-[0_0_0_9999px_rgb(0_0_0/0.5)]' style={boxStyle} />
          </div>
          <div
            data-testid='pdf-crop-frame'
            className='border-primary eink:border-base-content absolute cursor-move touch-none border-2'
            style={boxStyle}
            onPointerDown={(e) => startDrag('move', e)}
            onPointerMove={handlePointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          >
            {HANDLES.map(([id, cursor, pos]) => (
              <button
                key={id}
                type='button'
                role='slider'
                data-handle={id}
                aria-label={_('Edit Crop Area')}
                aria-orientation={
                  id === 'n' || id === 's'
                    ? 'vertical'
                    : id === 'e' || id === 'w'
                      ? 'horizontal'
                      : undefined
                }
                aria-valuemin={0}
                aria-valuemax={75}
                aria-valuenow={Math.round(
                  (id.includes('w')
                    ? box.left
                    : id.includes('e')
                      ? box.right
                      : id.includes('n')
                        ? box.top
                        : box.bottom) * 100,
                )}
                className={clsx(
                  'absolute flex h-11 w-11 -translate-x-1/2 -translate-y-1/2 touch-none items-center justify-center focus-visible:outline-2 focus-visible:outline-offset-0',
                  cursor,
                )}
                style={pos}
                onPointerDown={(e) => startDrag(id, e)}
                onPointerMove={handlePointerMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
                // On the way down: the dialog's own key handler lets no key come back up.
                onKeyDownCapture={(e) => handleKeyDown(id, e)}
              >
                <span className='eink-bordered bg-primary border-base-100 pointer-events-none h-3.5 w-3.5 rounded-xs border-2' />
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className='clear-navigation-buttons flex shrink-0 items-center justify-center px-4 pb-3 pt-1'>
        <div className='eink-bordered bg-base-100/95 border-base-200 flex items-center gap-2 rounded-full border px-3 py-1 sm:gap-3 sm:px-4'>
          <button
            type='button'
            role='checkbox'
            aria-checked={mirror}
            onClick={() => setMirror((prev) => !prev)}
            className='hover:bg-base-200 text-base-content focus-visible:ring-base-content/15 flex min-h-11 items-center gap-2 rounded-full px-2.5 text-sm transition-colors duration-150 focus-visible:ring-2 focus-visible:outline-hidden'
          >
            <span
              aria-hidden='true'
              className={clsx(
                'flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2',
                mirror
                  ? 'border-base-content bg-base-content text-base-100'
                  : 'border-base-content/50 eink:border-base-content bg-transparent',
              )}
            >
              {mirror && <MdCheck size={14} />}
            </span>
            <span className='whitespace-nowrap'>{_('Mirror Odd/Even Pages')}</span>
          </button>
          <div aria-hidden='true' className='bg-base-200 eink:bg-base-content h-6 w-[1px]' />
          <button
            type='button'
            aria-label={_('Cancel')}
            title={_('Cancel')}
            onClick={onClose}
            className={ICON_BTN}
          >
            <MdClose size={22} />
          </button>
          <button
            type='button'
            aria-label={_('Apply')}
            title={_('Apply')}
            onClick={handleApply}
            className='btn btn-contrast btn-circle btn-sm flex min-h-11 min-w-11 items-center justify-center'
          >
            <MdCheck size={22} />
          </button>
        </div>
      </div>
    </div>
  );
};

export default PDFCropOverlay;
