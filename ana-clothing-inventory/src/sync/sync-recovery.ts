// Sync Recovery System
// Recovers stuck or failed syncs safely.
// Local IndexedDB ALWAYS wins. Supabase is reference only.

import { getFailedItems, resetFailedItem } from "./sync-queue";
import { db, isSupabaseConfigured } from "../db/database";

const RECOVERY_AGE_MS = 10 * 60 * 1000; // 10 minutes

/**
 * Re-queue local events that are marked `synced: false` but have NO queue row.
 *
 * Those writes were saved to IndexedDB and then lost their outbound copy (the
 * app was closed between the two writes, or a queue row was discarded). Nothing
 * would ever push them: the engine only looks at the queue, so the event stayed
 * local-only forever while the device happily displayed it. That is a silent
 * divergence between two devices, which is exactly what this pass is about.
 *
 * Local-only — no network round trip. Returns how many rows were re-queued.
 */
export async function requeueOrphanedEvents(): Promise<number> {
  if (!isSupabaseConfigured()) return 0;

  const unsynced = await db.inventory_events.filter((e) => !e.synced).toArray();
  if (unsynced.length === 0) return 0;

  const queuedIds = new Set(
    (await db.sync_queue.toArray())
      .filter((item) => item.type === "EVENT")
      .map((item) => (item.payload as { id?: string } | undefined)?.id)
      .filter((id): id is string => typeof id === "string")
  );

  const orphans = unsynced.filter((e) => !queuedIds.has(e.id));
  if (orphans.length === 0) return 0;

  await db.sync_queue.bulkAdd(
    orphans.map((event) => ({
      type: "EVENT" as const,
      payload: event,
      status: "PENDING" as const,
      retries: 0,
      created_at: Date.now(),
    }))
  );

  console.log(`[Recovery] Re-queued ${orphans.length} local event(s) missing from the queue`);
  return orphans.length;
}

/**
 * Re-queue local products and variants marked `synced: false` that have no
 * active (PENDING or FAILED) creation row in `sync_queue`.
 *
 * Without this, an unsynced product/variant that lost its queue row stayed
 * local-only forever and caused every subsequent sale/event on that variant
 * to fail in Supabase with a 23503 foreign-key violation.
 */
export async function requeueOrphanedCatalog(): Promise<number> {
  if (!isSupabaseConfigured()) return 0;

  const [unsyncedProducts, unsyncedVariants] = await Promise.all([
    db.products.filter((p) => p.synced === false).toArray(),
    db.variants.filter((v) => v.synced === false).toArray(),
  ]);

  if (unsyncedProducts.length === 0 && unsyncedVariants.length === 0) return 0;

  const activeQueue = await db.sync_queue
    .where("status")
    .anyOf("PENDING", "FAILED")
    .toArray();

  const queuedProductIds = new Set(
    activeQueue
      .filter((item) => item.type === "PRODUCT")
      .map((item) => (item.payload as { id?: string } | undefined)?.id)
      .filter((id): id is string => typeof id === "string")
  );

  const queuedVariantIds = new Set(
    activeQueue
      .filter((item) => item.type === "VARIANT")
      .map((item) => (item.payload as { id?: string } | undefined)?.id)
      .filter((id): id is string => typeof id === "string")
  );

  const now = Date.now();
  const toQueue: Array<{
    type: "PRODUCT" | "VARIANT";
    payload: unknown;
    status: "PENDING";
    retries: number;
    created_at: number;
  }> = [];

  for (const product of unsyncedProducts) {
    if (!queuedProductIds.has(product.id)) {
      toQueue.push({
        type: "PRODUCT",
        payload: product,
        status: "PENDING",
        retries: 0,
        created_at: now,
      });
    }
  }

  for (const variant of unsyncedVariants) {
    if (!queuedVariantIds.has(variant.id)) {
      toQueue.push({
        type: "VARIANT",
        payload: variant,
        status: "PENDING",
        retries: 0,
        created_at: now,
      });
    }
  }

  if (toQueue.length === 0) return 0;

  await db.sync_queue.bulkAdd(toQueue);
  console.log(`[Recovery] Re-queued ${toQueue.length} local catalog item(s) missing from the queue`);
  return toQueue.length;
}

/**
 * Re-queue any orphaned local products, variants, and events.
 */
export async function requeueOrphanedRecords(): Promise<number> {
  const catalogCount = await requeueOrphanedCatalog();
  const eventCount = await requeueOrphanedEvents();
  return catalogCount + eventCount;
}

/**
 * Re-queue FAILED items whose failure can now be self-healed by SyncEngine
 * (23503 foreign-key violations or 23505 duplicate-key retries).
 * Called once on app startup so devices stuck from an older build recover
 * automatically on reload without manual intervention.
 */
export async function requeueRecoverableFailedItems(): Promise<number> {
  const failed = await getFailedItems();
  let count = 0;
  for (const item of failed) {
    const msg = item.error_msg ?? "";
    const isFk = msg.includes("23503");
    const isDupPkey = msg.includes("23505") && !msg.toLowerCase().includes("sku");
    if ((isFk || isDupPkey) && item.id !== undefined) {
      await resetFailedItem(item.id);
      count++;
    }
  }
  if (count > 0) {
    console.log(`[Recovery] Re-queued ${count} recoverable FAILED item(s) for self-healing`);
  }
  return count;
}

/**
 * Force-retry every FAILED queue item right now.
 *
 * This is the user-facing "Retry" action: unlike retryFailedEvents(), the
 * 10-minute age gate is skipped on purpose, because someone clicking Retry has
 * already decided the failure is worth another attempt.
 */
export async function retryAllFailedItems(): Promise<number> {
  const failed = await getFailedItems();
  for (const item of failed) {
    if (item.id !== undefined) await resetFailedItem(item.id);
  }
  if (failed.length > 0) {
    console.log(`[Recovery] Re-queued ${failed.length} FAILED item(s) for another attempt`);
  }
  return failed.length;
}

/** Force-retry one specific queue item (per-row Retry in the UI). */
export async function retryFailedItem(queueId: number): Promise<void> {
  await resetFailedItem(queueId);
}

/**
 * Retry all FAILED events that are older than RECOVERY_AGE_MS.
 * Resets their retry count to 0 and moves them back to PENDING.
 *
 * Handles transient failures where the server was temporarily unavailable.
 */
export async function retryFailedEvents(): Promise<number> {
  const failed = await getFailedItems();
  const now = Date.now();
  let resetCount = 0;

  for (const item of failed) {
    if (now - item.created_at >= RECOVERY_AGE_MS) {
      await resetFailedItem(item.id!);
      resetCount++;
    }
  }

  if (resetCount > 0) {
    console.log(
      `[Recovery] Reset ${resetCount} failed item(s) back to PENDING`
    );
  }

  return resetCount;
}

/**
 * Reconcile local events with Supabase.
 * Checks for non-synced local events that are missing from Supabase
 * and requeues them.
 *
 * IMPORTANT: Local IndexedDB ALWAYS wins.
 * Never overwrites local data. Only requeues missing uploads.
 */
export async function reconcileLocalVsCloud(
  supabaseUrl?: string,
  supabaseKey?: string
): Promise<number> {
  if (!supabaseUrl || !supabaseKey) {
    console.warn("[Recovery] Supabase not configured — skipping reconciliation");
    return 0;
  }

  console.log("[Recovery] Starting reconciliation...");

  const { SupabaseClient } = await import("./supabase-client");
  const client = new SupabaseClient({
    supabaseUrl,
    supabaseKey,
    tableName: "inventory_events",
  });

  // Get local events that are NOT marked as synced
  const localEvents = await db.inventory_events
    .filter((e) => !e.synced)
    .toArray();

  if (localEvents.length === 0) {
    console.log("[Recovery] All local events are synced — nothing to reconcile");
    return 0;
  }

  // Pull all remote event IDs
  const remoteEvents = await client.getEvents();
  const remoteIds = new Set(remoteEvents.map((e) => e.id));

  let requeued = 0;

  for (const localEvent of localEvents) {
    if (remoteIds.has(localEvent.id)) {
      // Event exists in Supabase but marked as not synced — fix the flag
      await db.inventory_events.update(localEvent.id, { synced: true });
      continue;
    }

    // Event is missing from Supabase — ensure a PENDING queue item exists
    const pendingItems = await db.sync_queue
      .where("status")
      .equals("PENDING")
      .toArray();

    const alreadyPending = pendingItems.some(
      (q) =>
        q.type === "EVENT" &&
        q.payload &&
        typeof q.payload === "object" &&
        "id" in (q.payload as Record<string, unknown>) &&
        (q.payload as Record<string, unknown>).id === localEvent.id
    );

    if (!alreadyPending) {
      await db.sync_queue.add({
        type: "EVENT",
        payload: localEvent,
        status: "PENDING",
        retries: 0,
        created_at: Date.now(),
      });
      requeued++;
    }
  }

  if (requeued > 0) {
    console.log(`[Recovery] Requeued ${requeued} missing event(s)`);
  }

  return requeued;
}