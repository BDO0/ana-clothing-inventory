// Supabase Realtime — instant push notifications for multi-device sync.
// Subscribes to postgres_changes on all three inventory tables.
// When any remote change is detected, triggers a pullFromCloud() so the
// other device's UI updates within ~200ms instead of waiting 30 seconds.
//
// IMPORTANT (why this file is auth-aware):
// Every table is guarded by `auth.role() = 'authenticated'`. A channel joined
// *before* login connects as `anon`, so Realtime evaluates RLS as an anonymous
// user and never delivers a single postgres_changes event — while still
// reporting SUBSCRIBED. The app used to start the channel at module load, long
// before the user signed in, and never re-joined afterwards. The channel is
// therefore joined only once a session exists, and re-joined whenever the
// session/token changes so the server-side claims are current.
//
// Free tier limits: 200 concurrent connections, unlimited messages.
// This module is safe to call even if Supabase is not configured.

import { supabase } from "../auth/auth-service";
import { syncEngine } from "./sync-engine";
import { getPullSince } from "./sync-watermark";
import { logger } from "../lib/logger";

type RealtimeChannel = ReturnType<NonNullable<typeof supabase>["channel"]>;
type AuthSubscription = { unsubscribe: () => void };

let realtimeChannel: RealtimeChannel | null = null;
let authSubscription: AuthSubscription | null = null;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryAttempt = 0;
let connecting = false;
let active = false;
let oldestPendingEventMs: number | null = null;

const MAX_RETRY_DELAY_MS = 30_000;

/**
 * Debounced handler for remote changes.
 * Multiple rapid changes (e.g. product + variant + event) collapse into
 * one pull instead of three, preventing redundant network requests.
 *
 * If a remote inventory_events row arrives with a `created_at` older than our
 * incremental watermark window (e.g. another device came back online and
 * flushed delayed or backdated sales), switch the pull to full so this device
 * does not miss those rows until reload.
 */
function handleRemoteChange(payload?: { new?: Record<string, unknown> }): void {
  const rawCreatedAt = payload?.new?.created_at;
  if (typeof rawCreatedAt === "string") {
    const ms = Date.parse(rawCreatedAt);
    if (Number.isFinite(ms)) {
      oldestPendingEventMs =
        oldestPendingEventMs === null ? ms : Math.min(oldestPendingEventMs, ms);
    }
  }

  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    const oldest = oldestPendingEventMs;
    oldestPendingEventMs = null;

    void (async () => {
      if (oldest !== null) {
        const since = await getPullSince();
        if (since !== undefined && oldest < since) {
          logger.log("[Realtime] Delayed/backdated event detected — triggering full pull");
          syncEngine.markNeedsFullPull();
        }
      }
      logger.log("[Realtime] Remote change detected — pulling latest data");
      await syncEngine.pullFromCloud();
    })().catch((err) => {
      logger.warn("[Realtime] Pull failed:", err);
    });
  }, 250);
}

/** Drop the current channel. Cleared first so late callbacks are ignored. */
function teardownChannel(): void {
  const channel = realtimeChannel;
  realtimeChannel = null;
  if (channel && supabase) {
    supabase.removeChannel(channel);
  }
}

function scheduleReconnect(reason: string): void {
  if (!active || retryTimer) return;
  const delay = Math.min(1000 * 2 ** retryAttempt, MAX_RETRY_DELAY_MS);
  retryAttempt += 1;
  logger.warn(`[Realtime] ${reason} — retrying in ${Math.round(delay / 1000)}s`);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void connectChannel();
  }, delay);
}

/**
 * Join the realtime channel — only possible once we hold a session.
 * Joining with the user's JWT is what makes Realtime apply RLS as
 * `authenticated` instead of `anon`.
 */
async function connectChannel(): Promise<void> {
  if (!supabase || !active || connecting) return;
  if (realtimeChannel) return; // already connected

  connecting = true;
  try {
    const { data } = await supabase.auth.getSession();
    if (!data.session) {
      logger.log("[Realtime] No session yet — waiting for sign-in before subscribing");
      return;
    }

    teardownChannel();

    // Topic is per-user: re-joining after a logout/login must not collide with
    // the previous channel name.
    const channel = supabase.channel(`inventory-changes-${data.session.user.id}`);
    realtimeChannel = channel; // assign before subscribe → status callback can match it

    channel
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "products" },
        handleRemoteChange
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "variants" },
        handleRemoteChange
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "inventory_events" },
        handleRemoteChange
      )
      .subscribe((status) => {
        // Ignore callbacks from a channel we already replaced or stopped.
        if (realtimeChannel !== channel) return;

        if (status === "SUBSCRIBED") {
          retryAttempt = 0;
          logger.log("[Realtime] ✅ Connected — instant sync active");
          // Catch up on anything that happened while we were not subscribed.
          void syncEngine.pullFromCloud();
        } else if (
          status === "CHANNEL_ERROR" ||
          status === "TIMED_OUT" ||
          status === "CLOSED"
        ) {
          logger.warn(`[Realtime] ⚠️ Connection issue: ${status}`);
          teardownChannel();
          scheduleReconnect(status);
        } else {
          logger.log(`[Realtime] Status: ${status}`);
        }
      });
  } catch (err) {
    logger.warn("[Realtime] Failed to connect:", err);
    teardownChannel();
    scheduleReconnect("connect failed");
  } finally {
    connecting = false;
  }
}

function handleAuthStateChange(event: string): void {
  if (!active) return;

  if (event === "SIGNED_OUT") {
    // Stop listening: an anonymous socket can never receive RLS-protected rows.
    teardownChannel();
    retryAttempt = 0;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    logger.log("[Realtime] Signed out — channel closed");
    return;
  }

  if (event === "SIGNED_IN") {
    // New session: re-join with fresh claims, then catch up on data.
    teardownChannel();
    void connectChannel();
    void syncEngine.bootstrapForSession();
    return;
  }

  if (event === "TOKEN_REFRESHED") {
    // Re-join so the socket carries the new token (and its claims).
    teardownChannel();
    void connectChannel();
    return;
  }

  if (event === "INITIAL_SESSION" || event === "USER_UPDATED") {
    void connectChannel();
    if (event === "INITIAL_SESSION") void syncEngine.bootstrapForSession();
  }
}

/**
 * Start listening for real-time changes from Supabase.
 * Call once at app startup after Supabase is configured.
 *
 * The channel is NOT joined here — it is joined by connectChannel() as soon as
 * a session exists, and re-joined on sign-in / token refresh (see
 * handleAuthStateChange). Joining before login would subscribe as `anon` and
 * silently receive nothing because of RLS.
 *
 * Requires the tables to be part of the supabase_realtime publication —
 * see `supabase_realtime_publication.sql` at the repo root.
 */
export function startRealtimeSync(): void {
  if (!supabase) {
    logger.log("[Realtime] Supabase not configured — skipping realtime sync");
    return;
  }

  if (active) {
    logger.log("[Realtime] Already running");
    return;
  }

  active = true;
  retryAttempt = 0;

  const { data } = supabase.auth.onAuthStateChange((event) =>
    handleAuthStateChange(event)
  );
  authSubscription = data.subscription;

  // If a session was already restored from storage, connect now; otherwise the
  // INITIAL_SESSION / SIGNED_IN callbacks above do it right after login.
  void connectChannel();
}

/**
 * Stop the realtime subscription and the auth listener.
 */
export function stopRealtimeSync(): void {
  active = false;

  authSubscription?.unsubscribe();
  authSubscription = null;

  teardownChannel();

  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }

  logger.log("[Realtime] Stopped");
}
