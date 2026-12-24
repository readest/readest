-- Migration 040: Add `ink_meta` to book_notes
--
-- What a drawing (type = 'ink') keeps to merge stroke by stroke with a copy
-- changed on another device, beside the strokes in `ink`:
--   { erased?: { [strokeId]: epochMs }, cleared?: epochMs,
--     wrap?: { width, t }, ratio?: number }
-- NULL means an app from before stroke merging saved the drawing; its copy
-- still replaces the stored one whole when it is newer.
--
-- Apply this before deploying the web app that reads and writes the column:
-- without it, every push of a note fails.

ALTER TABLE public.book_notes
  ADD COLUMN IF NOT EXISTS ink_meta jsonb NULL;
