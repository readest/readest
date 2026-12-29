-- Install before the vocabulary API starts saving groups. Existing words stay independent.
ALTER TABLE public.vocabulary ADD COLUMN IF NOT EXISTS word_group jsonb;

-- A hint edit touches several words. If a device changes one between the
-- server's read and write, merge again instead of restoring its old state.
CREATE OR REPLACE FUNCTION public.check_vocabulary_group_edit() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.modified_at < OLD.modified_at
     OR NEW.word_group IS NULL
     OR NEW.word_group->'at' < OLD.word_group->'at'
     OR (NEW.word_group->>'id' = OLD.word_group->>'id' AND
         (NEW.word_group->'parentAt' < OLD.word_group->'parentAt'
          OR NEW.word_group->'hintAt' < OLD.word_group->'hintAt')) THEN
    RAISE EXCEPTION 'Vocabulary changed during group edit' USING ERRCODE = '40001';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS check_vocabulary_group_edit ON public.vocabulary;
CREATE TRIGGER check_vocabulary_group_edit BEFORE UPDATE ON public.vocabulary
FOR EACH ROW WHEN (OLD.word_group IS NOT NULL OR NEW.word_group IS NOT NULL)
EXECUTE FUNCTION public.check_vocabulary_group_edit();
