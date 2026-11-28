// Stock Calculation Engine
// Follows /docs/05-stock-engine.md
// Stock is DERIVED, never stored. Always recompute from events.
//
// FUTURE: Performance upgrade for 10k+ events
// 1. Cached projections: store computed stock for each variant in a
//    separate table, updated only on new events (not full recompute).
// 2. Materialized snapshots: periodically save a snapshot of stock
//    at a given timestamp, then only compute delta from that point.
// 3. The current full-recompute approach is correct but O(n) per call.
//    For now (hundreds to low-thousands of events) this is fine.

import { db } from "../db/database";
import type { EventType, InventoryEvent } from "../db/models";

/**
 * How an event changes stock. One shared definition so the derived stock can
 * never drift between `getStock`, the bulk scan and the ledger.
 *
 *   stock = sum(STOCK_IN) - sum(SALE) + sum(RETURN) - sum(ADJUSTMENT)
 *
 * ADJUSTMENT is a downward correction: the recorded quantity is what was lost.
 */
export function stockDelta(type: EventType, quantity: number): number {
  switch (type) {
    case "STOCK_IN":
    case "RETURN":
      return quantity;
    case "SALE":
    case "ADJUSTMENT":
      return -quantity;
    default:
      return 0;
  }
}

/**
 * Computes current stock for a variant by summing all its events.
 *
 * Returns 0 if no events exist for the variant.
 */
export async function getStock(variant_id: string): Promise<number> {
  const events: InventoryEvent[] = await db.inventory_events
    .where("variant_id")
    .equals(variant_id)
    .toArray();

  let stock = 0;

  for (const event of events) {
    stock += stockDelta(event.type, event.quantity);
  }

  return stock;
}

/**
 * Current stock for EVERY variant in a single pass over the event log.
 *
 * `Promise.all(variants.map(getStock))` re-scanned the whole table once per
 * variant — O(variants × events). The Ledger alone did that for every row on
 * every load, and it got slower with every sale ever recorded. One scan is
 * O(events) regardless of how many variants exist.
 *
 * Variants with no events are simply absent from the map; read with
 * `map.get(id) ?? 0`.
 */
export async function getStockMap(): Promise<Map<string, number>> {
  const stocks = new Map<string, number>();
  await db.inventory_events.each((event) => {
    stocks.set(
      event.variant_id,
      (stocks.get(event.variant_id) ?? 0) + stockDelta(event.type, event.quantity)
    );
  });
  return stocks;
}

/**
 * Returns all inventory events for a variant, ordered by created_at.
 */
export async function getEventHistory(
  variant_id: string
): Promise<InventoryEvent[]> {
  return db.inventory_events
    .where("variant_id")
    .equals(variant_id)
    .sortBy("created_at");
}