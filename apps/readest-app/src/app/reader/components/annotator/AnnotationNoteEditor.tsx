import clsx from 'clsx';
import React, { useEffect, useRef, useState } from 'react';
import { MdClose } from 'react-icons/md';

import { useTranslation } from '@/hooks/useTranslation';
import { useEnv } from '@/context/EnvContext';
import { useFileSelector } from '@/hooks/useFileSelector';
import { eventDispatcher } from '@/utils/event';
import TextButton from '@/components/TextButton';
import TextEditor from '@/components/TextEditor';
import type { TextEditorRef } from '@/components/TextEditor';
import { NoteImageAttachment } from '@/types/book';
import {
  NOTE_IMAGE_MAX_COUNT,
  appendNoteImageRefs,
  importNoteImage,
  isNoteImageLocalOnly,
  stripNoteImageRefs,
} from '@/services/noteImages';
import { useNoteImageSrcs } from '../../hooks/useNoteImageSrcs';

interface AnnotationNoteEditorProps {
  value: string;
  attachments?: NoteImageAttachment[];
  isVertical?: boolean;
  className?: string;
  style?: React.CSSProperties;
  onSave: (note: string, attachments?: NoteImageAttachment[]) => void;
  onCancel: () => void;
}

/**
 * The note editor the "Annotate" action opens on the selection itself — hosted
 * by the toolbar popup on desktop and by NoteEditorSheet on phone-sized
 * screens. Shares `booknote-note-editor` with the sidebar's inline editor so
 * both surfaces are drivable by the same tests; only one is ever presented at
 * a time.
 *
 * Images are Markdown references (`![](attachment:<id>)`) in the stored
 * note, but the field never shows them: the draft text is stripped of
 * references and only the thumbnail strip below the field represents the
 * images. Save re-appends one reference line per surviving attachment.
 * Images are stored on this device only; the strip says so.
 */
const AnnotationNoteEditor: React.FC<AnnotationNoteEditorProps> = ({
  value,
  attachments = [],
  isVertical,
  className,
  style,
  onSave,
  onCancel,
}) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const { selectFiles } = useFileSelector(appService, _);
  const [draftText, setDraftText] = useState(() => stripNoteImageRefs(value));
  const [draftAttachments, setDraftAttachments] = useState<NoteImageAttachment[]>(attachments);
  const [attachmentsTouched, setAttachmentsTouched] = useState(false);
  const editorRef = useRef<TextEditorRef>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  // Baseline for blur auto-save: what was last stored (initially the note
  // as opened). Auto-save only fires when the draft differs from it.
  const baselineRef = useRef({
    text: stripNoteImageRefs(value),
    attachmentIds: attachments.map((attachment) => attachment.id).join(','),
  });
  const imageSrcs = useNoteImageSrcs(draftAttachments);

  const save = () => {
    baselineRef.current = {
      text: draftText,
      attachmentIds: draftAttachments.map((attachment) => attachment.id).join(','),
    };
    // Keep the no-image call shape (`onSave(text)`) so existing callers and
    // tests are unaffected. With images (existing or touched), the stored
    // text gets its reference lines back and the attachments ride along.
    if (attachmentsTouched || draftAttachments.length > 0) {
      onSave(appendNoteImageRefs(draftText, draftAttachments), draftAttachments);
    } else onSave(draftText);
  };

  // Clicking elsewhere auto-saves a changed draft; focus moving inside the
  // editor (Save / Cancel / Add Image / thumbnail remove) must not, so
  // Cancel still discards and Save never double-fires. An empty draft over
  // an empty baseline saves nothing.
  const autoSaveIfChanged = () => {
    const baseline = baselineRef.current;
    const changed =
      draftText !== baseline.text ||
      draftAttachments.map((attachment) => attachment.id).join(',') !== baseline.attachmentIds;
    if (!changed) return;
    if (!draftText.trim() && draftAttachments.length === 0 && !baseline.text.trim()) return;
    save();
  };

  const handleBlur = (event: React.FocusEvent<HTMLTextAreaElement>) => {
    if (event.relatedTarget && containerRef.current?.contains(event.relatedTarget)) return;
    autoSaveIfChanged();
  };

  // Blur alone is not enough: after the native image picker returns, focus
  // is no longer in the textarea, so clicking outside the popup fires no
  // blur and the host's dismiss treated the draft as cancelled — note and
  // placeholder highlight both vanished. Watch for the outside press
  // itself; it lands before the dismiss click, and saving first makes
  // that dismiss a no-op in the host. Presses inside the editor (Cancel
  // included) are left alone, so Cancel still discards.
  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && containerRef.current?.contains(event.target)) return;
      autoSaveIfChanged();
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
    // autoSaveIfChanged reads the current draft; rebind when it changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftText, draftAttachments]);

  const addImageFiles = async (files: (File | string)[]) => {
    if (!appService || files.length === 0) return;
    if (draftAttachments.length >= NOTE_IMAGE_MAX_COUNT) {
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: _('At most {{count}} images per note', { count: NOTE_IMAGE_MAX_COUNT }),
      });
      return;
    }
    const remaining = NOTE_IMAGE_MAX_COUNT - draftAttachments.length;
    if (files.length > remaining) {
      eventDispatcher.dispatch('toast', {
        type: 'error',
        message: _('At most {{count}} images per note', { count: NOTE_IMAGE_MAX_COUNT }),
      });
    }
    const imported: NoteImageAttachment[] = [];
    for (const file of files.slice(0, remaining)) {
      try {
        imported.push(await importNoteImage(appService, file));
      } catch {
        eventDispatcher.dispatch('toast', {
          type: 'error',
          message: _('Failed to add image. Please try again.'),
        });
      }
    }
    if (imported.length === 0) return;
    setDraftAttachments([...draftAttachments, ...imported]);
    setAttachmentsTouched(true);
  };

  const handleInsertImage = async () => {
    if (!appService) return;
    const { files, error } = await selectFiles({ type: 'images', multiple: true });
    if (error || files.length === 0) return;
    await addImageFiles(files.map((selected) => selected.file ?? selected.path!));
  };

  // Ctrl+V with an image on the clipboard adds it like the picker does;
  // plain-text paste keeps the textarea's default behavior.
  const handlePaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(event.clipboardData.files).filter((file) =>
      file.type.startsWith('image/'),
    );
    if (files.length === 0) return;
    event.preventDefault();
    void addImageFiles(files);
  };

  const handleRemoveAttachment = (id: string) => {
    setDraftAttachments(draftAttachments.filter((attachment) => attachment.id !== id));
    setAttachmentsTouched(true);
  };

  return (
    // `content` carries the responsive base font size (16 / 18.4 / 20px) that
    // `font-size-sm` inside the editor is relative to. The sidebar's row has it
    // from `li.content`; without it here the popup and sheet fell back to the
    // root 16px and rendered a size smaller than the sidebar's editor.
    <div
      ref={containerRef}
      data-testid='booknote-note-editor'
      className={clsx('content', className)}
      style={style}
    >
      {/* The host sizes this editor (a fixed popup card, or 60% of the screen
          in the sheet), so the text area takes the slack and the action row
          stays pinned to the bottom edge instead of floating under a
          content-sized textarea. */}
      <div className={clsx('flex h-full min-h-0 gap-2 p-4', isVertical ? 'flex-row' : 'flex-col')}>
        <TextEditor
          ref={editorRef}
          value={draftText}
          onChange={setDraftText}
          onSave={save}
          onEscape={onCancel}
          onPaste={handlePaste}
          onBlur={handleBlur}
          className={clsx(
            'min-h-0 flex-1 overflow-y-auto placeholder-shown:[direction:inherit]',
            isVertical && 'writing-vertical-rl',
          )}
          placeholder={_('Add Note')}
          autoResize={false}
          spellCheck={false}
          autoFocus
        />
        {draftAttachments.length > 0 && (
          <div className='flex shrink-0 items-center gap-2 overflow-x-auto' dir='ltr'>
            {draftAttachments.map((attachment) => (
              <div key={attachment.id} className='relative shrink-0'>
                {imageSrcs[attachment.id] ? (
                  <img
                    src={imageSrcs[attachment.id]}
                    alt={attachment.alt ?? attachment.filename}
                    className='h-16 w-auto max-w-32 rounded object-cover'
                  />
                ) : (
                  <div className='flex h-16 w-24 items-center justify-center rounded bg-base-200 px-1 text-center text-xs'>
                    {attachment.filename}
                  </div>
                )}
                <button
                  onClick={() => handleRemoveAttachment(attachment.id)}
                  aria-label={_('Remove image')}
                  className='absolute top-0 right-0 rounded-full bg-base-100 p-0.5 text-base-content/70'
                >
                  <MdClose size={12} />
                </button>
              </div>
            ))}
            {draftAttachments.some(isNoteImageLocalOnly) && (
              <span className='shrink-0 text-xs text-base-content/50'>{_('Local only')}</span>
            )}
          </div>
        )}
        <div className={clsx('flex shrink-0 justify-end gap-3', isVertical && 'flex-col')}>
          <TextButton
            onClick={handleInsertImage}
            disabled={!appService || draftAttachments.length >= NOTE_IMAGE_MAX_COUNT}
            className='mr-auto'
          >
            {_('Add Image')}
          </TextButton>
          <TextButton onClick={onCancel}>{_('Cancel')}</TextButton>
          <TextButton onClick={save}>{_('Save')}</TextButton>
        </div>
      </div>
    </div>
  );
};

export default AnnotationNoteEditor;
