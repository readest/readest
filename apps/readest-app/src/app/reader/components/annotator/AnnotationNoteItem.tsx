import clsx from 'clsx';
import dayjs from 'dayjs';
import React, { useMemo } from 'react';
import { MdEdit } from 'react-icons/md';
import { BookNote } from '@/types/book';
import { useEnv } from '@/context/EnvContext';
import { useBookDataStore } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';
import { useSidebarStore } from '@/store/sidebarStore';
import { useTranslation } from '@/hooks/useTranslation';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { parseNoteMarkdown } from '../../utils/noteMarkdown';
import { useNoteImageSrcs } from '../../hooks/useNoteImageSrcs';
import { isNoteImageLocalOnly } from '@/services/noteImages';

interface AnnotationNoteItemProps {
  bookKey: string;
  note: BookNote;
  /**
   * Hands the note to the shared editor the Annotate action uses (a popup body
   * on desktop, a bottom sheet on phones) instead of editing it in place, so a
   * note is written the same way wherever the editor is opened from.
   */
  onEdit?: (note: BookNote) => void;
  isVertical: boolean;
  popupHeight: number;
  onDismiss: () => void;
}

// Same chrome as Popup's own container: without the border a dark theme's
// card has the page's colour and no edge over the page or a footnote popup.
const cardClassName = clsx(
  'popup-container rounded-lg border',
  'not-eink:border-base-content/20 not-eink:shadow-2xl',
  'bg-base-300 theme-dark:bg-base-100',
);

const AnnotationNoteItem: React.FC<AnnotationNoteItemProps> = ({
  bookKey,
  note,
  onEdit,
  isVertical,
  popupHeight,
  onDismiss,
}) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const getConfig = useBookDataStore((s) => s.getConfig);
  const setConfig = useBookDataStore((s) => s.setConfig);
  const { setHoveredBookKey } = useReaderStore();
  const { setSideBarVisible, setSideBarBookKey } = useSidebarStore();
  const size16 = useResponsiveSize(16);
  // Same parser (and sanitizer) as the sidebar so a note previews identically
  // in both places (#5785); cached because the popup re-renders on every
  // reposition and parsing long notes is not free.
  const imageSrcs = useNoteImageSrcs(note.attachments);
  const noteHtml = useMemo(
    () =>
      note.note || note.attachments?.length
        ? parseNoteMarkdown(note.note, imageSrcs, (alt) =>
            alt ? _('[Image: {{alt}}]', { alt }) : _('[Image]'),
          )
        : '',
    [note.note, note.attachments, imageSrcs, _],
  );
  // A note with images but no text still has content to show.
  const hasNoteContent = !!note.note || (note.attachments?.length ?? 0) > 0;
  const hasLocalOnlyImages = (note.attachments ?? []).some(isNoteImageLocalOnly);

  const cardStyle = isVertical
    ? { minWidth: 'max-content', height: `${popupHeight}px`, maxHeight: `${popupHeight}px` }
    : {};

  const handleShowAnnotation = () => {
    if (!note.id) return;

    if (appService?.isMobile) {
      onDismiss();
    }

    setHoveredBookKey('');
    setSideBarBookKey(bookKey);
    setSideBarVisible(true);
    const config = getConfig(bookKey);
    if (config?.viewSettings) {
      setConfig(bookKey, {
        viewSettings: { ...config.viewSettings, sideBarTab: 'annotations' },
      });
    }
  };

  const handleEditClick = (event: React.MouseEvent) => {
    // Editing must not also trigger the card's own click handler
    // (handleShowAnnotation), which would open the sidebar underneath it.
    event.stopPropagation();
    onEdit?.(note);
  };

  return (
    <div
      role='none'
      onClick={handleShowAnnotation}
      className={clsx(cardClassName, 'cursor-pointer transition-colors')}
      style={cardStyle}
    >
      {hasNoteContent && (
        <div
          dir='auto'
          className={clsx(
            'm-4 hyphens-auto text-justify font-sans text-sm',
            isVertical && 'writing-vertical-rl',
          )}
          style={
            isVertical ? { fontFeatureSettings: "'vrt2' 1, 'vert' 1", minWidth: 'max-content' } : {}
          }
        >
          <div className='flex flex-col justify-between gap-2'>
            <div
              className='prose prose-sm max-w-none [&_img]:max-w-full'
              dangerouslySetInnerHTML={{ __html: noteHtml }}
            />
            <div className='flex items-center justify-between gap-2'>
              <span className='text-base-content/50 text-sm sm:text-xs'>
                {dayjs(note.createdAt).fromNow()}
                {hasLocalOnlyImages && ` · ${_('Local only')}`}
              </span>
              {/* Always visible, not hover-gated: the popup is used on touch
                  devices, which have no hover state to reveal it. */}
              <button
                onClick={handleEditClick}
                className='btn btn-ghost btn-xs p-0 text-blue-500 hover:border-transparent hover:bg-transparent'
                aria-label={_('Edit')}
              >
                <MdEdit size={size16} />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default React.memo(AnnotationNoteItem);
