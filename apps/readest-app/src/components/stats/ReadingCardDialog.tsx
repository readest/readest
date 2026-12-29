import clsx from 'clsx';
import { MdOutlineAddPhotoAlternate, MdShare } from 'react-icons/md';
import { QUOTE_CARD_COLORS } from '@/utils/quoteCard';
import React, { useEffect, useRef, useState } from 'react';
import Dialog from '@/components/Dialog';
import SegmentedControl from '@/components/SegmentedControl';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { getStreaks, type ReadingCard } from '@/services/statistics/readingStats';
import type { StatBook } from '@/types/statistics';
import { getCoverFilename } from '@/utils/book';
import { eventDispatcher } from '@/utils/event';
import { isMd5 } from '@/utils/md5';
import { getLocale } from '@/utils/misc';
import { canShareText } from '@/utils/share';
import { type CardLayout, type CardShape, drawReadingCard } from './readingCardRenderer';

interface Props {
  book: StatBook;
  card: ReadingCard;
  daily: Map<string, number>;
  onClose: () => void;
}

const control =
  '[&_button]:min-w-11 [&_button]:min-h-11 [&_button]:active:opacity-75 [&_button]:focus-visible:outline-2';

export default function ReadingCardDialog({ book, card, daily, onClose }: Props) {
  const _ = useTranslation();
  const { appService } = useEnv();
  const canvas = useRef<HTMLCanvasElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [period, setPeriod] = useState<'session' | 'week'>('session');
  const [layout, setLayout] = useState<CardLayout>('paper');
  const [shape, setShape] = useState<CardShape>('landscape');
  const [palette, setPalette] = useState<keyof typeof QUOTE_CARD_COLORS>('paper');
  const [quote, setQuote] = useState('');
  const [photo, setPhoto] = useState<HTMLImageElement>();
  const [cover, setCover] = useState<HTMLImageElement>();
  const [busy, setBusy] = useState(false);
  const [format, setFormat] = useState<'png' | 'jpeg'>('png');
  const [description, setDescription] = useState('');
  const streak = React.useMemo(() => getStreaks(daily, card.date).current, [daily, card]);
  const toast = (type: 'info' | 'error', message: string) =>
    eventDispatcher.dispatch('toast', { type, message });

  useEffect(() => {
    if (!appService || !isMd5(book.bookMd5)) return;
    let cancelled = false;
    void appService
      .readFile(getCoverFilename({ hash: book.bookMd5 }), 'Books', 'binary')
      .then(async (bytes) => {
        if (cancelled || typeof bytes === 'string') return;
        const image = await decode(new Blob([bytes]));
        if (!cancelled) setCover(image);
      })
      .catch(() => {}); // Synced statistics can outlive the local book.
    return () => {
      cancelled = true;
    };
  }, [appService, book.bookMd5]);

  useEffect(() => {
    // Keep the preview unchanged if the worker needs to fall back to toBlob.
    if (busy || !canvas.current) return;
    setDescription(
      drawReadingCard(
        canvas.current,
        {
          book,
          card,
          streak,
          period,
          layout,
          shape,
          colors: QUOTE_CARD_COLORS[palette],
          quote,
          cover,
          photo,
          locale: getLocale(),
        },
        _,
      ),
    );
  }, [busy, book, card, streak, period, layout, shape, palette, quote, cover, photo, _]);

  const output = shape === 'sticker' ? 'png' : format;
  const save = async (button: HTMLButtonElement, share = false) => {
    if (!appService || !canvas.current || busy) return;
    const rect = button.getBoundingClientRect();
    const mimeType = 'image/' + output;
    const name = 'Readest-' + period + '.' + output;
    setBusy(true);
    try {
      const source = canvas.current;
      const png =
        appService.isAndroidApp && output === 'png' ? await encodeAndroidPng(source) : null;
      const image =
        png ??
        (await new Promise<Blob | null>((resolve) => source.toBlob(resolve, mimeType, 0.95)));
      if (!image) throw new Error('Canvas export failed');
      const bytes = await image.arrayBuffer();
      if (
        !share &&
        appService.isAndroidApp &&
        (await appService.saveImageToGallery(name, bytes, mimeType).catch(() => false))
      ) {
        toast('info', _('Image saved to gallery'));
        return;
      }
      const ok = await appService.saveFile(name, bytes, {
        mimeType,
        share,
        sharePosition: { x: rect.left + rect.width / 2, y: rect.top, preferredEdge: 'bottom' },
      });
      if (ok === false) throw new Error('Image export failed');
      if (ok && !share) toast('info', _('Image saved successfully'));
    } catch {
      toast('error', share ? _('Failed to share the image') : _('Failed to save the image'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      isOpen
      title={_('Share Reading Card')}
      onClose={onClose}
      boxClassName='sm:w-[90%]! sm:h-auto sm:max-h-[90dvh]! sm:max-w-4xl! [&_.dialog-header_button]:min-h-11 [&_.dialog-header_button]:min-w-11'
      contentClassName='sm:px-6! pb-3'
    >
      <fieldset
        disabled={busy}
        className='flex min-w-0 flex-col gap-4 md:flex-row md:items-start md:gap-6'
      >
        <div className='flex min-w-0 flex-col items-center gap-3 md:sticky md:top-0 md:flex-1'>
          <SegmentedControl<'session' | 'week'>
            className={control}
            fullWidth
            ariaLabel={_('Reading Time')}
            value={period}
            onChange={setPeriod}
            options={[
              { value: 'session', label: _('Last Session') },
              { value: 'week', label: _('Weekly Recap') },
            ]}
          />
          <canvas
            ref={canvas}
            role='img'
            aria-label={description}
            className='eink-bordered h-auto max-h-[37dvh] max-w-full rounded-lg shadow-sm object-contain md:max-h-[62dvh]'
          />
        </div>
        <div className='flex min-w-0 flex-col gap-3 md:w-80'>
          <div className='flex flex-col gap-1.5'>
            <span className='text-sm font-medium'>{_('Layout')}</span>
            <SegmentedControl<CardLayout>
              className={control}
              fullWidth
              ariaLabel={_('Layout')}
              value={layout}
              onChange={setLayout}
              options={[
                { value: 'paper', label: _('Paper') },
                { value: 'tracker', label: _('Tracker') },
                { value: 'glass', label: _('Glass') },
              ]}
            />
          </div>
          {layout === 'paper' && (
            <input
              className='input eink-bordered min-h-11 w-full rounded-lg text-base placeholder:text-base-content/65'
              aria-label={_('Quote')}
              placeholder={_('Quote')}
              value={quote}
              maxLength={160}
              onChange={(e) => setQuote(e.target.value)}
            />
          )}
          <div className='flex flex-col gap-1.5'>
            <span className='text-sm font-medium'>{_('Shape')}</span>
            <SegmentedControl<CardShape>
              className={control}
              fullWidth
              ariaLabel={_('Shape')}
              value={shape}
              onChange={setShape}
              options={[
                { value: 'landscape', label: '3:2' },
                { value: 'story', label: '9:16' },
                { value: 'sticker', label: _('Sticker') },
              ]}
            />
          </div>
          <div className='flex flex-col gap-2'>
            <span className='text-sm font-medium'>{_('Colors')}</span>
            <div className='flex flex-wrap items-center gap-3 px-1'>
              {(['paper', 'sepia', 'night'] as const).map((id) => {
                const colors = QUOTE_CARD_COLORS[id];
                const label = { paper: _('Paper'), sepia: _('Sepia'), night: _('Night') }[id];
                return (
                  <button
                    key={id}
                    type='button'
                    title={label}
                    aria-label={label}
                    aria-pressed={palette === id}
                    onClick={() => setPalette(id)}
                    className={clsx(
                      'eink-bordered flex size-11 items-center justify-center rounded-full border font-serif active:opacity-75',
                      palette === id
                        ? 'border-base-content ring-base-content ring-2 ring-offset-2 ring-offset-base-100'
                        : 'border-base-content/20',
                    )}
                    style={{ backgroundColor: colors.bg, color: colors.fg }}
                  >
                    Aa
                  </button>
                );
              })}
              <input
                hidden
                ref={picker}
                type='file'
                accept='image/jpeg,image/png,image/webp'
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  setBusy(true);
                  try {
                    setPhoto(await decode(file));
                  } catch {
                    toast('error', _('Failed to load image'));
                  } finally {
                    setBusy(false);
                  }
                }}
              />
              <button
                type='button'
                className='btn btn-ghost btn-sm eink-bordered ms-auto min-h-11'
                disabled={busy}
                onClick={() => (photo ? setPhoto(undefined) : picker.current?.click())}
              >
                <MdOutlineAddPhotoAlternate aria-hidden className='size-5' />
                {photo ? _('Remove Photo') : _('Photo')}
              </button>
            </div>
          </div>
          <div className='flex flex-wrap items-center justify-end gap-2 pt-1'>
            <SegmentedControl<'png' | 'jpeg'>
              className={control}
              ariaLabel={_('Image Format')}
              value={output}
              onChange={setFormat}
              options={[
                { value: 'png', label: 'PNG' },
                { value: 'jpeg', label: 'JPEG', disabled: shape === 'sticker' },
              ]}
            />
            <button
              type='button'
              className={clsx(
                'btn btn-sm ms-auto min-h-11 px-3',
                canShareText(appService) ? 'btn-ghost eink-bordered' : 'btn-contrast',
              )}
              disabled={busy || !description}
              onClick={(e) => void save(e.currentTarget)}
            >
              {_('Save')}
            </button>
            {canShareText(appService) && (
              <button
                type='button'
                className='btn btn-contrast btn-sm min-h-11 px-3'
                disabled={busy || !description}
                onClick={(e) => void save(e.currentTarget, true)}
              >
                <MdShare aria-hidden className='size-4' />
                {_('Share')}
              </button>
            )}
          </div>
        </div>
      </fieldset>
    </Dialog>
  );
}

async function decode(blob: Blob) {
  const image = new Image();
  const url = URL.createObjectURL(blob);
  try {
    image.src = url;
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Android WebView can defer the main canvas PNG encoder for several seconds.
async function encodeAndroidPng(source: HTMLCanvasElement) {
  if (typeof OffscreenCanvas === 'undefined') return null;
  let worker: Worker | undefined;
  let bitmap: ImageBitmap | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    bitmap = await createImageBitmap(source);
    const encoder = new Worker(new URL('../../workers/reading-card.worker.ts', import.meta.url), {
      type: 'module',
    });
    worker = encoder;
    const output = new Promise<Blob | null>((resolve) => {
      timer = setTimeout(() => resolve(null), 5000);
      encoder.onmessage = ({ data }) => resolve(data);
      encoder.onerror = encoder.onmessageerror = () => resolve(null);
    });
    encoder.postMessage(bitmap, [bitmap]);
    return await output;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    bitmap?.close();
    worker?.terminate();
  }
}
