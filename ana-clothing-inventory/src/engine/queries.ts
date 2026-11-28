// Read-only query helpers for UI consumption.
// UI calls these — NOT the DB directly.
// These only read, never mutate. No business logic.

import { db } from "../db/database";
import type { Collection } from "dexie";
import type { EventType, Product, Variant, InventoryEvent } from "../db/models";

/**
 * Get all products, sorted by created_at descending.
 */
export async function getAllProducts(): Promise<Product[]> {
  return db.products.orderBy("created_at").reverse().toArray();
}

/**
 * Get all products, sorted alphabetically by name.
 */
export async function getAllProductsAlphabetical(): Promise<Product[]> {
  const products = await db.products.toArray();
  return products.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

/**
 * Products offered in pickers (Stock In, Sale, Return, Adjustment, History
 * filters). Archived products are excluded — they are retired, not deleted, so
 * their ledger stays readable elsewhere.
 */
export async function getSelectableProducts(): Promise<Product[]> {
  const products = await db.products.toArray();
  return products
    .filter((p) => !p.archived)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

/**
 * Variants offered in pickers for one product. Returns [] when the product
 * itself is archived, and skips archived variants.
 */
export async function getSelectableVariantsByProduct(product_id: string): Promise<Variant[]> {
  const product = await db.products.get(product_id);
  if (!product || product.archived) return [];
  const variants = await db.variants.where("product_id").equals(product_id).toArray();
  return variants
    .filter((v) => !v.archived)
    .sort((a, b) => {
      const keyA = `${a.size || ""} ${a.color || ""} ${a.sku || ""}`.trim();
      const keyB = `${b.size || ""} ${b.color || ""} ${b.sku || ""}`.trim();
      return keyA.localeCompare(keyB, undefined, { numeric: true, sensitivity: "base" });
    });
}

/**
 * Get a single product by ID.
 */
export async function getProductById(id: string): Promise<Product | undefined> {
  return db.products.get(id);
}

/**
 * Get all variants, sorted by SKU.
 *
 * Reads with `toArray()` instead of `orderBy("sku")`: an IndexedDB index does
 * not contain records that lack the indexed key, so `orderBy("sku")` silently
 * dropped every SKU-less variant (they exist — SKU is optional). That made
 * those variants invisible in the Ledger, Sales and Stock-In pickers.
 * Sorting in memory keeps the previous order for rows that do have a SKU.
 */
export async function getAllVariants(): Promise<Variant[]> {
  const variants = await db.variants.toArray();
  return variants.sort((a, b) => {
    const sa = a.sku ?? "";
    const sb = b.sku ?? "";
    if (sa < sb) return -1;
    if (sa > sb) return 1;
    return 0;
  });
}

/**
 * Get all variants for a specific product, sorted alphabetically/naturally by size, color, and SKU.
 */
export async function getVariantsByProduct(
  product_id: string
): Promise<Variant[]> {
  const variants = await db.variants.where("product_id").equals(product_id).toArray();
  return variants.sort((a, b) => {
    const keyA = `${a.size || ""} ${a.color || ""} ${a.sku || ""}`.trim();
    const keyB = `${b.size || ""} ${b.color || ""} ${b.sku || ""}`.trim();
    return keyA.localeCompare(keyB, undefined, { numeric: true, sensitivity: "base" });
  });
}

/**
 * Get a single variant by ID.
 */
export async function getVariantById(id: string): Promise<Variant | undefined> {
  return db.variants.get(id);
}

/**
 * Get recent inventory events across all variants, newest first.
 * @param limit max number of events to return
 */
export async function getRecentEvents(limit = 20): Promise<InventoryEvent[]> {
  return db.inventory_events
    .orderBy("created_at")
    .reverse()
    .limit(limit)
    .toArray();
}

// ---------------------------------------------------------------
// Filtered event reads — the History screen's read path
// ---------------------------------------------------------------

export interface EventFilter {
  /** Inclusive lower bound, epoch ms. */
  from?: number;
  /** Inclusive upper bound, epoch ms. */
  to?: number;
  /** Only this event type ("" / undefined = all types). */
  type?: EventType | "";
  /** Restrict to these variants (a product selection or one variant). */
  variantIds?: string[];
}

export interface EventWindow {
  /** Newest first, at most `limit` rows. */
  events: InventoryEvent[];
  /** How many events match the filter in total (not just the window). */
  total: number;
  /** True when the filter matches more rows than the window can hold. */
  truncated: boolean;
}

/**
 * Upper bound for one query window. A shop never needs to hold years of events
 * in memory to look at one day; when the filter matches more than this the
 * newest rows win and the UI says the window was capped.
 */
export const EVENT_WINDOW_LIMIT = 2000;

const MAX_TS = Number.MAX_SAFE_INTEGER;

function newestFirst(a: InventoryEvent, b: InventoryEvent): number {
  if (b.created_at !== a.created_at) return b.created_at - a.created_at;
  // Stable, deterministic tiebreak for events sharing a millisecond.
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/**
 * Read one window of events matching `filter`, newest first, plus the total
 * number of matches.
 *
 * Reads go through the compound indexes added in Dexie v3
 * (`[type+created_at]`, `[variant_id+created_at]`) so a date-bounded query is
 * an index range instead of a full table scan followed by a date filter.
 */
export async function queryEventWindow(
  filter: EventFilter,
  limit: number = EVENT_WINDOW_LIMIT
): Promise<EventWindow> {
  const { from, to, type, variantIds } = filter;
  const fromTs = from ?? 0;
  const toTs = to ?? MAX_TS;

  // No variant restriction → a single index range, already in date order.
  if (!variantIds || variantIds.length === 0) {
    if (type) {
      const range = db.inventory_events
        .where("[type+created_at]")
        .between([type, fromTs], [type, toTs], true, true)
        .reverse();
      return pageFromCollection(range, limit);
    }

    const byDate = db.inventory_events.where("created_at");
    const range =
      from !== undefined && to !== undefined
        ? byDate.between(from, to, true, true)
        : from !== undefined
          ? byDate.aboveOrEqual(from)
          : to !== undefined
            ? byDate.belowOrEqual(to)
            : db.inventory_events.orderBy("created_at");
    return pageFromCollection(range.reverse(), limit);
  }

  // One variant → its own index range. (variant + type is filtered in memory:
  // a single variant's log is small, and the range is already date-bounded.)
  if (variantIds.length === 1) {
    const range = db.inventory_events
      .where("[variant_id+created_at]")
      .between([variantIds[0], fromTs], [variantIds[0], toTs], true, true)
      .reverse();
    if (!type) return pageFromCollection(range, limit);
    const rows = (await range.toArray()).filter((e) => e.type === type);
    return finishWindow(rows, limit);
  }

  // Several variants (a product): merge the per-variant ranges in memory.
  const rows = (
    await db.inventory_events.where("variant_id").anyOf(variantIds).toArray()
  ).filter(
    (e) => (!type || e.type === type) && e.created_at >= fromTs && e.created_at <= toTs
  );
  return finishWindow(rows, limit);
}

async function pageFromCollection(
  range: Collection<InventoryEvent, string>,
  limit: number
): Promise<EventWindow> {
  const total = await range.count();
  if (total === 0) return { events: [], total: 0, truncated: false };
  const events = total <= limit ? await range.toArray() : await range.limit(limit).toArray();
  events.sort(newestFirst);
  return { events, total, truncated: total > events.length };
}

function finishWindow(rows: InventoryEvent[], limit: number): EventWindow {
  rows.sort(newestFirst);
  const total = rows.length;
  return { events: rows.slice(0, limit), total, truncated: total > limit };
}

/**
 * Earliest and latest event timestamp in the local database, or null when the
 * log is empty.
 */
export async function getEventDateRange(): Promise<{ min: number; max: number } | null> {
  const first = await db.inventory_events.orderBy("created_at").first();
  if (!first) return null;
  const last = await db.inventory_events.orderBy("created_at").last();
  return { min: first.created_at, max: last?.created_at ?? first.created_at };
}

/**
 * Earliest and latest SALE timestamp, or null when nothing was ever sold.
 * A ledger month picker built from this never offers empty months at the
 * edges of the shop's history.
 */
export async function getSalesDateRange(): Promise<{ min: number; max: number } | null> {
  const sales = db.inventory_events
    .where("[type+created_at]")
    .between(["SALE", 0], ["SALE", MAX_TS], true, true);
  const first = await sales.first();
  if (!first) return null;
  const last = await sales.last();
  return { min: first.created_at, max: last?.created_at ?? first.created_at };
}
