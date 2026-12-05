import { ViewSettings } from '@/types/book';

export type UserStylesheets = Pick<
  ViewSettings,
  'userStylesheet' | 'userUIStylesheet' | 'userStylesheetsUpdatedAt'
>;

/**
 * A book's own custom CSS crosses devices (#8245): it describes the book (hide
 * its images, fix its publisher's styles), not the screen. Both stylesheets move
 * on their own clock, stamped when the user applies one, because a config's
 * `updatedAt` moves with every page turn and can't say which device changed the
 * CSS last.
 *
 * Returns the remote stylesheets when the remote clock is newer, else null. A
 * remote with no clock (a client from before this, KOReader) has no say. A
 * stylesheet missing from a remote that has one matched that device's global
 * CSS (`serializeConfig` leaves it out), so it falls back to `fallback`: that is
 * how removing a book's CSS reaches the other devices.
 */
export const pickNewerUserStylesheets = (
  local: Partial<ViewSettings> | undefined,
  remote: Partial<ViewSettings> | undefined,
  fallback: Partial<ViewSettings>,
): UserStylesheets | null => {
  const remoteAt = remote?.userStylesheetsUpdatedAt ?? 0;
  if (remoteAt <= (local?.userStylesheetsUpdatedAt ?? 0)) return null;
  return {
    userStylesheet: remote?.userStylesheet ?? fallback.userStylesheet ?? '',
    userUIStylesheet: remote?.userUIStylesheet ?? fallback.userUIStylesheet ?? '',
    userStylesheetsUpdatedAt: remoteAt,
  };
};
