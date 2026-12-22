import { useState, useRef, useEffect } from 'react';
import type { ComicPanel } from '@/types/book';
import { useTranslation } from '@/hooks/useTranslation';

type Props = {
  source: string;
  initial: ComicPanel[];
  onClose: (panels?: ComicPanel[]) => void;
};

export function ComicPanels({ source, initial, onClose }: Props) {
  const _ = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const [panels, setPanels] = useState(initial);
  const [draft, setDraft] = useState<ComicPanel>();
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const point = (e: React.PointerEvent) => {
    const box = e.currentTarget.getBoundingClientRect();
    const clamp = (value: number) => Math.min(1, Math.max(0, value));
    return {
      x: clamp((e.clientX - box.left) / box.width),
      y: clamp((e.clientY - box.top) / box.height),
    };
  };
  const draw = (e: React.PointerEvent) => {
    const a = start.current;
    if (!a) return;
    const b = point(e);
    return {
      x: Math.min(a.x, b.x),
      y: Math.min(a.y, b.y),
      w: Math.abs(a.x - b.x),
      h: Math.abs(a.y - b.y),
    };
  };
  return (
    <dialog
      ref={dialog}
      aria-label={_('Mark Panels')}
      onCancel={() => onClose()}
      className='bg-base-100 text-base-content eink-bordered eink:backdrop:bg-transparent m-auto rounded-xl p-3 backdrop:bg-black/50'
    >
      <p className='pb-2 text-sm'>{_('Drag around each panel in reading order')}</p>
      <div
        className='relative mx-auto w-fit touch-none select-none'
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0) return;
          e.stopPropagation();
          e.currentTarget.setPointerCapture(e.pointerId);
          start.current = point(e);
        }}
        onPointerMove={(e) => {
          if (start.current && e.isPrimary) setDraft(draw(e));
        }}
        onPointerCancel={() => {
          start.current = null;
          setDraft(undefined);
        }}
        onPointerUp={(e) => {
          if (!e.isPrimary) return;
          const panel = draw(e);
          if (panel && panel.w > 0.01 && panel.h > 0.01) setPanels([...panels, panel]);
          start.current = null;
          setDraft(undefined);
        }}
      >
        <img
          alt={_('Current Page')}
          className='pointer-events-none max-h-[65dvh] max-w-[min(83vw,58rem)]'
          src={source}
          draggable={false}
        />
        {(draft ? [...panels, draft] : panels).map((p, i) => (
          <span
            key={i}
            className='pointer-events-none absolute border-2 border-white bg-black/20 ring-1 ring-black'
            style={{
              left: p.x * 100 + '%',
              top: p.y * 100 + '%',
              width: p.w * 100 + '%',
              height: p.h * 100 + '%',
            }}
          >
            <span className='bg-black px-1 text-white'>{i + 1}</span>
          </span>
        ))}
      </div>
      <div className='mt-2 flex justify-end gap-2'>
        <button
          className='btn btn-ghost min-h-11'
          disabled={!panels.length}
          onClick={() => setPanels(panels.slice(0, -1))}
        >
          {_('Undo')}
        </button>
        <button className='btn btn-ghost min-h-11' onClick={() => onClose()}>
          {_('Cancel')}
        </button>
        <button className='btn btn-contrast min-h-11' onClick={() => onClose(panels)}>
          {_('Save')}
        </button>
      </div>
    </dialog>
  );
}
