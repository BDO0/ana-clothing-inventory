// Sync Engine — hardened with batch upload, smart retry, DTO layer.
// Processes the sync_queue and pushes events to Supabase via DTO.
// Follows /docs/04-sync-engine.md
//
// Critical Rule: Sync NEVER modifies original event data.
// Only status fields (sync_queue.status, inventory_events.synced) change.

import {
  getPendingItems,
  getEventFromQueue,
  markSynced,
  markFailed,
  pruneSyncedItems,
  discardQueueItem,
} from "./sync-queue";
import {
  toDTO,
  toProductDTO,
  toVariantDTO,
  toVariantPatchDTO,
  fromProductDTO,
  fromVariantDTO,
  fromEventDTO,
  type ProductDTO,
  type VariantDTO,
  type InventoryEventDTO,
} from "./dto";
import type { VariantPatch } from "../db/models";
import {
  SupabaseClient,
  type SupabaseResponse,
  type SyncConfig,
} from "./supabase-client";
import { dispatchSyncPulled } from "./sync-events";
import {
  clearEventWatermark,
  getPullSince,
  setEventWatermark,
} from "./sync-watermark";
import {
  recordPullFailure,
  recordPullSkipped,
  recordPullSuccess,
  setSyncConfig,
} from "./sync-monitor";
import { getAuthToken, isAuthEnabled } from "../auth/auth-service";
import { logger } from "../lib/logger";

const MIN_SYNC_INTERVAL_MS = 3_000; // throttle for periodic syncs: 3 seconds

export type { SyncConfig };

/**
 * Outcome of a pull-from-cloud attempt.
 * Callers (realtime, bootstrap) can act on `reason` instead of guessing.
 */
export interface PullResult {
  ok: boolean;
  reason?: "NOT_CONFIGURED" | "OFFLINE" | "NO_SESSION" | "ERROR";
  counts?: { products: number; variants: number; events: number };
  /** Rows actually written locally (0 = cloud had nothing new for us). */
  changed?: number;
}

/**
 * Compute exponential backoff delay in milliseconds.
 * Formula: 2^retries seconds → milliseconds, capped at 5 minutes.
 */
function backoffMs(retries: number): number {
  return Math.min(2 ** retries * 1000, 5 * 60 * 1000);
}

export class SyncEngine {
  private static instance: SyncEngine | null = null;

  private config: SyncConfig;
  private client!: SupabaseClient;
  private timer: ReturnType<typeof setInterval> | null = null;
  private onlineHandler: (() => void) | null = null;
  private visibilityHandler: (() => void) | null = null;
  private running = false;
  private lastSyncTime = 0;
  private _syncing = false; // mutex: only one processQueue at a time
  private _pullInFlight: Promise<PullResult> | null = null; // dedupes concurrent pulls
  private lastBootstrapAt = 0;
  /**
   * True when the next pull must ignore the watermark: first pull of the app
   * session, after sign-in, or after an explicit "Resync from cloud".
   *
   * Why a full pull is still needed: `created_at` is the time the movement
   * HAPPENED on whichever phone recorded it, not the time it reached the
   * server. A device that was offline for a week uploads week-old events, and a
   * pure "created_at >= watermark" query would never see them again. One full
   * pull per launch (plus the manual resync) closes that hole, while the 30s
   * timer stays incremental.
   */
  private needsFullPull = true;

  private constructor(config: SyncConfig = {}) {
    this.config = {
      tableName: "inventory_events",
      ...config,
    };
    this.rebuildClient();
  }

  private rebuildClient(): void {
    this.client = new SupabaseClient(this.config);
  }

  static getInstance(config?: SyncConfig): SyncEngine {
    if (!SyncEngine.instance) {
      SyncEngine.instance = new SyncEngine(config);
    } else if (config) {
      SyncEngine.instance.config = { ...SyncEngine.instance.config, ...config };
      SyncEngine.instance.rebuildClient();
    }
    if (config?.supabaseUrl && config?.supabaseKey) {
      setSyncConfig({ supabaseUrl: config.supabaseUrl, supabaseKey: config.supabaseKey });
    }
    return SyncEngine.instance;
  }

  static resetInstance(): void {
    if (SyncEngine.instance) {
      SyncEngine.instance.stop();
      SyncEngine.instance = null;
      setSyncConfig(null);
    }
  }

  private isConfigured(): boolean {
    return !!(this.config.supabaseUrl && this.config.supabaseKey);
  }

  private isOnline(): boolean {
    return typeof navigator !== "undefined" && navigator.onLine;
  }

  /**
   * Process all PENDING items from the sync queue.
   * Groups events into batches and sends them via the Supabase client.
   */
  async processQueue(force = false): Promise<void> {
    if (!this.isConfigured()) {
      logger.warn("[Sync] Supabase not configured — skipping sync");
      return;
    }

    if (!this.isOnline()) {
      logger.log("[Sync] Offline — sync skipped");
      return;
    }

    // Mutex: prevent concurrent runs which cause FK race conditions
    if (this._syncing) {
      logger.log("[Sync] Already syncing — skipping concurrent call");
      return;
    }

    // Throttle: prevent too-frequent calls from the periodic timer.
    // force=true bypasses this (used by triggerImmediateSync after a user write).
    const now = Date.now();
    if (!force && now - this.lastSyncTime < MIN_SYNC_INTERVAL_MS) {
      logger.log("[Sync] Throttled — skipping (too soon since last sync)");
      return;
    }

    this._syncing = true;
    try {
      await this._runQueue();
    } finally {
      this._syncing = false;
      this.lastSyncTime = Date.now();
    }
  }

  private async _runQueue(): Promise<void> {
    const pending = await getPendingItems();
    if (pending.length === 0) {
      logger.log("[Sync] Queue is empty");
      return;
    }

    logger.log(`[Sync] Processing ${pending.length} pending item(s)...`);

    let synced = 0;
    let failed = 0;

    // Filter eligible items (skip ones still in backoff)
    const eligible = pending.filter((item) => {
      const delay = backoffMs(item.retries);
      return item.retries === 0 || Date.now() - item.created_at >= delay;
    });

    if (eligible.length === 0) {
      logger.log("[Sync] All items are still in backoff");
      return;
    }

    // Process strictly sequentially to preserve foreign key dependencies
    // A Product must exist before its Variant, and a Variant before an Event.
    for (const item of eligible) {
      let response: SupabaseResponse | null = null;
      let entityId = "";

      if (item.type === "PRODUCT") {
        const product = item.payload as import("../db/models").Product;
        if (!product) continue;
        entityId = product.id;
        response = await this.client.postProduct(toProductDTO(product));
      } else if (item.type === "PRODUCT_UPDATE") {
        const product = item.payload as import("../db/models").Product;
        if (!product) continue;
        entityId = product.id;
        response = await this.client.patchProduct(toProductDTO(product));
      } else if (item.type === "PRODUCT_DELETE" || item.type === "VARIANT_DELETE") {
        // Legacy rows queued by a build that still hard-deleted. Replaying them
        // would erase rows from a ledger shared by every device, and the product
        // may since have been archived instead. Drop them and say so.
        logger.warn(
          `[Sync] Discarding legacy ${item.type} item #${item.id} — archiving replaced deletes`
        );
        await discardQueueItem(item.id!);
        continue;
      } else if (item.type === "VARIANT") {
        const variant = item.payload as import("../db/models").Variant;
        if (!variant) continue;
        entityId = variant.id;
        response = await this.client.postVariant(toVariantDTO(variant));
      } else if (item.type === "VARIANT_UPDATE") {
        // Partial patch: only the fields the user actually edited. Sending the
        // whole row reverted concurrent edits made on the other device.
        const patch = item.payload as VariantPatch;
        if (!patch?.id) continue;
        entityId = patch.id;
        response = await this.client.patchVariant(toVariantPatchDTO(patch));
      } else if (item.type === "EVENT") {
        const event = getEventFromQueue(item);
        if (!event) {
          console.warn(`[Sync] Invalid payload for queue item #${item.id}`);
          continue;
        }
        entityId = event.id;
        response = await this.client.postEvent(toDTO(event));
      }

      if (!response) {
        logger.warn(`[Sync] Unknown queue item type: ${item.type}`);
        continue;
      }

      if (response.ok) {
        await markSynced(item.id!, entityId, item.type);
        synced++;
      } else {
        logger.error(`[Sync] Item ${item.id} failed: ${response.errorType} (${response.status}) - ${response.statusText}`);
        await markFailed(item.id!, response.errorType, response.statusText);
        failed++;

        // Stop processing on validation errors to prevent cascading FK failures
        if (response.errorType === "VALIDATION") {
          logger.error("[Sync] Validation error — pausing sync queue");
          break;
        }
      }
    }

    logger.log(`[Sync] Done — synced=${synced} failed=${failed}`);

    // Keep the queue bounded. Previously SYNCED rows were never removed by the
    // normal path, so sync_queue grew without limit on every device.
    if (synced > 0) {
      pruneSyncedItems().catch((err) =>
        logger.warn("[Sync] Queue prune failed:", err)
      );
    }
  }

  /**
   * Fetch the three tables independently.
   *
   * `Promise.all` discarded the tables that answered fine as soon as one failed
   * (e.g. a 500 on `variants`), so a single bad endpoint left the device stale
   * with nothing merged. With `allSettled` the healthy data still lands locally
   * while the failure is still reported loudly.
   *
   * `since` bounds the events request to the incremental window; products and
   * variants are small and are always read in full.
   */
  private async fetchAllTables(since?: number): Promise<{
    productDTOs: ProductDTO[];
    variantDTOs: VariantDTO[];
    eventDTOs: InventoryEventDTO[];
    errors: string[];
  }> {
    const results = await Promise.allSettled([
      this.client.getProducts(),
      this.client.getVariants(),
      this.client.getEvents(since === undefined ? {} : { since }),
    ]);
    const errors: string[] = [];

    const unwrap = <T,>(result: PromiseSettledResult<T[]>, table: string): T[] => {
      if (result.status === "fulfilled") return result.value;
      const reason =
        result.reason instanceof Error ? result.reason.message : String(result.reason);
      errors.push(`${table}: ${reason}`);
      return [];
    };

    return {
      productDTOs: unwrap(results[0], "products"),
      variantDTOs: unwrap(results[1], "variants"),
      eventDTOs: unwrap(results[2], "events"),
      errors,
    };
  }

  /**
   * Pull all data from Supabase if the local database is empty.
   * Used only on first run — after that, pullFromCloud() handles sync.
   */
  async hydrate(): Promise<void> {
    if (!this.isConfigured() || !this.isOnline()) return;

    // Same auth rule as pullFromCloud(): an anonymous read is an empty read.
    if (isAuthEnabled() && !getAuthToken()) {
      logger.log("[Sync] Hydration skipped — no authenticated session yet");
      return;
    }

    const { isDatabaseEmpty, hydrateDatabase } = await import("../db/database");
    const empty = await isDatabaseEmpty();
    if (!empty) {
      return; // Only hydrate if fresh/empty — otherwise use pullFromCloud()
    }

    logger.log("[Sync] Local database is empty — hydrating from cloud...");

    try {
      const { productDTOs, variantDTOs, eventDTOs, errors } = await this.fetchAllTables();
      if (errors.length === 3) throw new Error(errors.join("; "));
      if (errors.length > 0) {
        logger.warn(`[Sync] Partial hydration — ${errors.join("; ")}`);
      }

      const products = productDTOs.map(fromProductDTO);
      const variants = variantDTOs.map(fromVariantDTO);
      const events = eventDTOs.map(fromEventDTO);

      await hydrateDatabase(products, variants, events);

      // Everything in the cloud is local now — remember the newest event so the
      // first incremental pull does not download the same table again.
      let newest = 0;
      for (const event of events) if (event.created_at > newest) newest = event.created_at;
      if (newest > 0) await setEventWatermark(Math.min(newest, Date.now()));

      logger.log(`[Sync] Hydration complete: ${products.length} products, ${variants.length} variants, ${events.length} events`);
    } catch (err) {
      logger.error("[Sync] Hydration failed:", err);
    }
  }

  /**
   * Pull latest data from Supabase and merge it into the local database.
   * This is the KEY method that enables multi-device sync.
   * It runs on startup, on network reconnect, after sign-in, and on every tick.
   * Uses mergeFromCloud() which upserts — it never wipes local data.
   *
   * Returns a PullResult instead of silence: "the cloud had nothing new" and
   * "the pull is broken" used to look identical to every caller.
   */
  async pullFromCloud(): Promise<PullResult> {
    if (!this.isConfigured()) return { ok: false, reason: "NOT_CONFIGURED" };
    if (!this.isOnline()) return { ok: false, reason: "OFFLINE" };

    // Every table is protected by `auth.role() = 'authenticated'`, so an
    // anonymous GET answers `200 []`. Pulling before the session exists used to
    // look like a successful, empty pull. Wait for auth instead.
    if (isAuthEnabled() && !getAuthToken()) {
      recordPullSkipped("NO_SESSION");
      logger.log("[Sync] Pull skipped — no authenticated session yet");
      return { ok: false, reason: "NO_SESSION" };
    }

    // Dedupe: the timer, the realtime channel and visibility events can all
    // fire at once. Reuse the in-flight pull rather than hammering the API.
    if (this._pullInFlight) return this._pullInFlight;

    this._pullInFlight = this._doPull();
    try {
      return await this._pullInFlight;
    } finally {
      this._pullInFlight = null;
    }
  }

  /**
   * Full re-download of the cloud event log.
   *
   * The incremental pull only asks for events newer than the watermark. If a
   * device ever missed rows (cleared storage, a merge that failed halfway, a
   * clock that ran ahead) nothing would ever bring them back. This drops the
   * watermark and pulls everything once. Safe to repeat: mergeFromCloud only
   * inserts events whose id is missing, so it cannot duplicate rows.
   */
  async resyncFromCloud(): Promise<PullResult> {
    if (!this.isConfigured()) return { ok: false, reason: "NOT_CONFIGURED" };

    // Let an in-flight pull finish first — joining it would mean the cleared
    // watermark only takes effect on some later tick.
    if (this._pullInFlight) {
      try {
        await this._pullInFlight;
      } catch {
        // Its failure is already recorded; the full pull below will retry.
      }
    }

    await clearEventWatermark();
    this.needsFullPull = true;
    logger.log("[Sync] Full re-sync requested — watermark cleared");
    return this.pullFromCloud();
  }

  private async _doPull(): Promise<PullResult> {
    try {
      const { mergeFromCloud, isDatabaseEmpty } = await import("../db/database");

      // A wiped database is not "up to date": it must re-download everything,
      // otherwise the watermark would hide the entire history forever.
      const fullPull = this.needsFullPull || (await isDatabaseEmpty());
      if (fullPull) await clearEventWatermark();
      const since = fullPull ? undefined : await getPullSince();

      const { productDTOs, variantDTOs, eventDTOs, errors } = await this.fetchAllTables(since);
      // Nothing at all came back → the whole pull is broken.
      if (errors.length === 3) throw new Error(errors.join("; "));

      const products = productDTOs.map(fromProductDTO);
      const variants = variantDTOs.map(fromVariantDTO);
      const events = eventDTOs.map(fromEventDTO);

      const merged = await mergeFromCloud(products, variants, events);

      // Advance the watermark only if the events table answered. A failed
      // events request must not move the mark forward, or those rows are lost.
      const eventsFailed = errors.some((message) => message.startsWith("events:"));
      // The session's full pull is done — later ticks can use the cursor. A
      // failed events request keeps it armed so the next tick retries in full.
      if (!eventsFailed) this.needsFullPull = false;
      if (!eventsFailed && events.length > 0) {
        let newest = 0;
        for (const event of events) {
          if (event.created_at > newest) newest = event.created_at;
        }
        // A device with a fast clock could otherwise write a watermark in the
        // future and never see another event again.
        await setEventWatermark(Math.min(newest, Date.now()));
      }

      const counts = {
        products: products.length,
        variants: variants.length,
        events: events.length,
      };
      recordPullSuccess(counts);
      // A partial pull still saved rows, but it must never look healthy.
      if (errors.length > 0) {
        const message = `Partial pull — ${errors.join("; ")}`;
        recordPullFailure(message);
        logger.error(`[Sync] ${message}`);
        if (!import.meta.env.DEV) console.warn("[Sync] Pull from cloud partially failed:", message);
      }

      // Only notify React pages when something actually changed. Reloading on
      // every 30s tick made the ledger/analytics pages flash their skeletons.
      if (merged.changed > 0) {
        logger.log(
          `[Sync] Pull merged ${merged.changed} change(s) ` +
            `(products=${merged.products}, variants=${merged.variants}, events=${merged.events})`
        );
        dispatchSyncPulled();
      }

      logger.log(
        `[Sync] Pull complete: ${counts.products} products, ${counts.variants} variants, ${counts.events} events in cloud`
      );
      return {
        ok: errors.length === 0,
        reason: errors.length > 0 ? "ERROR" : undefined,
        counts,
        changed: merged.changed,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      recordPullFailure(message);
      logger.error("[Sync] Pull from cloud failed:", message);
      // `logger` is silent in production builds — a failing pull must still be
      // visible in the field, otherwise the app just looks "empty forever".
      if (!import.meta.env.DEV) console.warn("[Sync] Pull from cloud failed:", message);
      return { ok: false, reason: "ERROR" };
    }
  }

  /**
   * Bring this device up to date for a freshly authenticated session.
   * Called by realtime on SIGNED_IN / when the channel (re)connects.
   * Hydrates only when the local DB is empty, then pulls, then pushes.
   */
  async bootstrapForSession(): Promise<void> {
    if (!this.isConfigured() || !this.isOnline()) return;
    // Nothing to bootstrap until the session exists (RLS needs it anyway).
    if (isAuthEnabled() && !getAuthToken()) return;

    // Auth events can fire more than once per sign-in (INITIAL_SESSION +
    // SIGNED_IN). One bootstrap per 5s window is plenty.
    const now = Date.now();
    if (now - this.lastBootstrapAt < 5_000) return;
    this.lastBootstrapAt = now;

    logger.log("[Sync] Bootstrapping sync for the current session...");
    try {
      // A sign-in can mean a different account or a long time away: read the
      // cloud in full before trusting the incremental cursor.
      this.needsFullPull = true;
      await this.hydrate();
      await this.pullFromCloud();
    } finally {
      this.processQueue().catch((err) =>
        logger.warn("[Sync] Post-bootstrap push failed:", err)
      );
    }
  }

  /**
   * Full sync cycle: process queue + cleanup old synced items.
   */
  async sync(): Promise<void> {
    const { clearSyncedItems } = await import("./sync-queue");
    await this.processQueue();
    await clearSyncedItems();
  }

  /**
   * Immediately process the queue, bypassing the throttle timer.
   * Call this right after any local write so data reaches Supabase quickly
   * instead of waiting up to 30 seconds for the periodic timer.
   */
  async triggerImmediateSync(): Promise<void> {
    // If a sync is already running, wait for it to finish then run again
    // so items queued during the current sync don't get dropped.
    // Bounded wait: a hung request must not wedge every future local write.
    if (this._syncing) {
      await new Promise<void>((resolve) => {
        const startedAt = Date.now();
        const check = setInterval(() => {
          if (!this._syncing || Date.now() - startedAt > 10_000) {
            clearInterval(check);
            resolve();
          }
        }, 100);
      });
    }
    // force=true skips the throttle check completely
    await this.processQueue(true);
  }

  /**
   * Start the sync engine: register triggers and run immediately.
   * Idempotent — calling start() multiple times is safe.
   */
  start(): void {
    if (this.running) return;
    this.running = true;

    // 0. Self-heal first: a write that was saved but lost its queue row (crash
    //    between the two IndexedDB writes) would never be pushed by anything
    //    else, so it stayed local-only forever.
    void import("./sync-recovery")
      .then(({ requeueOrphanedEvents }) => requeueOrphanedEvents())
      .catch(() => {/* best effort — retried on the next cycle anyway */});

    // 1. Run on startup: hydrate empty DB first, then pull remote changes,
    //    then push any locally-pending queue items.
    this.hydrate().then(() => {
      return this.pullFromCloud();
    }).then(() => {
      this.processQueue();
    });

    // 2. Internet reconnect trigger — pull AND push when coming back online
    this.onlineHandler = () => {
      logger.log("[Sync] Network restored — pulling remote changes then pushing local queue");
      this.pullFromCloud().then(() => this.processQueue());
    };

    if (typeof window !== "undefined") {
      window.addEventListener("online", this.onlineHandler);

      // 3. Visibility change — pull when user switches back to this tab
      //    (named handler so stop() can actually detach it)
      this.visibilityHandler = () => {
        if (document.visibilityState === "visible") {
          this.pullFromCloud().then(() => this.processQueue());
        }
      };
      document.addEventListener("visibilitychange", this.visibilityHandler);
    }

    // 5. Periodic timer — every 30 seconds: pull remote changes, then push local
    this.timer = setInterval(() => {
      this.pullFromCloud().then(() => this.processQueue());
    }, 30_000);

    logger.log("[Sync] Engine started (bidirectional sync active)");
  }

  /**
   * Stop the sync engine: remove triggers and clear timer.
   */
  stop(): void {
    this.running = false;

    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }

    if (this.onlineHandler && typeof window !== "undefined") {
      window.removeEventListener("online", this.onlineHandler);
      this.onlineHandler = null;
    }

    if (this.visibilityHandler && typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.visibilityHandler);
      this.visibilityHandler = null;
    }

    logger.log("[Sync] Engine stopped");
  }
}

// Singleton instance — Supabase credentials configured via getInstance(config)
export const syncEngine = SyncEngine.getInstance();