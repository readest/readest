import { useCallback, useRef } from 'react';
import type { BookNote, NoteImageAttachment } from '@/types/book';
import { useTranslation } from '@/hooks/useTranslation';
import { eventDispatcher } from '@/utils/event';
import { useEnv } from '@/context/EnvContext';
import { useSettingsStore } from '@/store/settingsStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';
import { updateBooknoteNoteText } from '@/utils/updateBooknoteNoteText';
import { applyNoteBubbleTransition, decideNoteBubbleTransition } from '../utils/annotatorUtil';

/**
 * Confirms persistence before closing the editor or updating note bubbles.
 * Failed saves restore the previous stored note and keep the draft for retry.
 */
export function useSaveBooknoteNoteText(bookKey: string) {
  const _ = useTranslation();
  const savingRef = useRef(false);
  const { envConfig } = useEnv();
  const { settings } = useSettingsStore();
  const getConfig = useBookDataStore((s) => s.getConfig);
  const saveConfig = useBookDataStore((s) => s.saveConfig);
  const updateBooknotes = useBookDataStore((s) => s.updateBooknotes);
  const { getViewsById } = useReaderStore();

  return useCallback(
    async (
      booknoteId: string,
      noteText: string,
      // When given, the note's attachments are replaced in the same save
      // (one `updatedAt` bump, one config write). `undefined` means the
      // caller did not touch the images, so they are left exactly as they
      // are; an empty array clears them.
      attachments?: readonly NoteImageAttachment[],
    ): Promise<boolean> => {
      if (savingRef.current) return false;
      savingRef.current = true;
      try {
        const config = getConfig(bookKey);
        if (!config) throw new Error('Book config unavailable');

        const previousBooknotes = config.booknotes ?? [];
        const result = updateBooknoteNoteText(previousBooknotes, booknoteId, noteText, Date.now());
        if (!result) throw new Error('Booknote unavailable');

        const updatedBooknote: BookNote =
          attachments === undefined
            ? result.updatedBooknote
            : {
                ...result.updatedBooknote,
                attachments: attachments.length ? [...attachments] : undefined,
              };
        const booknotes = result.booknotes.map((note) =>
          note === result.updatedBooknote ? updatedBooknote : note,
        );

        const updatedConfig = updateBooknotes(bookKey, booknotes);
        if (!updatedConfig) throw new Error('Booknote update failed');

        try {
          await saveConfig(envConfig, bookKey, updatedConfig, settings);
        } catch (error) {
          const latest = getConfig(bookKey)?.booknotes;
          // Restore only our optimistic edit, preserving concurrent sync/edit changes.
          // By its stamp: the note may have been given its page number since.
          const isOurs = ({ id, updatedAt }: BookNote) =>
            id === booknoteId && updatedAt === result.updatedBooknote.updatedAt;
          if (latest?.some(isOurs)) {
            const {
              note,
              updatedAt,
              attachments: previousAttachments,
            } = previousBooknotes.find((note) => note.id === booknoteId && !note.deletedAt)!;
            updateBooknotes(
              bookKey,
              latest.map((latestNote) =>
                isOurs(latestNote)
                  ? { ...latestNote, note, updatedAt, attachments: previousAttachments }
                  : latestNote,
              ),
            );
          }
          throw error;
        }

        const transition = decideNoteBubbleTransition(
          result.previousNoteText,
          updatedBooknote.note,
        );
        applyNoteBubbleTransition(
          getViewsById(bookKey.split('-')[0]!),
          updatedBooknote,
          transition,
        );
        return true;
      } catch {
        eventDispatcher.dispatch('toast', {
          type: 'error',
          message: _('Failed to save note. Please try again.'),
        });
        return false;
      } finally {
        savingRef.current = false;
      }
    },
    [bookKey, envConfig, settings, getConfig, saveConfig, updateBooknotes, getViewsById, _],
  );
}
