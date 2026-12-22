import clsx from 'clsx';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MdClose } from 'react-icons/md';
import { useTranslation } from '@/hooks/useTranslation';
import type { BookDoc } from '@/libs/document';

export default function PDFStrip({
  book,
  start,
  onClose,
}: {
  book: BookDoc;
  start: number;
  onClose: (index: number) => void;
}) {
  const _ = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [rtl, setRtl] = useState(book.dir === 'rtl');
  const [gap, setGap] = useState(false);
  const [page, setPage] = useState(start);
  const pageRef = useRef(start);

  useEffect(() => {
    const box = dialog.current!;
    const strip = list.current!;
    const pages = Array.from(strip.children) as HTMLElement[];
    const urls = new Map<HTMLElement, string>();
    const visible = new Set<HTMLElement>();
    let stopped = false;
    let drawing = false;
    const release = (el: HTMLElement) => {
      const url = urls.get(el);
      if (url) URL.revokeObjectURL(url);
      urls.delete(el);
      el.replaceChildren();
    };
    const draw = async () => {
      if (drawing) return;
      drawing = true;
      try {
        for (const el of visible) {
          if (stopped) break;
          if (el.childElementCount) continue;
          const index = Number(el.dataset['page']);
          const size = Math.min(2560, Math.ceil(strip.clientWidth * 2 * window.devicePixelRatio));
          try {
            const blob = await book.getPageThumbnail!(index, size);
            if (stopped || !visible.has(el)) continue;
            if (!blob) throw Error();
            const image = document.createElement('img');
            const url = URL.createObjectURL(blob);
            urls.set(el, url);
            image.src = url;
            image.alt = '';
            await image.decode();
            if (stopped || !visible.has(el) || urls.get(el) !== url) continue;
            const w = image.naturalWidth;
            const h = image.naturalHeight;
            const wide = w > h;
            const anchor = pages[pageRef.current]!;
            const top = anchor.offsetTop;
            el.style.aspectRatio = wide ? w + ' / ' + h * 4 : w + ' / ' + h;
            image.className = 'absolute inset-0 size-full object-cover object-left';
            el.append(image);
            if (wide) {
              const other = image.cloneNode() as HTMLImageElement;
              image.style.height = other.style.height = '50%';
              other.className = 'absolute inset-x-0 w-full object-cover object-right';
              el.append(other);
            }
            strip.scrollTop += anchor.offsetTop - top;
          } catch {
            if (stopped || !visible.has(el)) continue;
            release(el);
            const retry = document.createElement('button');
            retry.className = 'btn btn-ghost eink-bordered min-h-11';
            retry.textContent = _('Retry');
            retry.onclick = () => {
              retry.remove();
              // A draw already in progress has passed this page. Requeue it at the end.
              visible.delete(el);
              visible.add(el);
              void draw();
            };
            el.append(retry);
          }
        }
      } finally {
        drawing = false;
      }
    };
    box.showModal();
    strip.scrollTop = pages[pageRef.current]?.offsetTop ?? 0;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const el = entry.target as HTMLElement;
          if (entry.isIntersecting) visible.add(el);
          else {
            visible.delete(el);
            release(el);
          }
        }
        void draw();
      },
      { root: strip, rootMargin: '75% 0px' },
    );
    pages.forEach((el) => observer.observe(el));
    const track = () => {
      const current = document
        .elementFromPoint(
          strip.getBoundingClientRect().left + strip.clientWidth / 2,
          strip.getBoundingClientRect().top + strip.clientHeight / 3,
        )
        ?.closest<HTMLElement>('[data-page]');
      if (!current) return;
      pageRef.current = Number(current.dataset['page']);
      setPage(pageRef.current);
    };
    strip.addEventListener('scroll', track);
    return () => {
      stopped = true;
      observer.disconnect();
      strip.removeEventListener('scroll', track);
      urls.forEach((url) => URL.revokeObjectURL(url));
      visible.forEach((el) => el.replaceChildren());
      box.close();
    };
  }, [book, start, _]);

  return createPortal(
    <dialog
      ref={dialog}
      aria-label={_('Split Wide Pages')}
      className='bg-base-100 text-base-content fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none overflow-hidden p-0'
      onCancel={(e) => {
        e.preventDefault();
        onClose(pageRef.current);
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className='flex h-full flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]'>
        <div className='flex flex-wrap items-center gap-2 px-2 py-1.5 text-sm'>
          <button
            className='btn btn-ghost btn-circle size-11'
            aria-label={_('Close')}
            onClick={() => onClose(pageRef.current)}
          >
            <MdClose size={22} className='shrink-0' />
          </button>
          <output className='me-auto'>
            {page + 1} / {book.sections.length}
          </output>
          <button
            className='btn btn-ghost min-h-11'
            aria-pressed={rtl}
            onClick={() => setRtl(!rtl)}
          >
            {rtl ? _('Right to Left') : _('Left to Right')}
          </button>
          <button
            className={clsx('btn btn-ghost min-h-11', gap && 'bg-base-300 eink-bordered')}
            aria-pressed={gap}
            onClick={() => setGap(!gap)}
          >
            {_('Gap')}
          </button>
        </div>
        <div
          tabIndex={0}
          role='region'
          aria-label={_('Pages')}
          ref={list}
          className={
            'relative isolate flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain focus-visible:-outline-offset-2 [overflow-anchor:none] ' +
            (gap ? 'gap-2' : '')
          }
        >
          {book.sections.map((_, i) => (
            <div
              key={i}
              data-page={i}
              role='group'
              aria-label={String(i + 1)}
              className={
                'relative -z-10 grid aspect-[3/4] w-full shrink-0 place-items-center overflow-hidden ' +
                (rtl
                  ? '[&>img:first-child:not(:only-child)]:top-1/2 [&>img+img]:top-0'
                  : '[&>img+img]:top-1/2')
              }
            />
          ))}
        </div>
      </div>
    </dialog>,
    document.body,
  );
}
