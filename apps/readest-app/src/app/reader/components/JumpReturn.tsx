import clsx from 'clsx';
import { useEffect, useRef, useState } from 'react';
import { MdClose } from 'react-icons/md';
import { useTranslation } from '@/hooks/useTranslation';
import { useReaderStore } from '@/store/readerStore';
import type { Insets } from '@/types/misc';
import { usePanelShown } from '../hooks/usePanelShown';
import { getFloatingRowOffset } from '../utils/ttsMiniPlayerPosition';

const RETURN_TIMEOUT_MS = 15_000;

interface JumpReturnState {
  from?: string;
  to?: string;
  forward: boolean;
}

export default function JumpReturn({
  bookKey,
  gridInsets,
}: {
  bookKey: string;
  gridInsets: Insets;
}) {
  const _ = useTranslation();
  const view = useReaderStore((s) => s.getView(bookKey));
  const viewState = useReaderStore((s) => s.viewStates[bookKey]);
  const isToolbarShown = useReaderStore((s) => s.hoveredBookKey === bookKey);
  // An open phone toolbar panel rises over the spot this control takes; the
  // progress panel has its own Go Back and Go Forward.
  const panelOpen = useReaderStore((s) => s.hoveredBookKey === bookKey && !!s.bottomBarTab);
  const isPanelShown = usePanelShown(view?.renderer);
  const [jump, setJump] = useState<JumpReturnState | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const hide = () => {
    clearTimeout(timer.current);
    setJump(null);
  };
  const show = (next: JumpReturnState) => {
    clearTimeout(timer.current);
    setJump(next);
    timer.current = setTimeout(hide, RETURN_TIMEOUT_MS);
  };

  useEffect(() => {
    if (!view) return;
    setJump(null);
    const onJump = (event: Event) => {
      if (!view.history.canGoBack) return;
      const { from, to } = (event as CustomEvent<Omit<JumpReturnState, 'forward'>>).detail;
      show({ from, to, forward: false });
    };
    view.addEventListener('reader-jump', onJump);
    view.history.addEventListener('index-change', hide);
    return () => {
      view.removeEventListener('reader-jump', onJump);
      view.history.removeEventListener('index-change', hide);
      clearTimeout(timer.current);
    };
  }, [view]);

  if (!view || !jump || viewState?.drawingEnabled || panelOpen) return null;

  // A chapter name says nothing when the jump stayed in that chapter.
  const chapter = jump.from === jump.to ? undefined : jump.forward ? jump.to : jump.from;
  const label = jump.forward ? _('Go Forward') : _('Go Back');
  const move = () => {
    const history = view.history;
    if (jump.forward ? !history.canGoForward : !history.canGoBack) {
      hide();
      return;
    }
    if (jump.forward) history.forward();
    else history.back();
    show({ ...jump, forward: !jump.forward });
  };

  return (
    <div
      role='group'
      aria-label={_('Navigation History')}
      className={clsx(
        // It moves with the Read Aloud player (see getFloatingRowOffset).
        'clear-navigation-buttons pointer-events-none absolute z-20 in-data-under-toolbar:z-0 flex justify-center transition-[bottom] duration-300',
        // Room for WholePageButton in the corner.
        isPanelShown ? 'px-18' : 'px-4',
      )}
      style={{
        left: gridInsets.left,
        right: gridInsets.right,
        bottom:
          gridInsets.bottom / 4 +
          getFloatingRowOffset(viewState?.viewSettings, {
            ttsEnabled: viewState?.ttsEnabled,
            barVisible: isToolbarShown,
          }),
      }}
    >
      <div className='bg-base-200 eink-bordered pointer-events-auto flex min-w-0 items-center rounded-full pe-2 shadow-lg'>
        {/* Plain text, not a `btn`: a hover box would fill only part of the bar. */}
        <button
          type='button'
          onClick={move}
          className='flex h-12 min-w-0 cursor-pointer items-center rounded-full ps-5 pe-3 text-sm font-semibold focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-base-content'
        >
          <span className='max-w-full shrink-0 overflow-hidden text-ellipsis whitespace-pre'>
            {chapter ? `${label} · ` : label}
          </span>
          {/* Cut at its own end, whichever direction the UI has. */}
          {chapter && (
            <span dir='auto' className='truncate'>
              {chapter}
            </span>
          )}
        </button>
        <button
          type='button'
          aria-label={_('Close')}
          onClick={hide}
          className='btn btn-ghost btn-circle touch-target hover:bg-base-300 ms-1.5 h-8 min-h-8 w-8 shrink-0 p-0'
        >
          <MdClose size={18} />
        </button>
      </div>
    </div>
  );
}
