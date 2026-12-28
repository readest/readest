import type { ViewSettings } from '@/types/book';

/** View settings that are about the book, not how a pane shows it: all its panes share them. */
export const BOOK_SETTINGS = [
  'ttsRoles',
  'proofreadRules',
  'referencePageCount',
  'xraySpoilerFree',
  'pdfCrop',
  'userStylesheet',
  'userUIStylesheet',
  'userStylesheetsUpdatedAt',
] as const satisfies (keyof ViewSettings)[];

export const pickBookSettings = (viewSettings: Partial<ViewSettings>): Partial<ViewSettings> =>
  Object.fromEntries(BOOK_SETTINGS.map((key) => [key, viewSettings[key]]));
