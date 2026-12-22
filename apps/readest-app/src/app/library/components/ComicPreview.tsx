import { useEffect, useState, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { Book } from '@/types/book';
import type { FoliateView } from '@/types/view';
import { useTranslation } from '@/hooks/useTranslation';
import { useEnv } from '@/context/EnvContext';

export default function ComicPreview({
  book,
  onClose,
}: {
  book: Book;
  onClose: (cfi?: string) => void;
}) {
  const _ = useTranslation();
  const { appService } = useEnv();
  const dialog = useRef<HTMLDialogElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<FoliateView>(null);
  const [allowed, setAllowed] = useState(!book.url);
  const [failed, setFailed] = useState(false);
  const [page, setPage] = useState(0);
  const [total, setTotal] = useState(0);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  useEffect(() => {
    if (!allowed || !appService) return;
    let disposed = false;
    // A standalone view has no reader tab, history writer or reading timer.
    const open = async () => {
      const [{ DocumentLoader }] = await Promise.all([
        import('@/libs/document'),
        import('foliate-js/view.js'),
      ]);
      if (disposed) return;
      const { file } = await appService.loadBookContent(book);
      const reader = document.createElement('foliate-view') as FoliateView;
      let source: FoliateView['book'] | undefined;
      const close = async () => {
        try {
          reader.remove();
          reader.close();
          await source?.destroy?.();
        } finally {
          await (file as File & { close?: () => Promise<void> }).close?.();
        }
      };
      try {
        if (!disposed) {
          source = (await new DocumentLoader(file).open()).book;
          if (!disposed) {
            reader.className = 'block h-full w-full';
            host.current?.append(reader);
            source.rendition = { ...source.rendition, spread: 'none' };
            await reader.open(source);
            if (!disposed) {
              reader.addEventListener('relocate', () => {
                if (!disposed) setPage(reader.renderer.primaryIndex);
              });
              await reader.goTo(0);
              if (!disposed) {
                view.current = reader;
                setTotal(source.sections.length);
                return close;
              }
            }
          }
        }
      } catch (error) {
        await close();
        throw error;
      }
      await close();
      return undefined;
    };
    const opened = open().catch(() => {
      if (!disposed) setFailed(true);
    });
    return () => {
      disposed = true;
      view.current = null;
      void opened.then((close) => close?.()).catch(console.warn);
    };
  }, [allowed, appService, book]);
  return createPortal(
    <dialog
      ref={dialog}
      className='bg-base-100 text-base-content m-auto h-[90dvh] w-[min(95vw,60rem)] rounded-xl backdrop:bg-black/60'
      aria-label={_('Private Preview')}
      onCancel={() => onClose()}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'ArrowLeft') view.current?.goLeft();
        if (e.key === 'ArrowRight') view.current?.goRight();
      }}
    >
      <div className='flex h-full flex-col'>
        <div className='flex items-center justify-between gap-2 px-3'>
          <span className='truncate'>
            {_('Private Preview')} · {book.title}
          </span>
          <button className='btn btn-ghost min-h-11' onClick={() => onClose()}>
            {_('Close')}
          </button>
        </div>
        {!allowed && (
          <div className='m-auto p-5 text-center'>
            <p>{_('The server can see your page requests.')}</p>
            <button className='btn mt-4 min-h-11' onClick={() => setAllowed(true)}>
              {_('Preview')}
            </button>
          </div>
        )}
        {allowed && !total && (
          <p role='status' className='m-auto'>
            {failed ? _('Unable to open book') : _('Loading...')}
          </p>
        )}
        <div ref={host} className='min-h-0 flex-1' hidden={!allowed} />
        {total > 0 && (
          <div className='flex flex-wrap items-center justify-center gap-2 p-2'>
            <button
              className='btn btn-ghost min-h-11'
              disabled={page <= 0}
              onClick={() => view.current?.prev()}
            >
              {_('Previous')}
            </button>
            <span aria-live='polite'>
              {page + 1} / {total}
            </span>
            <button
              className='btn btn-ghost min-h-11'
              disabled={page + 1 >= total}
              onClick={() => view.current?.next()}
            >
              {_('Next')}
            </button>
            <button
              className='btn btn-primary min-h-11'
              onClick={() => onClose(view.current?.getCFI(page))}
            >
              {_('Read from Here')}
            </button>
          </div>
        )}
      </div>
    </dialog>,
    document.body,
  );
}
