-- Migration 038: delete an account's payments rows with the account.
-- payments.user_id referenced auth.users with NO ACTION, so deleting anyone who
-- had bought something failed and Delete Account answered 500. Every other
-- table keyed on the user cascades; Stripe, the App Store and Google Play keep
-- their own order records.
--
-- The repo's schema does not hold the production payments table, so the owner
-- runs this by hand. Self-hosted Docker has no payments table and skips it.
-- Safe to run again.
--
-- Two transactions: adding the key locks auth.users against writes, so it is
-- added NOT VALID (no scan) and committed, and the existing rows are checked
-- after, under a lock that lets sign-ins and payments go on. The explicit
-- COMMIT keeps them apart even when the whole file is sent as one batch.

BEGIN;
DO $$
BEGIN
  IF to_regclass('public.payments') IS NULL THEN
    RETURN;
  END IF;
  ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_user_id_fkey;
  ALTER TABLE public.payments
    ADD CONSTRAINT payments_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES auth.users (id) ON DELETE CASCADE NOT VALID;
END
$$;
COMMIT;

DO $$
BEGIN
  IF to_regclass('public.payments') IS NULL THEN
    RETURN;
  END IF;
  ALTER TABLE public.payments VALIDATE CONSTRAINT payments_user_id_fkey;
END
$$;
