import clsx from 'clsx';
import React, { useCallback, useEffect, useRef, useState } from 'react';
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
import { PiDotsThreeBold } from 'react-icons/pi';

import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import { saveViewSettings } from '@/helpers/settings';
import { ViewSettings } from '@/types/book';
import { AnnotationToolbarItem, AnnotationToolType } from '@/types/annotator';
import { annotationToolButtons } from '@/app/reader/components/annotator/AnnotationTools';
import {
  ALL_ANNOTATION_TOOL_TYPES,
  getAvailableToolTypes,
  getMoreToolTypes,
  getToolbarItems,
  getToolbarToolTypes,
  addToolToToolbar,
  removeToolFromToolbar,
  reorderToolbar,
} from '@/utils/annotationToolbar';
import { canShareText } from '@/utils/share';
import { isSystemDictionarySupported } from '@/services/dictionaries/systemDictionary';
import Dropdown from '@/components/Dropdown';
import Menu from '@/components/Menu';
import MenuItem from '@/components/MenuItem';
import SubPageHeader from './SubPageHeader';

type ZoneId = 'toolbar' | 'more' | 'available';
type ZoneItems = Record<ZoneId, string[]>;

const isZone = (id: string): id is ZoneId =>
  id === 'toolbar' || id === 'more' || id === 'available';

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
  zone: ZoneId;
  /** The rows a tool can be in, by their labels. */
  zoneLabels: Record<ZoneId, string>;
  onMove: (to: ZoneId) => void;
}

const ToolChip: React.FC<ToolChipProps> = ({ id, label, zone, zoneLabels, onMove }) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [alignEnd, setAlignEnd] = useState(false);
  const chipRef = useRef<HTMLDivElement | null>(null);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
    // The menu is drawn in the chip: a drag from it would take the chip along.
    disabled: menuOpen,
  });
  // The settings page scrolls, and cuts off a menu that passes its edge.
  useEffect(() => {
    if (!menuOpen) return;
    chipRef.current
      ?.querySelector('.dropdown-content')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [menuOpen]);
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
  const className = clsx(
    'flex cursor-grab touch-none select-none items-center active:cursor-grabbing',
    {
      // Mirror the live toolbar's AnnotationToolButton: icon-only 32×32.
      // A separator keeps the same box, the 32px hit target DESIGN.md
      // asks for, though it draws only a line.
      toolbar:
        'h-8 min-h-8 w-8 justify-center rounded-md p-0 not-eink:hover:bg-base-200 eink:hover:border',
      // Mirror a row of the live More panel.
      more: 'min-h-11 w-full gap-2 rounded-md px-2 text-start text-sm leading-tight not-eink:hover:bg-base-200 eink:hover:border sm:min-h-9',
      // Available tools are labeled so they're identifiable off the bar.
      available:
        'eink-bordered border-base-300 bg-base-100 gap-1.5 rounded-md border px-2.5 py-1.5 text-sm',
    }[zone],
    isDragging && 'shadow-lg',
  );
  const content = (
    <>
      {Icon ? <Icon className={zone === 'toolbar' ? undefined : 'h-4 w-4 shrink-0'} /> : null}
      {zone === 'toolbar' ? null : (
        <span
          className={zone === 'more' ? 'min-w-0 [overflow-wrap:anywhere]' : 'whitespace-nowrap'}
        >
          {label}
        </span>
      )}
    </>
  );

  // Press-and-drag = reorder/move (the sensors' activation constraints tell it
  // from a tap). A tap keeps the action usable on e-ink and for keyboard/AT
  // users where drag is impractical: a separator, which only the toolbar takes,
  // moves at once, and a tool asks where to.
  if (item === 'separator') {
    return (
      <button
        ref={setNodeRef}
        type='button'
        style={style}
        onClick={() => onMove(zone === 'toolbar' ? 'available' : 'toolbar')}
        className={className}
        aria-label={label}
        title={label}
        {...attributes}
        {...listeners}
      >
        {content}
      </button>
    );
  }

  const handleToggle = (open: boolean) => {
    const chip = chipRef.current;
    const page = chip?.closest('[data-toolbar-customizer]');
    if (open && chip && page) {
      // Open toward the middle of the page, which cuts off what passes its side.
      const middle = (el: Element) => {
        const { left, right } = el.getBoundingClientRect();
        return (left + right) / 2;
      };
      const isRtl = getComputedStyle(chip).direction === 'rtl';
      setAlignEnd(isRtl ? middle(chip) < middle(page) : middle(chip) > middle(page));
    }
    setMenuOpen(open);
  };
  return (
    <div
      ref={(node) => {
        chipRef.current = node;
        setNodeRef(node);
      }}
      style={style}
      className='min-w-0'
      {...listeners}
    >
      <Dropdown
        label={label}
        containerClassName='*:min-w-0 *:grow'
        buttonClassName={className}
        // The last row opens up, where the page always has room.
        className={clsx(
          zone === 'available' ? 'dropdown-top' : 'dropdown-bottom',
          alignEnd && 'dropdown-end',
        )}
        toggleButton={content}
        onToggle={handleToggle}
      >
        <Menu
          className={clsx(
            'dropdown-content no-triangle z-20 w-48 shadow-2xl',
            zone === 'available' ? 'mb-10' : 'mt-1',
            !alignEnd && 'start-0',
          )}
        >
          <div className='text-base-content/70 px-2 pb-1 text-[0.85em] font-semibold'>{label}</div>
          {(Object.keys(zoneLabels) as ZoneId[]).map((to) => (
            <MenuItem
              key={to}
              label={zoneLabels[to]}
              toggled={to === zone}
              transient
              onClick={() => onMove(to)}
            />
          ))}
        </Menu>
      </Dropdown>
    </div>
  );
};

const Zone: React.FC<{
  id: ZoneId;
  label: string;
  actions?: React.ReactNode;
  items: string[];
  emptyHint: string;
  /** Drawn after the items, at a place of its own. */
  trailing?: React.ReactNode;
  renderChip: (id: string) => React.ReactNode;
}> = ({ id, label, actions, items, emptyHint, trailing, renderChip }) => {
  const { setNodeRef } = useDroppable({ id });
  const isPreview = id !== 'available';
  return (
    <div role='group' aria-label={label} className='space-y-2'>
      <div className='flex items-center justify-between gap-2'>
        <div className='text-base-content/70 text-sm font-medium'>{label}</div>
        {actions && <div className='flex shrink-0 items-center gap-1'>{actions}</div>}
      </div>
      <SortableContext items={items} strategy={rectSortingStrategy}>
        <div
          ref={setNodeRef}
          className={clsx(
            'min-h-12 items-center rounded-lg p-2',
            id === 'more' && items.length > 0
              ? 'grid w-full max-w-[360px] grid-cols-2'
              : 'flex flex-wrap gap-2',
            isPreview
              ? // A faithful preview of the real popup and its More panel, start-aligned
                // with the Available row below them. Off e-ink it mirrors Popup.tsx's
                // `.popup-container` chrome. That chrome earns its e-ink treatment
                // from `[data-eink] .popup-container` in globals.css, which this
                // plain div doesn't match — so `eink-bordered` supplies the same
                // thing here (base-100 surface, 1px base-content border) and keeps
                // the row from painting as a solid black bar (#4839).
                'eink-bordered text-base-content border font-sans not-eink:border-base-content/20 not-eink:shadow-2xl bg-base-300 theme-dark:bg-base-100'
              : 'bg-base-200/60',
            isPreview && !(id === 'more' && items.length > 0) && 'w-fit max-w-full',
            id === 'toolbar' && 'selection-popup',
          )}
        >
          {items.length === 0 ? (
            <span
              className={clsx(
                'px-1 text-sm',
                // The preview surface is theme-aware (base-300, base-100 on dark
                // themes and in e-ink), so the hint tracks base-content rather
                // than a fixed white; e-ink takes it at full opacity (#4839).
                isPreview
                  ? 'not-eink:text-base-content/50 eink:text-base-content'
                  : 'text-base-content/50',
              )}
            >
              {emptyHint}
            </span>
          ) : (
            items.map((id) => <React.Fragment key={id}>{renderChip(id)}</React.Fragment>)
          )}
          {trailing}
        </div>
      </SortableContext>
    </div>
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
  const savedMore = (canShare: boolean, canLookUpSystem: boolean) =>
    getMoreToolTypes(
      viewSettings.annotationToolbarMoreItems,
      viewSettings.annotationToolbarItems,
      canShare,
      canLookUpSystem,
    );
  const moreShownHere = savedMore(canShare, canLookUpSystem);
  const hiddenMore = savedMore(true, true).filter((type) => !moreShownHere.includes(type));

  // Gives each separator on the toolbar an id of its own, so it can be dragged.
  const separatorCount = useRef(0);
  const withSeparatorIds = (ids: string[]) =>
    ids.map((id) => (id === 'separator' ? `separator-${separatorCount.current++}` : id));
  // The hidden tools, then the separator the tray always offers.
  const trayFor = (toolbar: AnnotationToolbarItem[], more: AnnotationToolType[]): string[] => [
    ...getAvailableToolTypes(toolbar, canShare, canLookUpSystem, more),
    'separator',
  ];

  const [items, setItems] = useState<ZoneItems>(() => ({
    toolbar: withSeparatorIds(shownHere),
    more: moreShownHere,
    available: trayFor(shownHere, moreShownHere),
  }));
  // dnd-kit invokes onDragEnd with the handler captured at drag start, so the
  // closed-over `items` is stale by the time a cross-zone drag finishes. Read
  // the live value from this ref instead. Kept in sync on every render.
  const itemsRef = useRef(items);
  itemsRef.current = items;
  // Snapshot taken on drag start so an aborted drag can be fully reverted —
  // onDragOver mutates `items` live as the pointer crosses zones.
  const beforeDragRef = useRef<ZoneItems | null>(null);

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
      if (isZone(overId as string)) {
        const ids = items[overId as ZoneId];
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

  const persist = (toolbar: AnnotationToolbarItem[], more: AnnotationToolType[]) => {
    const withHidden = <T extends string>(shown: T[], hidden: T[]) => [
      ...shown,
      ...hidden.filter((type) => !shown.includes(type)),
    ];
    const save = <K extends 'annotationToolbarItems' | 'annotationToolbarMoreItems'>(
      key: K,
      value: ViewSettings[K],
    ) => saveViewSettings(envConfig, bookKey, key, value, false, true);
    save('annotationToolbarMoreItems', withHidden(more, hiddenMore));
    save('annotationToolbarItems', withHidden(toolbar, hiddenSaved));
  };

  // Commit a new arrangement: keep the user's order, recompute the available
  // tray as its canonical-order complement, and persist. A separator just taken
  // from the tray gets an id of its own, and the tray offers another.
  const commit = ({ toolbar: ids, more }: Pick<ZoneItems, 'toolbar' | 'more'>) => {
    const toolbar = withSeparatorIds(ids);
    const toolbarItems = toolbar.map(itemOf);
    const moreTools = more as AnnotationToolType[];
    setItems({ toolbar, more, available: trayFor(toolbarItems, moreTools) });
    persist(toolbarItems, moreTools);
  };

  const zoneOf = (id: string, state: ZoneItems): ZoneId | null => {
    if (isZone(id)) return id;
    if (state.toolbar.includes(id)) return 'toolbar';
    if (state.more.includes(id)) return 'more';
    if (state.available.includes(id)) return 'available';
    return null;
  };

  const moveTo = (id: string, to: ZoneId) => {
    const place = (zone: 'toolbar' | 'more') =>
      zone === to
        ? addToolToToolbar(itemsRef.current[zone], id)
        : removeToolFromToolbar(itemsRef.current[zone], id);
    commit({ toolbar: place('toolbar'), more: place('more') });
  };

  // "Add all" moves the Available tools to a row. The toolbar is rebuilt in the
  // canonical predefined order (not the user's prior arrangement); More keeps
  // its order and takes them at the end. "Clear all" empties the row.
  const addAll = (to: 'toolbar' | 'more') => {
    const { toolbar, more, available } = itemsRef.current;
    commit(
      to === 'toolbar'
        ? {
            toolbar: getToolbarToolTypes(
              ALL_ANNOTATION_TOOL_TYPES,
              canShare,
              canLookUpSystem,
            ).filter((type) => !more.includes(type)),
            more,
          }
        : { toolbar, more: [...more, ...available.filter((id) => id !== 'separator')] },
    );
  };
  const clearAll = (zone: 'toolbar' | 'more') => commit({ ...itemsRef.current, [zone]: [] });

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
      // Only the toolbar draws separators.
      if (to === 'more' && itemOf(activeId) === 'separator') return prev;
      const fromItems = prev[from].filter((t) => t !== activeId);
      const overIndex = prev[to].indexOf(overId);
      const insertAt = overIndex >= 0 ? overIndex : prev[to].length;
      const toItems = [...prev[to]];
      toItems.splice(insertAt, 0, activeId);
      return { ...prev, [from]: fromItems, [to]: toItems };
    });
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    beforeDragRef.current = null;
    const current = itemsRef.current;
    const activeId = active.id as string;
    const overId = over?.id as string | undefined;
    const zone = zoneOf(activeId, current);
    // Reorder within a row (cross-zone moves already applied in onDragOver).
    if (zone && zone !== 'available' && overId && current[zone].includes(overId)) {
      commit({ ...current, [zone]: reorderToolbar(current[zone], activeId, overId) });
      return;
    }
    commit(current);
  };

  const handleDragCancel = () => {
    if (beforeDragRef.current) setItems(beforeDragRef.current);
    beforeDragRef.current = null;
  };

  const labelOf = (id: string) => {
    const item = itemOf(id);
    return item === 'separator' ? _('Separator') : _(toolButtonOf(item)?.label ?? item);
  };
  const zoneLabels = { toolbar: _('Toolbar'), more: _('More'), available: _('Available') };
  const renderZone = (zone: ZoneId, emptyHint: string, trailing?: React.ReactNode) => (
    <Zone
      id={zone}
      label={zoneLabels[zone]}
      items={items[zone]}
      emptyHint={emptyHint}
      trailing={trailing}
      actions={
        zone !== 'available' && (
          <>
            <button
              type='button'
              className='btn btn-ghost btn-xs touch-target'
              onClick={() => addAll(zone)}
              disabled={items.available.every((id) => id === 'separator')}
            >
              {_('Add all')}
            </button>
            <button
              type='button'
              className='btn btn-ghost btn-xs touch-target'
              onClick={() => clearAll(zone)}
              disabled={items[zone].length === 0}
            >
              {_('Clear all')}
            </button>
          </>
        )
      }
      renderChip={(id) => (
        <ToolChip
          id={id}
          label={labelOf(id)}
          zone={zone}
          zoneLabels={zoneLabels}
          onMove={(to) => moveTo(id, to)}
        />
      )}
    />
  );

  return (
    <div className='w-full' data-toolbar-customizer>
      <SubPageHeader
        parentLabel={_('Behavior')}
        currentLabel={_('Customize Toolbar')}
        description={_(
          'Drag tools between the rows to show or hide them and reorder the toolbar. You can also tap a tool to move it.',
        )}
        onBack={onBack}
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
          {renderZone(
            'toolbar',
            _('No tools, drag one here'),
            // Where the live toolbar has its More button: always last.
            items.more.length > 0 && (
              <span
                aria-hidden='true'
                className='not-eink:text-base-content/50 flex h-8 w-8 items-center justify-center'
              >
                <PiDotsThreeBold />
              </span>
            ),
          )}
          {renderZone('more', _('No tools, drag one here'))}
          {renderZone('available', _('All tools are in the toolbar.'))}
        </div>
      </DndContext>
    </div>
  );
};

export default AnnotationToolbarCustomizer;
