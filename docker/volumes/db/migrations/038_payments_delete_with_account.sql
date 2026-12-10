-- Migration 038: delete an account's payments rows with the account.
-- payments.user_id referenced auth.users with NO ACTION, so deleting anyone who
-- had bought something failed and Delete Account answered 500. Every other
-- table keyed on the user cascades; Stripe, the App Store and Google Play keep
-- their own order records.
--
-- The repo's schema does not hold the production payments table, so the owner
-- runs this by hand. Self-hosted Docker has no payments table and skips it.
-- Safe to run again.

DO $$
BEGIN
  IF to_regclass('public.payments') IS NULL THEN
    RETURN;
  END IF;
  ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_user_id_fkey;
  ALTER TABLE public.payments
    ADD CONSTRAINT payments_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES auth.users (id) ON DELETE CASCADE;
END
$$;
