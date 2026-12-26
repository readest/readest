'use client';

import { IoChevronForward } from 'react-icons/io5';
import { useTranslation } from '@/hooks/useTranslation';
import { OPDSNavigationItem, SYMBOL } from '@/types/opds';

interface NavigationCardProps {
  item: OPDSNavigationItem;
  /** A full-width row with the whole title, for the list view. */
  list?: boolean;
  baseURL: string;
  onClick: (href: string) => void;
  resolveURL: (url: string, base: string) => string;
}

export function NavigationCard({
  item,
  list = false,
  baseURL,
  onClick,
  resolveURL,
}: NavigationCardProps) {
  const _ = useTranslation();
  const href = resolveURL(item.href || '', baseURL);
  const summary = item[SYMBOL.SUMMARY];

  if (list) {
    return (
      <button
        type='button'
        onClick={() => onClick(href)}
        className='border-base-content/15 eink:border-base-content hover:bg-base-200 flex w-full items-center gap-3 border-b px-4 py-3 text-start'
      >
        <span className='min-w-0 flex-1 text-sm wrap-anywhere'>
          <span className='block font-semibold'>{item.title || _('Untitled')}</span>
          {item.properties?.numberOfItems && (
            <span className='text-base-content/60 block text-xs'>
              {_('{{count}} items', { count: item.properties.numberOfItems })}
            </span>
          )}
          {summary && (
            <span title={summary} className='text-base-content/70 mt-1 line-clamp-1 text-xs'>
              {summary}
            </span>
          )}
        </span>
        <IoChevronForward className='text-base-content/40 h-5 w-5 shrink-0 rtl:-scale-x-100' />
      </button>
    );
  }

  return (
    <div
      role='none'
      onClick={() => onClick(href)}
      className='card bg-base-100 border-base-300 hover:bg-base-200/30 cursor-pointer rounded-lg border shadow-xs transition-shadow'
    >
      <div className='card-body flex justify-center p-4'>
        <div className='flex items-start gap-3'>
          <div className='min-w-0 flex-1'>
            <h3 title={item.title || _('Untitled')} className='line-clamp-1 text-sm font-semibold'>
              {item.title || _('Untitled')}
            </h3>
            {item.properties?.numberOfItems && (
              <p className='text-base-content/60 text-xs'>
                {_('{{count}} items', { count: item.properties.numberOfItems })}
              </p>
            )}
            {summary && (
              <p title={summary} className='text-base-content/70 mt-1 line-clamp-1 text-xs'>
                {summary}
              </p>
            )}
          </div>
          <div className='flex h-full items-center justify-center'>
            <IoChevronForward className='text-base-content/40 h-5 w-5 shrink-0 rtl:-scale-x-100' />
          </div>
        </div>
      </div>
    </div>
  );
}
