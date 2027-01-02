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
  onSave: (
    note: string,
    attachments?: NoteImageAttachment[],
  ) => Promise<boolean | void> | boolean | void;
  /** Called synchronously when a save starts, before pending imports land,
   * so the host can hold off dismiss-cleanup until onSave arrives. */
  onSaveStart?: () => void;
  /** Called when a save phase ends, including one that saved nothing
   * (an import that failed, a draft back at its baseline), so the host
   * can release the guard onSaveStart set. */
  onSaveEnd?: () => void;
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
  onSaveStart,
  onSaveEnd,
  onCancel,
}) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const { selectFiles } = useFileSelector(appService, _);
  const [draftText, setDraftText] = useState(() => stripNoteImageRefs(value));
  const [draftAttachments, setDraftAttachments] = useState<NoteImageAttachment[]>(attachments);
  const editorRef = useRef<TextEditorRef>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  // Refs mirror the draft so async completions (image imports, a save that
  // waited for them, a press inside the book document) always act on the
  // latest draft instead of the render they were created in.
  const draftTextRef = useRef(draftText);
  const draftAttachmentsRef = useRef(draftAttachments);
  const attachmentsTouchedRef = useRef(false);
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  const pendingImportsRef = useRef<Set<Promise<void>>>(new Set());
  const savingRef = useRef(false);
  const cancelledRef = useRef(false);
  // Baseline for blur auto-save: what was last stored (initially the note
  // as opened). Auto-save only fires when the draft differs from it.
  const baselineRef = useRef({
    text: stripNoteImageRefs(value),
    attachmentIds: attachments.map((attachment) => attachment.id).join(','),
  });
  const imageSrcs = useNoteImageSrcs(draftAttachments);

  const updateDraftText = (text: string) => {
    draftTextRef.current = text;
    setDraftText(text);
  };

  const updateDraftAttachments = (next: NoteImageAttachment[]) => {
    draftAttachmentsRef.current = next;
    setDraftAttachments(next);
    attachmentsTouchedRef.current = true;
  };

  const draftChanged = (): boolean => {
    const baseline = baselineRef.current;
    const text = draftTextRef.current;
    const currentAttachments = draftAttachmentsRef.current;
    const changed =
      text !== baseline.text ||
      currentAttachments.map((attachment) => attachment.id).join(',') !== baseline.attachmentIds;
    if (!changed) return false;
    // An empty draft over an empty baseline saves nothing — but removing
    // the last image from an image-only note is a change, even though
    // the text stays empty.
    return !(
      !text.trim() &&
      currentAttachments.length === 0 &&
      !baseline.text.trim() &&
      !baseline.attachmentIds
    );
  };

  // Whether an outside press will save (or is already saving): it must
  // not also dismiss the editor, or a failed save loses the draft.
  const willAutoSave = (): boolean =>
    !cancelledRef.current &&
    (savingRef.current || pendingImportsRef.current.size > 0 || draftChanged());

  // The save phase starts synchronously, before waiting on imports:
  // onSaveStart sets the host's guard, and a dismiss landing during the
  // wait must not clean up the placeholder this draft belongs to.
  const beginSavePhase = (): boolean => {
    if (savingRef.current || cancelledRef.current) return false;
    savingRef.current = true;
    onSaveStart?.();
    return true;
  };

  const endSavePhase = () => {
    savingRef.current = false;
    onSaveEnd?.();
  };

  const performSave = async (): Promise<boolean> => {
    // An accepted import is part of the draft: wait for it instead of
    // saving the attachment list from before it landed.
    if (pendingImportsRef.current.size > 0) {
      await Promise.allSettled([...pendingImportsRef.current]);
    }
    if (cancelledRef.current) return false;
    const text = draftTextRef.current;
    const currentAttachments = draftAttachmentsRef.current;
    // Keep the no-image call shape (`onSave(text)`) so existing callers
    // and tests are unaffected. With images (existing or touched), the
    // stored text gets its reference lines back and the attachments ride
    // along.
    const result =
      attachmentsTouchedRef.current || currentAttachments.length > 0
        ? await onSaveRef.current(appendNoteImageRefs(text, currentAttachments), currentAttachments)
        : await onSaveRef.current(text);
    // Only a successful save advances the baseline: after a failure the
    // draft still differs from what is stored, so a later outside press
    // retries instead of dismissing it as unchanged.
    if (result === false) return false;
    baselineRef.current = {
      text,
      attachmentIds: currentAttachments.map((attachment) => attachment.id).join(','),
    };
    return true;
  };

  const save = async (): Promise<boolean> => {
    if (!beginSavePhase()) return false;
    try {
      return await performSave();
    } finally {
      endSavePhase();
    }
  };

  // Clicking elsewhere auto-saves a changed draft; focus moving inside the
  // editor (Save / Cancel / Add Image / thumbnail remove) must not, so
  // Cancel still discards and Save never double-fires.
  const autoSaveIfChanged = async () => {
    if (!willAutoSave() || !beginSavePhase()) return;
    try {
      if (pendingImportsRef.current.size > 0) {
        await Promise.allSettled([...pendingImportsRef.current]);
      }
      if (cancelledRef.current || !draftChanged()) return;
      await performSave();
    } finally {
      endSavePhase();
    }
  };

  const handleBlur = (event: React.FocusEvent<HTMLTextAreaElement>) => {
    if (event.relatedTarget && containerRef.current?.contains(event.relatedTarget)) return;
    void autoSaveIfChanged();
  };

  const handleCancel = () => {
    // A save already started (it may be waiting on an import) finishes;
    // cancelling it here would strand the host's save-pending guard.
    if (savingRef.current) return;
    // Pending imports are discarded, not waited for: their files stay on
    // disk unreferenced (see Annotator's save path for why they are kept).
    cancelledRef.current = true;
    onCancelRef.current();
  };

  // Blur alone is not enough: after the native image picker returns, focus
  // is no longer in the textarea, so clicking outside the popup fires no
  // blur and the host's dismiss treated the draft as cancelled — note and
  // placeholder highlight both vanished. Watch for the outside press
  // itself; it lands before the dismiss click, and saving first makes
  // that dismiss a no-op in the host. Presses inside the editor (Cancel
  // included) are left alone, so Cancel still discards.
  //
  // A press on the book page never reaches this document (the page is an
  // iframe); it arrives as `iframe-single-click` instead. This editor
  // mounted after the text selector's dismiss handler, and dispatchSync
  // runs the newest listener first, so this handler sees the press
  // before that dismiss and can consume it while saving.
  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && containerRef.current?.contains(event.target)) return;
      void autoSaveIfChanged();
    };
    const handleBookPagePress = () => {
      // Consume the press when it triggers a save: dismissal waits for
      // the save to land (the host dismisses on success), and a failed
      // save leaves the editor and its draft up for a retry. An
      // unchanged draft dismisses as usual.
      const consume = willAutoSave();
      void autoSaveIfChanged();
      return consume;
    };
    document.addEventListener('pointerdown', handlePointerDown);
    eventDispatcher.onSync('iframe-single-click', handleBookPagePress);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      eventDispatcher.offSync('iframe-single-click', handleBookPagePress);
    };
    // autoSaveIfChanged reads the draft through refs; bind once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const addImageFiles = (files: (File | string)[]): Promise<void> => {
    if (!appService || files.length === 0) return Promise.resolve();
    const task = (async () => {
      if (draftAttachmentsRef.current.length >= NOTE_IMAGE_MAX_COUNT) {
        eventDispatcher.dispatch('toast', {
          type: 'error',
          message: _('At most {{count}} images per note', { count: NOTE_IMAGE_MAX_COUNT }),
        });
        return;
      }
      const remaining = NOTE_IMAGE_MAX_COUNT - draftAttachmentsRef.current.length;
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
      if (imported.length === 0 || cancelledRef.current) return;
      // Merge into the current draft, not the one from before the imports:
      // a removal or another import that landed meanwhile must survive.
      // The limit is rechecked here, against the current count.
      const current = draftAttachmentsRef.current;
      const room = Math.max(0, NOTE_IMAGE_MAX_COUNT - current.length);
      const accepted = imported
        .filter((attachment) => !current.some((other) => other.id === attachment.id))
        .slice(0, room);
      if (accepted.length < imported.length) {
        eventDispatcher.dispatch('toast', {
          type: 'error',
          message: _('At most {{count}} images per note', { count: NOTE_IMAGE_MAX_COUNT }),
        });
      }
      if (accepted.length > 0) updateDraftAttachments([...current, ...accepted]);
    })();
    pendingImportsRef.current.add(task);
    void task.finally(() => pendingImportsRef.current.delete(task));
    return task;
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
    updateDraftAttachments(
      draftAttachmentsRef.current.filter((attachment) => attachment.id !== id),
    );
  };

  return (
    // `content` carries the responsive base font size (16 / 18.4 / 20px) that
    // `font-size-sm` inside the editor is relative to. The sidebar's row has it
    // from `li.content`; without it here the popup and sheet fell back to the
    // root 16px and rendered a size smaller than the sidebar's editor.
    <div
      ref={containerRef}
      // Safari/WKWebView does not focus a button on press: the textarea
      // blurs with relatedTarget === null before Cancel's click fires,
      // and that blur would auto-save the draft Cancel means to discard.
      // Keeping focus where it is lets the click decide.
      onMouseDownCapture={(event) => {
        if ((event.target as Element).closest('button')) event.preventDefault();
      }}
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
          onChange={updateDraftText}
          onSave={() => void save()}
          onEscape={handleCancel}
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
          <div className='flex shrink-0 items-center gap-2 overflow-x-auto'>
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
                  className='absolute top-0 end-0 flex h-8 w-8 items-center justify-center rounded-full bg-base-100 text-base-content/70'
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
            className='me-auto min-h-8 min-w-8'
          >
            {_('Add Image')}
          </TextButton>
          <TextButton onClick={handleCancel}>{_('Cancel')}</TextButton>
          <TextButton onClick={() => void save()}>{_('Save')}</TextButton>
        </div>
      </div>
    </div>
  );
};

export default AnnotationNoteEditor;
