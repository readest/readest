-- Migration 042: vocabulary groups (#8089).
-- Apply before deploying the /api/sync/vocabulary route that saves them: the
-- route writes this column with every word.
--
-- word_group is {parent, at}: the id of the word whose hint this one shares, ''
-- once it left the group, and when that changed (epoch ms, the newer one wins).

ALTER TABLE public.vocabulary ADD COLUMN IF NOT EXISTS word_group jsonb NULL;
