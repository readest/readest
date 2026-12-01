'use client';

import { IoChevronForward } from 'react-icons/io5';
import { useTranslation } from '@/hooks/useTranslation';
import { OPDSNavigationItem, SYMBOL } from '@/types/opds';

interface NavigationCardProps {
  item: OPDSNavigationItem;
  details?: boolean;
  baseURL: string;
  onClick: (href: string) => void;
  resolveURL: (url: string, base: string) => string;
}

export function NavigationCard({
  item,
  details = false,
  baseURL,
  onClick,
  resolveURL,
}: NavigationCardProps) {
  const _ = useTranslation();
  const href = resolveURL(item.href || '', baseURL);
  const summary = item[SYMBOL.SUMMARY];
  const Item = details ? 'button' : 'div';

  return (
    <Item
      role={details ? undefined : 'none'}
      type={details ? 'button' : undefined}
      onClick={() => onClick(href)}
      className={
        details
          ? 'eink-bordered border-base-content/15 hover:bg-base-200 focus-visible:outline-primary w-full cursor-pointer border-b text-start focus-visible:outline-2 focus-visible:-outline-offset-2'
          : 'card bg-base-100 border-base-300 hover:bg-base-200/30 cursor-pointer rounded-lg border shadow-xs transition-shadow'
      }
    >
      <div className={details ? 'px-4 py-3' : 'card-body flex justify-center p-4'}>
        <div className='flex items-start gap-3'>
          <div className='min-w-0 flex-1'>
            <h3
              title={item.title || _('Untitled')}
              className={`text-sm font-semibold ${details ? 'wrap-anywhere' : 'line-clamp-1'}`}
            >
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
            <IoChevronForward className='text-base-content/40 h-5 w-5 shrink-0' />
          </div>
        </div>
      </div>
    </Item>
  );
}
