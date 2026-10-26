-- ANA Clothing Inventory — Realtime publication setup
-- ---------------------------------------------------------------------------
-- Supabase only streams `postgres_changes` for tables that are members of the
-- `supabase_realtime` publication. Creating the tables in the SQL editor does
-- NOT add them automatically in every project, and without this the realtime
-- channel still reports SUBSCRIBED while delivering zero events — the app then
-- only syncs through its 30s polling fallback.
--
-- Run this ONCE in the Supabase SQL Editor, then verify with the query at the
-- bottom. Safe to re-run (idempotent).
-- ---------------------------------------------------------------------------

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime'
  ) THEN
    CREATE PUBLICATION supabase_realtime;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'products'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.products;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'variants'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.variants;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'inventory_events'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.inventory_events;
  END IF;
END $$;

-- For DELETE notifications the payload only carries the primary key unless the
-- replica identity is FULL. The app only needs the *notification* to trigger a
-- pull, so the default identity is sufficient — uncomment only if you need the
-- full old row in `payload.old`.
-- ALTER TABLE public.products         REPLICA IDENTITY FULL;
-- ALTER TABLE public.variants         REPLICA IDENTITY FULL;
-- ALTER TABLE public.inventory_events REPLICA IDENTITY FULL;

-- ---------------------------------------------------------------------------
-- Verification (should return 3 rows):
--   SELECT schemaname, tablename
--   FROM pg_publication_tables
--   WHERE pubname = 'supabase_realtime'
--   ORDER BY tablename;
-- ---------------------------------------------------------------------------
