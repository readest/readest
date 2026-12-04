import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import { createPdfEbookPreview, type PdfEbookGetPage } from '@/services/pdfEbook';
import { useSettingsStore } from '@/store/settingsStore';
import type { FoliateView } from '@/types/view';
import { getStyles } from '@/utils/style';

interface Props {
  title: string;
  language: string;
  total: number;
  top: number;
  bottom: number;
  start: string;
  getPage: PdfEbookGetPage | undefined;
  prepared: number;
  failed: boolean;
  paused?: boolean;
  frozen: boolean;
  rememberDraft: (location: string) => void;
}

export default function PdfEbookPreview({
  title,
  language,
  total,
  top,
  bottom,
  start,
  getPage,
  prepared,
  failed,
  paused,
  frozen,
  rememberDraft,
}: Props) {
  const _ = useTranslation();
  const host = useRef<HTMLDivElement>(null);
  const reader = useRef<FoliateView | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(false);
  const settings = useSettingsStore((s) => s.settings.globalViewSettings);
  const css = useMemo(() => getStyles(settings), [settings]);
  const latestCss = useRef(css);
  latestCss.current = css;
  const switching = useRef(frozen);
  switching.current = frozen;

  const flip = (forward: boolean) => {
    const view = reader.current;
    if (view && !switching.current) {
      void (forward ? view.next() : view.prev()).catch(() => setError(true));
    }
  };
  const onKey = (event: Pick<KeyboardEvent, 'key' | 'preventDefault' | 'stopPropagation'>) => {
    if (!['ArrowRight', 'PageDown', 'ArrowLeft', 'PageUp'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    flip(event.key === 'ArrowRight' || event.key === 'PageDown');
  };

  useEffect(() => {
    if (!getPage || !host.current) return;
    const book = createPdfEbookPreview(title, language, total, getPage);
    const controller = new AbortController();
    const { signal } = controller;
    let view: FoliateView | undefined;
    setReady(false);
    setError(false);
    const open = async () => {
      await import('foliate-js/view.js');
      if (signal.aborted) return;
      view = document.createElement('foliate-view') as FoliateView;
      view.style.cssText = 'display:block;width:100%;height:100%';
      host.current?.append(view);
      await view.open(book);
      if (signal.aborted) {
        view.close();
        return;
      }
      reader.current = view;
      view.renderer.setStyles?.(latestCss.current);
      view.addEventListener(
        'relocate',
        (event) => {
          const { cfi } = (event as CustomEvent<{ cfi: string }>).detail;
          rememberDraft(cfi);
          setReady(true);
        },
        { signal },
      );
      view.addEventListener(
        'load',
        (event) => {
          const { doc } = (event as CustomEvent<{ doc: Document }>).detail;
          doc.addEventListener('keydown', onKey, { signal, capture: true });
        },
        { signal },
      );
      await view.renderer.goTo(view.resolveCFI(start));
    };
    void open().catch(() => {
      if (!signal.aborted) setError(true);
    });
    return () => {
      controller.abort();
      reader.current = null;
      if (view?.renderer) view.close();
      view?.remove();
      book.destroy?.();
    };
  }, [title, language, total, start, getPage, rememberDraft]);

  useEffect(() => {
    reader.current?.renderer.setStyles?.(css);
  }, [css]);

  return (
    <section
      aria-label={_('E-book mode')}
      className='bg-base-100 absolute inset-x-0 z-[15] flex flex-col'
      style={{ top, bottom }}
      onKeyDown={onKey}
    >
      <div ref={host} className='relative min-h-0 flex-1' tabIndex={0} />
      {(!ready || error) && (
        <div role='status' className='bg-base-100 absolute inset-x-0 top-4 p-3 text-center'>
          {error || failed
            ? _('Could not prepare e-book page')
            : paused
              ? _('E-book conversion paused')
              : _('Preparing e-book page…')}
        </div>
      )}
      <div className='border-base-300 flex shrink-0 items-center justify-center gap-4 border-t p-1'>
        <button
          type='button'
          className='btn btn-ghost btn-sm'
          disabled={!ready || frozen}
          onClick={() => flip(false)}
        >
          {_('Previous Page')}
        </button>
        <span className='tabular-nums text-xs'>
          {paused
            ? _('E-book conversion paused')
            : failed
              ? _('Could not finish e-book')
              : _('Preparing e-book {{done}}%', {
                  done: Math.floor((100 * prepared) / Math.max(1, total)),
                })}
        </span>
        <button
          type='button'
          className='btn btn-ghost btn-sm'
          disabled={!ready || frozen}
          onClick={() => flip(true)}
        >
          {_('Next Page')}
        </button>
      </div>
    </section>
  );
}
