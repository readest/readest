import clsx from 'clsx';
import React, { useCallback, useRef, useState } from 'react';
import {
  DndContext,
  PointerSensor,
  TouchSensor,
  closestCorners,
  getFirstCollision,
  pointerWithin,
  rectIntersection,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
} from '@dnd-kit/core';
import { SortableContext, rectSortingStrategy, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';

import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { saveViewSettings } from '@/helpers/settings';
import { AnnotationToolbarItem, AnnotationToolType } from '@/types/annotator';
import { annotationToolButtons } from '@/app/reader/components/annotator/AnnotationTools';
import {
  ALL_ANNOTATION_TOOL_TYPES,
  getAvailableToolTypes,
  getToolbarItems,
  getToolbarToolTypes,
  addToolToToolbar,
  removeToolFromToolbar,
  reorderToolbar,
} from '@/utils/annotationToolbar';
import { canShareText } from '@/utils/share';
import { isSystemDictionarySupported } from '@/services/dictionaries/systemDictionary';
import SubPageHeader from './SubPageHeader';

type ZoneId = 'toolbar' | 'available';

interface AnnotationToolbarCustomizerProps {
  bookKey: string;
  onBack: () => void;
}

const toolButtonOf = (type: AnnotationToolType) =>
  annotationToolButtons.find((button) => button.type === type);

// The chips are keyed by id: a tool's type, `separator` for the one the tray
// always offers, and `separator-<n>` for each separator on the toolbar.
const itemOf = (id: string) =>
  (id.startsWith('separator') ? 'separator' : id) as AnnotationToolbarItem;

// The live toolbar's separator line, standing in for a tool's icon.
const SeparatorIcon: React.FC<{ className?: string }> = ({ className }) => (
  <span className={clsx('flex justify-center', className ?? 'h-5')}>
    <span className='bg-base-content/25 w-px' />
  </span>
);

interface ToolChipProps {
  id: string;
  label: string;
  variant: ZoneId;
  onActivate: () => void;
}

const ToolChip: React.FC<ToolChipProps> = ({ id, label, variant, onActivate }) => {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
  });
  const item = itemOf(id);
  const Icon = item === 'separator' ? SeparatorIcon : toolButtonOf(item)?.Icon;
  const style: React.CSSProperties = {
    // `transform` is a relative translate, so the chip tracks the pointer
    // correctly even though the settings dialog is a transformed container
    // (a `position: fixed` DragOverlay would be offset by that transform).
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 20 : undefined,
    opacity: isDragging ? 0.85 : 1,
  };
  const isToolbar = variant === 'toolbar';
  return (
    <button
      ref={setNodeRef}
      type='button'
      style={style}
      // Tap = move between zones; press-and-drag = reorder/move (the sensors'
      // activation constraints distinguish the two). Keeps the action usable
      // on e-ink and for keyboard/AT users where drag is impractical.
      onClick={onActivate}
      className={clsx(
        'flex cursor-grab touch-none select-none items-center active:cursor-grabbing',
        isToolbar
          ? // Mirror the live toolbar's AnnotationToolButton: icon-only 32×32.
            // A separator keeps the same box, the 32px hit target DESIGN.md
            // asks for, though it draws only a line.
            'h-8 min-h-8 w-8 justify-center rounded-md p-0 not-eink:hover:bg-base-200 eink:hover:border'
          : // Available tools are labeled so they're identifiable off the bar.
            'eink-bordered border-base-300 bg-base-100 gap-1.5 rounded-md border px-2.5 py-1.5 text-sm',
        isDragging && 'shadow-lg',
      )}
      aria-label={label}
      title={label}
      {...attributes}
      {...listeners}
    >
      {Icon ? <Icon className={isToolbar ? undefined : 'h-4 w-4 shrink-0'} /> : null}
      {isToolbar ? null : <span className='whitespace-nowrap'>{label}</span>}
    </button>
  );
};

const Zone: React.FC<{
  id: ZoneId;
  items: string[];
  emptyHint: string;
  renderChip: (id: string) => React.ReactNode;
}> = ({ id, items, emptyHint, renderChip }) => {
  const { setNodeRef } = useDroppable({ id });
  const isToolbar = id === 'toolbar';
  return (
    <SortableContext items={items} strategy={rectSortingStrategy}>
      <div
        ref={setNodeRef}
        className={clsx(
          'flex min-h-12 flex-wrap items-center gap-2 rounded-lg p-2',
          isToolbar
            ? // A faithful, content-width preview of the real popup, start-aligned
              // with the Available row below it. Off e-ink it mirrors Popup.tsx's
              // `.popup-container` chrome. That chrome earns its e-ink treatment
              // from `[data-eink] .popup-container` in globals.css, which this
              // plain div doesn't match — so `eink-bordered` supplies the same
              // thing here (base-100 surface, 1px base-content border) and keeps
              // the row from painting as a solid black bar (#4839).
              'selection-popup eink-bordered text-base-content w-fit max-w-full border font-sans not-eink:border-base-content/20 not-eink:shadow-2xl bg-base-300 theme-dark:bg-base-100'
            : 'bg-base-200/60',
        )}
      >
        {items.length === 0 ? (
          <span
            className={clsx(
              'px-1 text-sm',
              // The toolbar surface is theme-aware (base-300, base-100 on dark
              // themes and in e-ink), so the hint tracks base-content rather
              // than a fixed white; e-ink takes it at full opacity (#4839).
              isToolbar
                ? 'not-eink:text-base-content/50 eink:text-base-content'
                : 'text-base-content/50',
            )}
          >
            {emptyHint}
          </span>
        ) : (
          items.map((id) => <React.Fragment key={id}>{renderChip(id)}</React.Fragment>)
        )}
      </div>
    </SortableContext>
  );
};

const AnnotationToolbarCustomizer: React.FC<AnnotationToolbarCustomizerProps> = ({
  bookKey,
  onBack,
}) => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const { getViewSettings } = useReaderStore();
  const { settings } = useSettingsStore();
  const viewSettings = getViewSettings(bookKey) || settings.globalViewSettings;

  const canShare = canShareText(appService);
  const canLookUpSystem = isSystemDictionarySupported();

  // `share` is hidden on platforms that can't share (Windows/Linux desktop),
  // and `systemdictionary` off macOS/iOS/Android. If the user enabled one on a
  // device that offers it (e.g. their phone) and it synced here, we must not
  // drop it just because the user edits the toolbar on this device — preserve
  // it across persists so that device keeps it.
  const shownHere = getToolbarItems(viewSettings.annotationToolbarItems, canShare, canLookUpSystem);
  const hiddenSaved = getToolbarToolTypes(viewSettings.annotationToolbarItems, true, true).filter(
    (type) => !shownHere.includes(type),
  );

  // Gives each separator on the toolbar an id of its own, so it can be dragged.
  const separatorCount = useRef(0);
  const withSeparatorIds = (ids: string[]) =>
    ids.map((id) => (id === 'separator' ? `separator-${separatorCount.current++}` : id));
  // The hidden tools, then the separator the tray always offers.
  const trayFor = (toolbar: AnnotationToolbarItem[] | undefined): string[] => [
    ...getAvailableToolTypes(toolbar, canShare, canLookUpSystem),
    'separator',
  ];

  const [items, setItems] = useState<Record<ZoneId, string[]>>(() => ({
    toolbar: withSeparatorIds(shownHere),
    available: trayFor(viewSettings.annotationToolbarItems),
  }));
  // dnd-kit invokes onDragEnd with the handler captured at drag start, so the
  // closed-over `items` is stale by the time a cross-zone drag finishes. Read
  // the live value from this ref instead. Kept in sync on every render.
  const itemsRef = useRef(items);
  itemsRef.current = items;
  // Snapshot taken on drag start so an aborted drag can be fully reverted —
  // onDragOver mutates `items` live as the pointer crosses zones.
  const beforeDragRef = useRef<Record<ZoneId, string[]> | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 8 } }),
  );

  // closestCorners alone can't reliably target an empty container; prefer the
  // droppable under the pointer, and when that's a zone with items, snap to the
  // closest chip inside it. (dnd-kit multiple-containers recipe.)
  const collisionDetection: CollisionDetection = useCallback(
    (args) => {
      const pointerCollisions = pointerWithin(args);
      const collisions = pointerCollisions.length > 0 ? pointerCollisions : rectIntersection(args);
      let overId = getFirstCollision(collisions, 'id');
      if (overId == null) return [];
      if (overId === 'toolbar' || overId === 'available') {
        const ids = items[overId];
        if (ids.length > 0) {
          const inner = closestCorners({
            ...args,
            droppableContainers: args.droppableContainers.filter(
              (c) => c.id !== overId && ids.includes(c.id as string),
            ),
          });
          if (inner.length > 0) overId = inner[0]!.id;
        }
      }
      return [{ id: overId }];
    },
    [items],
  );

  const persist = (toolbar: AnnotationToolbarItem[]) => {
    const toSave = [...toolbar, ...hiddenSaved.filter((type) => !toolbar.includes(type))];
    saveViewSettings(envConfig, bookKey, 'annotationToolbarItems', toSave, false, true);
  };

  // Commit a new toolbar order: keep the user's arrangement, recompute the
  // available tray as its canonical-order complement, and persist. A separator
  // just taken from the tray gets an id of its own, and the tray offers another.
  const commit = (ids: string[]) => {
    const toolbar = withSeparatorIds(ids);
    setItems({ toolbar, available: trayFor(toolbar.map(itemOf)) });
    persist(toolbar.map(itemOf));
  };

  const zoneOf = (id: string, state: Record<ZoneId, string[]>): ZoneId | null => {
    if (id === 'toolbar' || id === 'available') return id;
    if (state.toolbar.includes(id)) return 'toolbar';
    if (state.available.includes(id)) return 'available';
    return null;
  };

  const moveToToolbar = (id: string) => commit(addToolToToolbar(itemsRef.current.toolbar, id));
  const moveToAvailable = (id: string) =>
    commit(removeToolFromToolbar(itemsRef.current.toolbar, id));

  // "Add all" rebuilds the toolbar in the canonical predefined order (not the
  // user's prior arrangement); "Clear all" empties it.
  const addAll = () =>
    commit(getToolbarToolTypes(ALL_ANNOTATION_TOOL_TYPES, canShare, canLookUpSystem));
  const clearAll = () => commit([]);

  const handleDragStart = () => {
    beforeDragRef.current = items;
  };

  // Live reparent across zones so chips reflow under the cursor.
  const handleDragOver = (event: DragOverEvent) => {
    const { active, over } = event;
    if (!over) return;
    const activeId = active.id as string;
    const overId = over.id as string;
    setItems((prev) => {
      const from = zoneOf(activeId, prev);
      const to = zoneOf(overId, prev);
      if (!from || !to || from === to) return prev;
      const fromItems = prev[from].filter((t) => t !== activeId);
      const overIndex = prev[to].indexOf(overId);
      const insertAt = overIndex >= 0 ? overIndex : prev[to].length;
      const toItems = [...prev[to]];
      toItems.splice(insertAt, 0, activeId);
      return { ...prev, [from]: fromItems, [to]: toItems } as Record<ZoneId, string[]>;
    });
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    beforeDragRef.current = null;
    const current = itemsRef.current;
    if (!over) {
      commit(current.toolbar);
      return;
    }
    const activeId = active.id as string;
    const overId = over.id as string;
    // Reorder within the toolbar (cross-zone moves already applied in onDragOver).
    if (
      current.toolbar.includes(activeId) &&
      overId !== 'toolbar' &&
      overId !== 'available' &&
      zoneOf(overId, current) === 'toolbar'
    ) {
      commit(reorderToolbar(current.toolbar, activeId, overId));
      return;
    }
    commit(current.toolbar);
  };

  const handleDragCancel = () => {
    if (beforeDragRef.current) setItems(beforeDragRef.current);
    beforeDragRef.current = null;
  };

  const labelOf = (id: string) => {
    const item = itemOf(id);
    return item === 'separator' ? _('Separator') : _(toolButtonOf(item)?.label ?? item);
  };
  const renderToolbarChip = (id: string) => (
    <ToolChip
      id={id}
      label={labelOf(id)}
      variant='toolbar'
      onActivate={() => moveToAvailable(id)}
    />
  );
  const renderAvailableChip = (id: string) => (
    <ToolChip
      id={id}
      label={labelOf(id)}
      variant='available'
      onActivate={() => moveToToolbar(id)}
    />
  );

  return (
    <div className='w-full'>
      <SubPageHeader
        parentLabel={_('Behavior')}
        currentLabel={_('Customize Toolbar')}
        description={_(
          'Drag tools between the rows to show or hide them and reorder the toolbar. You can also tap a tool to move it.',
        )}
        onBack={onBack}
        rightSlot={
          <div className='flex shrink-0 items-center gap-1'>
            <button
              type='button'
              className='btn btn-ghost btn-xs'
              onClick={addAll}
              disabled={items.available.every((id) => id === 'separator')}
            >
              {_('Add all')}
            </button>
            <button
              type='button'
              className='btn btn-ghost btn-xs'
              onClick={clearAll}
              disabled={items.toolbar.length === 0}
            >
              {_('Clear all')}
            </button>
          </div>
        }
      />
      <DndContext
        sensors={sensors}
        collisionDetection={collisionDetection}
        onDragStart={handleDragStart}
        onDragOver={handleDragOver}
        onDragEnd={handleDragEnd}
        onDragCancel={handleDragCancel}
      >
        {/* px-4 matches SubPageHeader so the zone labels align with the breadcrumb. */}
        <div className='my-4 space-y-5 px-4'>
          <div className='space-y-2'>
            <div className='text-base-content/70 text-sm font-medium'>{_('In toolbar')}</div>
            <Zone
              id='toolbar'
              items={items.toolbar}
              emptyHint={_('No tools, drag one here')}
              renderChip={renderToolbarChip}
            />
          </div>
          <div className='space-y-2'>
            <div className='text-base-content/70 text-sm font-medium'>{_('Available')}</div>
            <Zone
              id='available'
              items={items.available}
              emptyHint={_('All tools are in the toolbar.')}
              renderChip={renderAvailableChip}
            />
          </div>
        </div>
      </DndContext>
    </div>
  );
};

export default AnnotationToolbarCustomizer;
