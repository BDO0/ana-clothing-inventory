// Unit tests — the Ledger's ordering and totals, with no React and no IndexedDB.
import { describe, it, expect } from "vitest";
import { buildLedgerSnapshot } from "../../src/engine/ledger-engine";
import type { Product, Variant } from "../../src/db/models";

const YEAR = 2026;
const MONTH = 10; // November (0-indexed) — 30 days

function product(id: string, name: string, archived = false): Product {
  return { id, name, created_at: 1, archived };
}

function variant(
  id: string,
  product_id: string,
  size: string,
  color: string,
  sku: string,
  archived = false
): Variant {
  return { id, product_id, size, color, sku, archived };
}

/** variant id → (day → units) */
function sales(entries: [string, number, number][]): Map<string, Map<number, number>> {
  const map = new Map<string, Map<number, number>>();
  for (const [variantId, day, qty] of entries) {
    const days = map.get(variantId) ?? new Map<number, number>();
    days.set(day, (days.get(day) ?? 0) + qty);
    map.set(variantId, days);
  }
  return map;
}

describe("ledger — buildLedgerSnapshot ordering", () => {
  const products = [product("p1", "Zeta Jacket"), product("p2", "Alpha Tee")];
  const variants = [
    variant("v1", "p1", "M", "Black", "Z-M"),
    variant("v2", "p1", "L", "Black", "Z-L"),
    variant("v3", "p2", "S", "Red", "A-S"),
    variant("v4", "p2", "M", "Red", "A-M"),
  ];
  const stockByVariant = new Map([
    ["v1", 9],
    ["v2", 2],
    ["v3", 0],
    ["v4", 4],
  ]);
  // Zeta sold 3 (all on v2), Alpha sold 10 (7 on v3, 3 on v4).
  const salesByVariantDay = sales([
    ["v2", 5, 3],
    ["v3", 5, 7],
    ["v4", 6, 3],
  ]);

  const snapshot = buildLedgerSnapshot({
    products,
    variants,
    stockByVariant,
    salesByVariantDay,
    year: YEAR,
    month: MONTH,
  });

  it("puts the best-selling product group first, not the alphabetically first", () => {
    expect(snapshot.selling.map((row) => row.id)).toEqual(["v3", "v4", "v2"]);
    expect(snapshot.sellingProducts).toBe(2);
  });

  it("keeps each product's variants together, best-selling variant first", () => {
    expect(snapshot.selling[0].pName).toBe("Alpha Tee");
    expect(snapshot.selling[1].pName).toBe("Alpha Tee");
    expect(snapshot.selling[2].pName).toBe("Zeta Jacket");
    expect(snapshot.selling[0].totalSales).toBeGreaterThan(snapshot.selling[1].totalSales);
  });

  it("keeps variants with no sales out of `selling` (they are hidden, not lost)", () => {
    expect(snapshot.selling.some((row) => row.id === "v1")).toBe(false);
    expect(snapshot.idle.map((row) => row.id)).toEqual(["v1"]);
  });

  it("reports the month's totals", () => {
    expect(snapshot.grandTotal).toBe(13);
    expect(snapshot.dailyTotals[5]).toBe(10);
    expect(snapshot.dailyTotals[6]).toBe(3);
    expect(snapshot.activeDays).toBe(2);
    expect(snapshot.topSeller?.id).toBe("v3");
    expect(snapshot.topSeller?.totalSales).toBe(7);
    expect(snapshot.daysInMonth).toBe(30);
  });

  it("carries current stock through and totals it", () => {
    expect(snapshot.selling.find((row) => row.id === "v2")?.currentStock).toBe(2);
    expect(snapshot.totalUnitsInStock).toBe(9 + 2 + 0 + 4);
  });

  it("fills every day of the month with a number (no holes for the matrix)", () => {
    for (const row of [...snapshot.selling, ...snapshot.idle]) {
      expect(Object.keys(row.dailySales)).toHaveLength(30);
      expect(row.dailySales[1]).toBe(0);
    }
  });
});

describe("ledger — archived items", () => {
  it("shows an archived variant that sold, and drops one that did not", () => {
    const snapshot = buildLedgerSnapshot({
      products: [product("p1", "Retired Hoodie", true), product("p2", "Live Tee")],
      variants: [
        variant("sold", "p1", "M", "Black", "R-M", true),
        variant("silent", "p1", "L", "Black", "R-L", true),
        variant("live", "p2", "S", "White", "L-S"),
      ],
      stockByVariant: new Map([
        ["sold", 1],
        ["silent", 5],
        ["live", 3],
      ]),
      salesByVariantDay: sales([["sold", 2, 4]]),
      year: YEAR,
      month: MONTH,
    });

    expect(snapshot.selling.map((row) => row.id)).toEqual(["sold"]);
    expect(snapshot.idle.some((row) => row.id === "silent")).toBe(false);
    expect(snapshot.idle.map((row) => row.id)).toEqual(["live"]);
  });
});

describe("ledger — empty month", () => {
  it("produces zero totals and no top seller", () => {
    const snapshot = buildLedgerSnapshot({
      products: [product("p1", "Solo")],
      variants: [variant("v1", "p1", "M", "Black", "S-M")],
      stockByVariant: new Map([["v1", 12]]),
      salesByVariantDay: new Map(),
      year: YEAR,
      month: MONTH,
    });

    expect(snapshot.selling).toEqual([]);
    expect(snapshot.grandTotal).toBe(0);
    expect(snapshot.activeDays).toBe(0);
    expect(snapshot.topSeller).toBeNull();
    expect(snapshot.idle).toHaveLength(1);
    expect(snapshot.totalUnitsInStock).toBe(12);
  });
});
