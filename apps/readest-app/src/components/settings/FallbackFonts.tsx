import clsx from 'clsx';
import React from 'react';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { IoMdCloseCircleOutline } from 'react-icons/io';
import { MdDragIndicator } from 'react-icons/md';
import { getFontNameFamily } from '@/hooks/useFontPreviews';
import { useTranslation } from '@/hooks/useTranslation';
import { SettingLabel, SettingsRow } from './primitives';
import FontDropdown from './FontDropDown';

const FontRow = ({ font, onRemove }: { font: string; onRemove: () => void }) => {
  const _ = useTranslation();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: font,
  });
  const label = _(font);
  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Translate.toString(transform && { ...transform, x: 0 }),
        transition,
        opacity: isDragging ? 0.6 : 1,
      }}
      className={clsx('flex min-h-14 items-center gap-2 pe-4', isDragging && 'bg-base-200 z-10')}
    >
      <button
        type='button'
        className='touch-target btn btn-ghost btn-xs h-7 w-5 cursor-grab touch-none p-0 active:cursor-grabbing'
        aria-label={_('Drag to reorder {{label}}', { label })}
        title={_('Drag to reorder')}
        {...attributes}
        {...listeners}
      >
        <MdDragIndicator className='text-base-content/60 h-4 w-4' />
      </button>
      <SettingLabel className='min-w-0 flex-1 break-all'>{label}</SettingLabel>
      <button
        type='button'
        onClick={onRemove}
        className='touch-target btn btn-ghost btn-sm shrink-0 px-1'
        aria-label={_('Remove {{name}}', { name: label })}
        title={_('Remove')}
      >
        <IoMdCloseCircleOutline className='text-base-content/75 h-5 w-5' />
      </button>
    </div>
  );
};

interface FallbackFontsProps {
  fonts: string[];
  options: string[];
  moreOptions: string[];
  onChange: (fonts: string[]) => void;
}

/** The fonts tried, in this order, for characters that the selected fonts lack. */
const FallbackFonts: React.FC<FallbackFontsProps> = ({ fonts, options, moreOptions, onChange }) => {
  const _ = useTranslation();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const unused = (font: string) => !fonts.includes(font);

  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    onChange(arrayMove(fonts, fonts.indexOf(String(active.id)), fonts.indexOf(String(over.id))));
  };

  return (
    <>
      <SettingsRow
        label={_('Fallback Fonts')}
        description={_('Used in this order for missing characters')}
        data-setting-id='settings.font.fallbackFonts'
      >
        <div className='shrink-0'>
          <FontDropdown
            family='serif'
            placeholder={_('Add')}
            selected=''
            options={options.filter(unused).map((option) => ({ option, label: _(option) }))}
            moreOptions={moreOptions.filter(unused).map((option) => ({ option, label: option }))}
            onSelect={(font) => onChange([...fonts, font])}
            onGetFontFamily={(option, family) =>
              option ? getFontNameFamily(option, family) : 'inherit'
            }
          />
        </div>
      </SettingsRow>
      {fonts.length > 0 && (
        // One child of the card, and one of its own for the rows: DndContext adds
        // hidden elements after them, which would take a divider.
        <div>
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={handleDragEnd}
          >
            <SortableContext items={fonts} strategy={verticalListSortingStrategy}>
              <div className='divide-base-200 divide-y'>
                {fonts.map((font) => (
                  <FontRow
                    key={font}
                    font={font}
                    onRemove={() => onChange(fonts.filter((other) => other !== font))}
                  />
                ))}
              </div>
            </SortableContext>
          </DndContext>
        </div>
      )}
    </>
  );
};

export default FallbackFonts;
