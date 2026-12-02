-- ============================================================
-- ANA Clothing Inventory — Product Phase-Out / Archive Migration
--
-- HOW TO RUN:
--   1. Go to https://supabase.com/dashboard
--   2. Open your project -> SQL Editor
--   3. Paste this entire file and click RUN
--
-- WHAT THIS DOES:
--   Adds a nullable `archived_at` timestamp column to `public.products`
--   so phased-out products sync across all devices without deleting
--   historical sales, ledger, or analytics records.
-- ============================================================

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ NULL;

CREATE INDEX IF NOT EXISTS idx_products_archived_at
  ON public.products(archived_at);
