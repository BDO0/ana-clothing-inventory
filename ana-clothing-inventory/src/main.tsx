import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { syncEngine, SyncEngine } from "./sync/sync-engine";
import { setSupabaseConfigured } from "./db/database";
import { setSyncConfig } from "./sync/sync-monitor";
import { startRealtimeSync } from "./sync/realtime";
import { logger } from "./lib/logger";
import "./index.css";
import App from "./App";

// Nothing is purged from the sync queue at boot any more. The old
// `cleanStalePendingItems()` call deleted PENDING writes older than 7 days,
// which silently threw away unsent inventory events on a device that had been
// offline — the exact data the queue exists to protect.

// Check if Supabase credentials are configured (e.g. via env vars or config).
// Without configuration, sync engine will skip processing and we won't
// create sync queue items for new events.
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const supabaseKey = import.meta.env.VITE_SUPABASE_KEY as string | undefined;
const hasSupabaseConfig = !!(supabaseUrl && supabaseKey);

if (hasSupabaseConfig) {
  // Configure the sync engine with Supabase credentials
  SyncEngine.getInstance({ supabaseUrl, supabaseKey });
  setSyncConfig({ supabaseUrl, supabaseKey });
  setSupabaseConfigured(true);
  logger.log("[App] Supabase configured — sync engine active");
  // Start Realtime WebSocket for instant cross-device sync (~0ms delay)
  startRealtimeSync();
} else {
  setSyncConfig(null);
  logger.log(
    "[App] Supabase not configured — running local-only. " +
    "Set VITE_SUPABASE_URL and VITE_SUPABASE_KEY env vars to enable cloud sync."
  );
}

// Start background sync engine — runs silently for the app lifetime.
// Does NOT block rendering; Supabase config is optional (local-only mode).
syncEngine.start();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>
);