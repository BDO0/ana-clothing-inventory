// Unit tests — bulk stock derivation must agree with the per-variant reader.
// getStockMap() is the performance fix for the Ledger/analytics; if it ever
// disagrees with getStock(), stock numbers become a matter of which screen you
// are looking at.
import { describe, it, expect, beforeEach } from "vitest";
import { db } from "../../src/db/database";
import { getStock, getStockMap, stockDelta } from "../../src/engine/stock-engine";
import { resetDatabase } from "../utils/testHelpers";
import type { EventType, InventoryEvent } from "../../src/db/models";

function event(
  id: string,
  variant_id: string,
  type: EventType,
  quantity: number,
  created_at = 1
): InventoryEvent {
  return { id, variant_id, type, quantity, created_at, synced: true };
}

describe("stock-engine — stockDelta", () => {
  it("adds stock in and returns, subtracts sales and adjustments", () => {
    expect(stockDelta("STOCK_IN", 5)).toBe(5);
    expect(stockDelta("RETURN", 5)).toBe(5);
    expect(stockDelta("SALE", 5)).toBe(-5);
    expect(stockDelta("ADJUSTMENT", 5)).toBe(-5);
  });
});

describe("stock-engine — getStockMap", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("is empty when there are no events", async () => {
    expect((await getStockMap()).size).toBe(0);
  });

  it("matches getStock for every variant", async () => {
    await db.inventory_events.bulkAdd([
      event("e1", "v1", "STOCK_IN", 10),
      event("e2", "v1", "SALE", 3),
      event("e3", "v1", "RETURN", 1),
      event("e4", "v1", "ADJUSTMENT", 2),
      event("e5", "v2", "STOCK_IN", 7),
      event("e6", "v2", "SALE", 7),
      event("e7", "v3", "ADJUSTMENT", 4),
    ]);

    const map = await getStockMap();

    expect(map.get("v1")).toBe(6);
    expect(map.get("v2")).toBe(0);
    expect(map.get("v3")).toBe(-4);

    for (const id of ["v1", "v2", "v3"]) {
      expect(map.get(id)).toBe(await getStock(id));
    }
  });

  it("omits variants with no events (readers must default to 0)", async () => {
    await db.inventory_events.bulkAdd([event("e1", "v1", "STOCK_IN", 4)]);

    const map = await getStockMap();
    expect(map.has("v2")).toBe(false);
    expect(map.get("v2") ?? 0).toBe(0);
    expect(await getStock("v2")).toBe(0);
  });

  it("agrees with getStock across many variants and mixed events", async () => {
    const events: InventoryEvent[] = [];
    for (let i = 0; i < 25; i++) {
      const variantId = `v${i % 5}`;
      events.push(event(`in-${i}`, variantId, "STOCK_IN", 20));
      events.push(event(`out-${i}`, variantId, "SALE", i % 7));
    }
    await db.inventory_events.bulkAdd(events);

    const map = await getStockMap();
    for (let i = 0; i < 5; i++) {
      expect(map.get(`v${i}`)).toBe(await getStock(`v${i}`));
    }
  });
});
