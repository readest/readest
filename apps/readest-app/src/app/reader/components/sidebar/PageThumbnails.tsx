import clsx from 'clsx';
import React, { useEffect, useRef, useState } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { BookDoc } from '@/libs/document';
import { getCachedPageThumbnail, loadPageThumbnail } from '../../utils/pageThumbnails';

// The current page loads at once. Other pages wait out a fast scroll.
const LOAD_DELAY_MS = 150;

const PageThumbnail: React.FC<{
  bookHash: string;
  bookDoc: BookDoc;
  page: number;
  load: boolean;
  isCurrent: boolean;
  onClick: (page: number) => void;
}> = ({ bookHash, bookDoc, page, load, isCurrent, onClick }) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const [url, setUrl] = useState(() => getCachedPageThumbnail(bookHash, page));
  const reloadedRef = useRef(false);
  const viewport = bookDoc.rendition.viewport;

  useEffect(() => {
    if (!load || url || !appService) return;
    const controller = new AbortController();
    loadPageThumbnail(appService, bookHash, bookDoc, page, controller.signal).then((loaded) => {
      if (!controller.signal.aborted) setUrl(loaded);
    });
    return () => controller.abort();
  }, [appService, bookHash, bookDoc, page, load, url]);

  return (
    <button
      type='button'
      onClick={() => onClick(page)}
      aria-label={_('Page {{number}}', { number: page + 1 })}
      aria-current={isCurrent ? 'page' : undefined}
      className='flex min-w-0 flex-col items-center gap-1 rounded-md p-1 sm:hover:bg-base-300/75'
    >
      <div
        className={clsx(
          'bg-base-100 eink:border-base-content w-full overflow-hidden rounded-sm border',
          isCurrent
            ? 'eink:ring-base-content border-transparent ring-2 ring-blue-500'
            : 'border-base-300',
        )}
        // Every page holds the first page's shape until its image arrives, so
        // rows keep a stable height for the virtualized list.
        style={{ aspectRatio: viewport ? `${viewport.width} / ${viewport.height}` : '3 / 4' }}
      >
        {url && (
          <img
            src={url}
            alt=''
            draggable={false}
            className='h-full w-full object-contain'
            // The memory cache revokes the object URLs it evicts. Should the
            // image need its URL again, fetch the thumbnail once more.
            onError={() => {
              if (reloadedRef.current) return;
              reloadedRef.current = true;
              setUrl(null);
            }}
          />
        )}
      </div>
      <span
        aria-hidden='true'
        className={clsx(
          'text-xs',
          isCurrent
            ? 'text-bold-in-eink eink:text-base-content text-blue-500'
            : 'text-base-content/50',
        )}
      >
        {page + 1}
      </span>
    </button>
  );
};

export const PageThumbnailsRow: React.FC<{
  bookKey: string;
  bookDoc: BookDoc;
  depth: number;
  pages: number[];
  columns: number;
  currentPage?: number;
  onPageClick: (page: number) => void;
}> = ({ bookKey, bookDoc, depth, pages, columns, currentPage, onPageClick }) => {
  const bookHash = bookKey.split('-')[0]!;
  // Virtuoso mounts extra rows above and below the viewport.
  const row = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!row.current) return;
    // Crossings queue up while the page is busy; the last one is where the row is now.
    const observer = new IntersectionObserver((entries) =>
      setVisible(entries.at(-1)!.isIntersecting),
    );
    observer.observe(row.current);
    return () => observer.disconnect();
  }, []);
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!visible) return;
    const timer = setTimeout(() => setSettled(true), LOAD_DELAY_MS);
    return () => {
      clearTimeout(timer);
      setSettled(false);
    };
  }, [visible]);
  return (
    <div
      ref={row}
      className='grid gap-1 pb-1 pe-4 sm:pe-2'
      style={{
        gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
        paddingInlineStart: `${depth * 12 + 8}px`,
      }}
    >
      {pages.map((page) => (
        <PageThumbnail
          key={page}
          bookHash={bookHash}
          bookDoc={bookDoc}
          page={page}
          load={visible && (settled || page === currentPage)}
          isCurrent={page === currentPage}
          onClick={onPageClick}
        />
      ))}
    </div>
  );
};
