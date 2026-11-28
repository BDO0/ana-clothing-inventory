// Local Database — IndexedDB via Dexie.js
// Primary source of truth. Follows /docs/03-local-database.md

import Dexie, { type Table } from "dexie";
import { v4 as uuid } from "uuid";
import { VARIANT_PATCH_FIELDS } from "./models";
import type {
  Product,
  Variant,
  InventoryEvent,
  SyncQueueItem,
  SyncMeta,
  VariantPatch,
} from "./models";
import { assertValidEvent } from "./validators";
import { getCurrentUserId } from "../auth/auth-service";

// Lazy import to avoid circular dependency — only used for immediate sync trigger
async function triggerSync(): Promise<void> {
  if (!_supabaseConfigured) return;
  const { syncEngine } = await import("../sync/sync-engine");
  syncEngine.triggerImmediateSync().catch(() => {/* silent — periodic sync will retry */});
}

// Lazy check for Supabase config — set once at startup
let _supabaseConfigured = false;
export function setSupabaseConfigured(v: boolean): void {
  _supabaseConfigured = v;
}
export function isSupabaseConfigured(): boolean {
  return _supabaseConfigured;
}

class InventoryDB extends Dexie {
  products!: Table<Product, string>;
  variants!: Table<Variant, string>;
  inventory_events!: Table<InventoryEvent, string>;
  sync_queue!: Table<SyncQueueItem, number>;
  sync_meta!: Table<SyncMeta, string>;

  constructor() {
    super("AnaClothingInventory");

    this.version(2).stores({
      products: "id, created_at",
      variants: "id, product_id, sku",
      inventory_events: "id, variant_id, created_at, type",
      sync_queue: "++id, status, created_at",
    });

    // v3 — additive only: no row is rewritten, no data is dropped.
    //   [type+created_at]       Ledger/History range reads stop scanning every
    //                           event of a type before filtering by date.
    //   [variant_id+created_at] Per-variant history pages in one index range.
    //   sync_meta               Incremental pull watermark (see sync-watermark).
    this.version(3).stores({
      products: "id, created_at",
      variants: "id, product_id, sku",
      inventory_events:
        "id, variant_id, created_at, type, [type+created_at], [variant_id+created_at]",
      sync_queue: "++id, status, created_at",
      sync_meta: "key",
    });
  }
}

export const db = new InventoryDB();

// ---------------------------------------------------------------
// Append-only event writer — NEVER update or delete events
// Rule: All writes go to IndexedDB first, then sync_queue
// ---------------------------------------------------------------

export async function isDatabaseEmpty(): Promise<boolean> {
  const productsCount = await db.products.count();
  const eventsCount = await db.inventory_events.count();
  return productsCount === 0 && eventsCount === 0;
}

export async function hydrateDatabase(
  products: Product[],
  variants: Variant[],
  events: InventoryEvent[]
): Promise<void> {
  await db.transaction("rw", db.products, db.variants, db.inventory_events, async () => {
    // Clear any existing to ensure a clean slate
    await db.products.clear();
    await db.variants.clear();
    await db.inventory_events.clear();
    
    // Inject directly without hitting the sync_queue
    if (products.length > 0) await db.products.bulkAdd(products);
    if (variants.length > 0) await db.variants.bulkAdd(variants);
    if (events.length > 0) await db.inventory_events.bulkAdd(events);
  });
}

/**
 * Result of a cloud merge — how many rows were actually written.
 * `changed === 0` means the pull brought nothing new, so the UI can skip a
 * reload (and the ledger/analytics pages don't flash their skeletons).
 */
export interface MergeResult {
  changed: number;
  products: number;
  variants: number;
  events: number;
}

/**
 * IDs of products/variants that still have an outbound write waiting in the
 * queue. Those rows must NOT be overwritten by the cloud copy, otherwise a
 * pending local edit/delete is silently reverted.
 */
function collectPendingEntityIds(items: SyncQueueItem[]): Set<string> {
  const ids = new Set<string>();
  for (const item of items) {
    // An EVENT payload's `id` is an event id, never a product/variant id.
    if (item.type === "EVENT") continue;

    const payload = item.payload as unknown;
    if (typeof payload === "string" && payload) {
      ids.add(payload);
      continue;
    }
    if (payload && typeof payload === "object") {
      const id = (payload as { id?: unknown }).id;
      if (typeof id === "string" && id) ids.add(id);
    }
  }
  return ids;
}

function sameProduct(a: Product, b: Product): boolean {
  return (
    a.name === b.name &&
    (a.category_id ?? null) === (b.category_id ?? null) &&
    (a.description ?? null) === (b.description ?? null)
  );
}

function sameVariant(a: Variant, b: Variant): boolean {
  return (
    a.product_id === b.product_id &&
    (a.size ?? null) === (b.size ?? null) &&
    (a.color ?? null) === (b.color ?? null) &&
    (a.sku ?? null) === (b.sku ?? null) &&
    (a.barcode ?? null) === (b.barcode ?? null)
  );
}

/**
 * The `archived` flag is local-only (it has no server column), so it must be
 * carried over from the local row onto every cloud copy — otherwise the next
 * pull would silently un-archive everything.
 */
function keepArchived<T extends { archived?: boolean }>(remote: T, local: T | undefined): T {
  return local?.archived ? { ...remote, archived: true } : remote;
}

/**
 * Merge remote data from Supabase into the local database using upsert (bulkPut).
 * This is safe to call at any time — it will NOT wipe local data.
 * Records from the cloud are marked synced=true.
 *
 * Two rules keep this from fighting the outbound queue:
 *  1. A product/variant with a PENDING queue item is left alone (the local
 *     version is the authoritative write that is about to be pushed).
 *  2. Everything else takes the cloud version — including rows whose `synced`
 *     flag was left false by a permanently failed push. Without rule 2 those
 *     rows were frozen forever and never received remote edits again.
 *
 * Only rows that are new or genuinely different are written, so a pull that
 * brings no news costs no IndexedDB writes.
 */
export async function mergeFromCloud(
  products: Product[],
  variants: Variant[],
  events: InventoryEvent[]
): Promise<MergeResult> {
  return db.transaction(
    "rw",
    db.products,
    db.variants,
    db.inventory_events,
    db.sync_queue,
    async () => {
      const pendingIds = collectPendingEntityIds(
        await db.sync_queue.where("status").equals("PENDING").toArray()
      );

      const localProducts = new Map(
        (await db.products.toArray()).map((p) => [p.id, p] as const)
      );
      const localVariants = new Map(
        (await db.variants.toArray()).map((v) => [v.id, v] as const)
      );

      const productsToWrite = products.filter((p) => {
        if (pendingIds.has(p.id)) return false;
        const local = localProducts.get(p.id);
        if (!local) return true;
        // Rewrite when the content differs, or when a stale synced:false flag
        // needs clearing because the row is confirmed to exist in the cloud.
        return !sameProduct(local, p) || local.synced === false;
      });

      const variantsToWrite = variants.filter((v) => {
        if (pendingIds.has(v.id)) return false;
        const local = localVariants.get(v.id);
        if (!local) return true;
        return !sameVariant(local, v) || local.synced === false;
      });

      // Events are append-only and immutable: only insert the ones we don't
      // have yet. (Previously every pull rewrote the entire event log.)
      const existingEvents = await db.inventory_events.bulkGet(
        events.map((e) => e.id)
      );
      const eventsToWrite = events.filter((_, i) => !existingEvents[i]);

      // An event that exists in the cloud is proof that its upload succeeded,
      // so clear a stale local `synced: false` flag (e.g. the app was closed
      // between the successful POST and markSynced). No row content changes,
      // so this does not trigger a UI reload.
      const staleFlags = existingEvents
        .filter((e): e is NonNullable<typeof e> => !!e && e.synced === false)
        .map((e) => e.id);

      if (productsToWrite.length > 0) {
        await db.products.bulkPut(
          productsToWrite.map((p) => keepArchived(p, localProducts.get(p.id)))
        );
      }
      if (variantsToWrite.length > 0) {
        await db.variants.bulkPut(
          variantsToWrite.map((v) => keepArchived(v, localVariants.get(v.id)))
        );
      }
      if (eventsToWrite.length > 0) await db.inventory_events.bulkPut(eventsToWrite);
      for (const id of staleFlags) {
        await db.inventory_events.update(id, { synced: true });
      }

      return {
        products: productsToWrite.length,
        variants: variantsToWrite.length,
        events: eventsToWrite.length,
        changed: productsToWrite.length + variantsToWrite.length + eventsToWrite.length,
      };
    }
  );
}

export async function appendEvent(
  event: Omit<InventoryEvent, "id" | "synced" | "created_at"> & { created_at?: number }
): Promise<void> {
  // Gate: validate before writing. A bad event = corrupted stock forever.
  assertValidEvent(event);

  const fullEvent: InventoryEvent = {
    ...event,
    id: uuid(),
    created_at: event.created_at ?? Date.now(),
    synced: false,
    user_id: getCurrentUserId() ?? undefined, // stamp the author's UUID for audit trail
  };

  await db.inventory_events.add(fullEvent);

  // Only add to sync queue if Supabase is configured.
  if (_supabaseConfigured) {
    await db.sync_queue.add({
      type: "EVENT",
      payload: fullEvent,
      status: "PENDING",
      retries: 0,
      created_at: Date.now(),
    });
    // Push to Supabase immediately instead of waiting for the 30s timer
    triggerSync();
  }
}

// ---------------------------------------------------------------
// Product helpers
// ---------------------------------------------------------------

export async function addProduct(
  product: Omit<Product, "id" | "created_at" | "synced">
): Promise<string> {
  const full: Product = {
    ...product,
    id: uuid(),
    created_at: Date.now(),
    synced: false,
  };
  await db.products.add(full);

  if (_supabaseConfigured) {
    await db.sync_queue.add({
      type: "PRODUCT",
      payload: full,
      status: "PENDING",
      retries: 0,
      created_at: Date.now(),
    });
    triggerSync();
  }

  return full.id;
}

// ---------------------------------------------------------------
// Variant helpers
// ---------------------------------------------------------------

export async function addVariant(
  variant: Omit<Variant, "id" | "synced">
): Promise<string> {
  const full: Variant = {
    ...variant,
    id: uuid(),
    synced: false,
  };
  await db.variants.add(full);

  if (_supabaseConfigured) {
    await db.sync_queue.add({
      type: "VARIANT",
      payload: full,
      status: "PENDING",
      retries: 0,
      created_at: Date.now(),
    });
    triggerSync();
  }

  return full.id;
}

export async function updateProduct(id: string, updates: Partial<Omit<Product, "id" | "created_at">>): Promise<void> {
  const product = await db.products.get(id);
  if (!product) throw new Error("Product not found");

  const updated = { ...product, ...updates, synced: false };
  await db.products.put(updated);

  if (_supabaseConfigured) {
    await db.sync_queue.add({
      type: "PRODUCT_UPDATE",
      payload: updated,
      status: "PENDING",
      retries: 0,
      created_at: Date.now(),
    });
    triggerSync();
  }
}

/**
 * Archive (or restore) a product. This is the ONLY way to retire a product:
 * a hard delete cascaded through variants and the inventory ledger, which is
 * append-only and shared with every device.
 *
 * Archiving is a local-only flag — it is deliberately not queued and does not
 * touch `synced`, so it cannot fight the pull loop.
 */
export async function archiveProduct(id: string, archived: boolean = true): Promise<void> {
  const product = await db.products.get(id);
  if (!product) throw new Error("Product not found");
  if (!!product.archived === archived) return;
  await db.products.update(id, { archived });
}

export async function updateVariant(id: string, updates: Partial<Omit<Variant, "id" | "product_id">>): Promise<void> {
  const variant = await db.variants.get(id);
  if (!variant) throw new Error("Variant not found");

  const updated = { ...variant, ...updates, synced: false };
  await db.variants.put(updated);

  if (!_supabaseConfigured) return;

  // Queue ONLY the fields the caller actually touched. Sending the whole row
  // meant a device that edited one field wrote back every other field too,
  // silently reverting concurrent edits made on the second phone.
  const patch: VariantPatch = { id };
  const normalise = (value: string | null | undefined): string | null =>
    value === undefined || value === null || value === "" ? null : value;

  for (const field of VARIANT_PATCH_FIELDS) {
    if (!(field in updates)) continue;
    const next = normalise(updates[field]);
    if (next !== normalise(variant[field])) {
      (patch as Record<string, string | null>)[field] = next;
    }
  }

  // Nothing server-visible changed (e.g. only `archived`) — no push needed.
  if (Object.keys(patch).length === 1) return;

  await db.sync_queue.add({
    type: "VARIANT_UPDATE",
    payload: patch,
    status: "PENDING",
    retries: 0,
    created_at: Date.now(),
  });
  triggerSync();
}

/**
 * Archive (or restore) a variant — see archiveProduct(). Never deletes the
 * variant's events.
 */
export async function archiveVariant(id: string, archived: boolean = true): Promise<void> {
  const variant = await db.variants.get(id);
  if (!variant) throw new Error("Variant not found");
  if (!!variant.archived === archived) return;
  await db.variants.update(id, { archived });
}