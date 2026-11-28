// Integration tests — the History screen's read path.
// These lock in the two promises the paging UI makes: the range really bounds
// the rows, and "Showing X of Y" reports the true total while the window is
// capped.
import { describe, it, expect, beforeEach } from "vitest";
import { db } from "../../src/db/database";
import {
  queryEventWindow,
  getSalesDateRange,
  getEventDateRange,
} from "../../src/engine/queries";
import { resetDatabase } from "../utils/testHelpers";
import type { EventType, InventoryEvent } from "../../src/db/models";

/** 1 Nov 2026, 09:00 local time. */
const FIRST_DAY = new Date(2026, 10, 1, 9, 0, 0).getTime();

function at(dayOffset: number, hour = 9): number {
  return new Date(2026, 10, 1 + dayOffset, hour, 0, 0).getTime();
}

function makeEvent(
  id: string,
  variant_id: string,
  type: EventType,
  created_at: number,
  quantity = 1
): InventoryEvent {
  return { id, variant_id, type, quantity, created_at, synced: true };
}

describe("queries — queryEventWindow", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("returns only events inside the requested range", async () => {
    await db.inventory_events.bulkAdd([
      makeEvent("oct", "v1", "SALE", new Date(2026, 9, 31, 12).getTime()),
      makeEvent("nov1", "v1", "SALE", at(0)),
      makeEvent("nov2", "v1", "SALE", at(1)),
      makeEvent("dec", "v1", "SALE", new Date(2026, 11, 1, 12).getTime()),
    ]);

    const window = await queryEventWindow({
      from: new Date(2026, 10, 1).getTime(),
      to: new Date(2026, 10, 1, 23, 59, 59, 999).getTime(),
    });

    expect(window.total).toBe(1);
    expect(window.events.map((event) => event.id)).toEqual(["nov1"]);
    expect(window.truncated).toBe(false);
  });

  it("orders newest first and reports the true total when the window is capped", async () => {
    const events: InventoryEvent[] = [];
    for (let day = 0; day < 60; day++) {
      events.push(makeEvent(`e${day}`, "v1", "SALE", at(day), day + 1));
    }
    await db.inventory_events.bulkAdd(events);

    const window = await queryEventWindow({}, 20);

    expect(window.total).toBe(60);
    expect(window.events).toHaveLength(20);
    expect(window.truncated).toBe(true);
    // Newest first: day 59 (the last one added) leads.
    expect(window.events[0].id).toBe("e59");
    expect(window.events[0].created_at).toBeGreaterThan(window.events[1].created_at);
    expect(window.events[19].id).toBe("e40");
  });

  it("filters by type through the [type+created_at] index", async () => {
    await db.inventory_events.bulkAdd([
      makeEvent("s1", "v1", "SALE", at(0)),
      makeEvent("in1", "v1", "STOCK_IN", at(1)),
      makeEvent("s2", "v1", "SALE", at(2)),
      makeEvent("r1", "v1", "RETURN", at(3)),
    ]);

    const window = await queryEventWindow({ type: "SALE" });
    expect(window.total).toBe(2);
    expect(window.events.map((event) => event.id)).toEqual(["s2", "s1"]);

    const narrow = await queryEventWindow({
      type: "SALE",
      // s2 is at(2) → 3 Nov 2026, 09:00.
      from: new Date(2026, 10, 3).getTime(),
      to: new Date(2026, 10, 3, 23, 59, 59, 999).getTime(),
    });
    expect(narrow.events.map((event) => event.id)).toEqual(["s2"]);
  });

  it("restricts to one variant through [variant_id+created_at]", async () => {
    await db.inventory_events.bulkAdd([
      makeEvent("a1", "v1", "SALE", at(0)),
      makeEvent("b1", "v2", "SALE", at(1)),
      makeEvent("a2", "v1", "SALE", at(2)),
    ]);

    const window = await queryEventWindow({ variantIds: ["v1"] });
    expect(window.total).toBe(2);
    expect(window.events.map((event) => event.id)).toEqual(["a2", "a1"]);
  });

  it("merges several variants (a product selection) newest first", async () => {
    await db.inventory_events.bulkAdd([
      makeEvent("a1", "v1", "SALE", at(0)),
      makeEvent("b1", "v2", "STOCK_IN", at(1)),
      makeEvent("c1", "v3", "SALE", at(2)),
    ]);

    const window = await queryEventWindow({ variantIds: ["v1", "v2"] });
    expect(window.total).toBe(2);
    expect(window.events.map((event) => event.id)).toEqual(["b1", "a1"]);

    const typed = await queryEventWindow({ variantIds: ["v1", "v2"], type: "SALE" });
    expect(typed.events.map((event) => event.id)).toEqual(["a1"]);
  });

  it("returns nothing for a product with no variants (sentinel id)", async () => {
    await db.inventory_events.bulkAdd([makeEvent("a1", "v1", "SALE", at(0))]);
    const window = await queryEventWindow({ variantIds: ["__no_variants__"] });
    expect(window.total).toBe(0);
    expect(window.events).toEqual([]);
  });

  it("counts pages correctly: 50-row pages over 120 events", async () => {
    const events: InventoryEvent[] = [];
    for (let i = 0; i < 120; i++) {
      events.push(makeEvent(`p${String(i).padStart(3, "0")}`, "v1", "SALE", FIRST_DAY + i * 1000));
    }
    await db.inventory_events.bulkAdd(events);

    const window = await queryEventWindow({});
    expect(window.total).toBe(120);
    expect(window.events.slice(0, 50)).toHaveLength(50);
    expect(window.events.slice(50, 100)).toHaveLength(50);
    expect(window.events.slice(100, 150)).toHaveLength(20);
    // No row appears on two pages.
    const ids = new Set(window.events.map((event) => event.id));
    expect(ids.size).toBe(120);
  });
});

describe("queries — date ranges", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("getEventDateRange spans every event type", async () => {
    await db.inventory_events.bulkAdd([
      makeEvent("in1", "v1", "STOCK_IN", at(0)),
      makeEvent("s1", "v1", "SALE", at(4)),
    ]);

    const range = await getEventDateRange();
    expect(range).toEqual({ min: at(0), max: at(4) });
  });

  it("getEventDateRange is null on an empty log", async () => {
    expect(await getEventDateRange()).toBeNull();
  });

  it("getSalesDateRange ignores stock movements", async () => {
    await db.inventory_events.bulkAdd([
      makeEvent("in1", "v1", "STOCK_IN", at(0)),
      makeEvent("s1", "v1", "SALE", at(3)),
      makeEvent("in2", "v1", "STOCK_IN", at(9)),
    ]);

    expect(await getSalesDateRange()).toEqual({ min: at(3), max: at(3) });
  });

  it("getSalesDateRange is null when nothing was ever sold", async () => {
    await db.inventory_events.bulkAdd([makeEvent("in1", "v1", "STOCK_IN", at(0))]);
    expect(await getSalesDateRange()).toBeNull();
  });
});
