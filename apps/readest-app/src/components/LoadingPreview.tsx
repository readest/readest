'use client';

import { usePathname } from 'next/navigation';
import { useAppLockStore } from '@/store/appLockStore';
import { useThemeStore } from '@/store/themeStore';

// The library and reader stay hidden until the lock has been checked.
// Show only the shape of the destination, without reading any book data.
export function LaunchPreview() {
  const ready = useAppLockStore((state) => state.isInitialized);
  const path = usePathname();
  const reader = path === '/reader' || path?.startsWith('/reader/');
  if (ready || (path !== '/' && path !== '/library' && !reader)) return null;
  return <LoadingPreview reader={reader} />;
}

export function LoadingPreview({ reader = false }: { reader?: boolean }) {
  const insets = useThemeStore((state) => state.safeAreaInsets);
  return (
    <div
      aria-hidden='true'
      className={`loading-preview pointer-events-none fixed inset-0 overflow-hidden ${reader ? 'bg-base-100' : 'bg-base-200'}`}
      style={{ paddingTop: insets?.top ?? 'env(safe-area-inset-top)' }}
    >
      {reader ? (
        <div className='mx-auto max-w-2xl px-8 pt-16'>
          <div className='bg-base-content/10 mb-8 h-6 w-3/5 rounded-sm' />
          {[0, 1].map((part) => (
            <div key={part} className='mb-8 space-y-4'>
              {[0, 1, 2, 3].map((line) => (
                <div key={line} className='bg-base-content/10 h-3 rounded-xs last:w-2/3' />
              ))}
            </div>
          ))}
        </div>
      ) : (
        <div className='px-4 pt-2'>
          <div className='bg-base-content/5 mb-4 h-9 w-3/4 max-w-sm rounded-full' />
          <div className='grid grid-cols-3 gap-4 sm:grid-cols-5 lg:grid-cols-6'>
            {[0, 1, 2, 3, 4, 5].map((slot) => (
              <div key={slot}>
                <div className='bg-base-content/10 aspect-28/41 rounded-sm' />
                <div className='bg-base-content/10 mt-3 h-2 w-3/4 rounded-xs' />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
