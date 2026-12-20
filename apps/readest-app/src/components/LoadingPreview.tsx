'use client';

import { usePathname } from 'next/navigation';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useAppLockStore } from '@/store/appLockStore';

const LaunchReady = createContext<(() => void) | null>(null);

export function useLaunchReady(ready: boolean) {
  const finish = useContext(LaunchReady);
  useEffect(() => {
    if (ready) finish?.();
  }, [ready, finish]);
}

export function revealContent(overlay: HTMLElement | null, finish: () => void) {
  if (
    !overlay?.animate ||
    !matchMedia('(prefers-reduced-motion: no-preference)').matches ||
    document.documentElement.dataset['eink'] !== 'false' ||
    !overlay.isConnected
  )
    return finish();
  const { opacity, visibility, display } = getComputedStyle(overlay);
  if (opacity === '0' || visibility === 'hidden' || display === 'none') return finish();
  overlay.style.pointerEvents = 'none';
  const fade = overlay.animate([{ opacity }, { opacity: 0 }], {
    duration: 160,
    easing: 'ease-out',
    fill: 'forwards',
  });
  void fade.finished.then(finish, finish);
}

// Keep one preview across hydration, the lock check and the route's Suspense
// boundaries. The route mounts behind it and is interactive throughout the fade.
export function LaunchPreview({ children }: { children: ReactNode }) {
  const [done, setDone] = useState(false);
  const locked = useAppLockStore((state) => state.isInitialized && !state.isUnlocked);
  const overlay = useRef<HTMLDivElement>(null);
  const path = usePathname();
  const reader = path === '/reader' || path?.startsWith('/reader/');
  const launch = path === '/' || path === '/library' || reader;
  useEffect(() => {
    if (locked || !launch) setDone(true);
  }, [locked, launch]);
  const finish = useCallback(() => revealContent(overlay.current, () => setDone(true)), []);
  return (
    <LaunchReady.Provider value={done ? null : finish}>
      {!done && !locked && launch && (
        <div
          ref={overlay}
          aria-hidden='true'
          className={`loading-preview pointer-events-none fixed inset-0 z-50 overflow-hidden ${reader ? 'reader-preview' : ''}`}
          style={{ paddingTop: 'var(--safe-area-inset-top)' }}
        >
          {reader ? (
            <div className='mx-auto max-w-2xl px-8 pt-16'>
              <div className='bg-current/10 mb-8 h-6 w-3/5 rounded-sm' />
              {[0, 1].map((part) => (
                <div key={part} className='mb-8 space-y-4'>
                  {[0, 1, 2, 3].map((line) => (
                    <div key={line} className='bg-current/10 h-3 rounded-xs last:w-2/3' />
                  ))}
                </div>
              ))}
            </div>
          ) : (
            <div className='px-4 sm:px-2'>
              <div className='flex h-[52px] items-center sm:h-[44px] sm:px-4'>
                <div className='bg-current/10 h-9 w-3/4 max-w-sm rounded-full sm:h-7' />
              </div>
              <div className='grid grid-cols-3 gap-x-4 sm:grid-cols-4 sm:gap-x-0 md:grid-cols-6 xl:grid-cols-8 2xl:grid-cols-12'>
                {Array.from({ length: 12 }, (_, slot) => (
                  <div key={slot} className='pt-2 sm:p-4 max-sm:nth-[n+7]:hidden'>
                    <div className='bg-current/10 aspect-28/41 rounded-sm' />
                    <div className='bg-current/10 mt-3 mb-8 h-2 w-3/4 rounded-xs' />
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
      {children}
    </LaunchReady.Provider>
  );
}
