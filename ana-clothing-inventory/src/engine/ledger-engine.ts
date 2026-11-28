// Ledger Engine — the monthly sales matrix.
//
// One pass over the event log produces BOTH the current stock for every variant
// and the per-day sales of the selected month. The old page called getStock()
// per row (a full table scan per variant) plus a second scan for the month,
// which is why a busy year made the Ledger crawl.
//
// Pure aggregation lives in buildLedgerSnapshot() so the ordering rules can be
// unit-tested without React or IndexedDB.

import { db } from "../db/database";
import type { Product, Variant } from "../db/models";
import { getAllProducts, getAllVariants } from "./queries";
import { stockDelta } from "./stock-engine";
import { monthBounds } from "../lib/date-range";

export interface LedgerRow {
  id: string;
  productId: string;
  pName: string;
  vDetails: string;
  fullName: string;
  sku: string;
  currentStock: number;
  /** day-of-month (1-based) → units sold */
  dailySales: Record<number, number>;
  totalSales: number;
}

export interface LedgerSnapshot {
  year: number;
  /** 0-indexed, like Date.getMonth(). */
  month: number;
  daysInMonth: number;
  /** Variants with at least one sale: best-selling product first. */
  selling: LedgerRow[];
  /** Variants with no sale this month: alphabetical. */
  idle: LedgerRow[];
  /** day-of-month → units sold across every variant */
  dailyTotals: Record<number, number>;
  grandTotal: number;
  sellingProducts: number;
  activeDays: number;
  topSeller: LedgerRow | null;
  /** Units on hand across the variants this ledger shows. */
  totalUnitsInStock: number;
}

export function variantDetails(variant: Variant): string {
  return `${variant.size || "N/A"} / ${variant.color || "N/A"}`;
}

export interface LedgerSnapshotInput {
  products: Product[];
  variants: Variant[];
  stockByVariant: Map<string, number>;
  /** variant id → (day-of-month → units sold) */
  salesByVariantDay: Map<string, Map<number, number>>;
  year: number;
  month: number;
}

/**
 * Build the monthly matrix.
 *
 * Ordering (the point of the screen is "what sold"):
 *  1. Variants that sold come first, grouped by product.
 *  2. Product groups are ordered by their total units, highest first — the
 *     month's winners are at the top on every load. Ties fall back to the
 *     product name so the list stays organised rather than random.
 *  3. Inside a product, its best-selling variant comes first.
 *  4. Variants with no sale that month are kept separately (`idle`) and are
 *     alphabetical, so they can be hidden without losing them.
 *
 * Archived products/variants are dropped unless they actually sold this month:
 * a retired item that moved stock is a fact worth showing, a retired item that
 * did nothing is noise.
 */
export function buildLedgerSnapshot(input: LedgerSnapshotInput): LedgerSnapshot {
  const { products, variants, stockByVariant, salesByVariantDay, year, month } = input;
  const { daysInMonth } = monthBounds(year, month);

  const productById = new Map(products.map((p) => [p.id, p] as const));
  const allRows: LedgerRow[] = [];

  for (const variant of variants) {
    const product = productById.get(variant.product_id);
    const dayMap = salesByVariantDay.get(variant.id);

    const dailySales: Record<number, number> = {};
    let totalSales = 0;
    for (let day = 1; day <= daysInMonth; day++) {
      const qty = dayMap?.get(day) ?? 0;
      dailySales[day] = qty;
      totalSales += qty;
    }

    if ((variant.archived || product?.archived) && totalSales === 0) continue;

    const pName = product?.name ?? "Unknown Product";
    const details = variantDetails(variant);
    allRows.push({
      id: variant.id,
      productId: variant.product_id,
      pName,
      vDetails: details,
      fullName: `${pName} — ${details}`,
      sku: variant.sku || "No SKU",
      currentStock: stockByVariant.get(variant.id) ?? 0,
      dailySales,
      totalSales,
    });
  }

  const selling = allRows.filter((row) => row.totalSales > 0);
  const idle = allRows.filter((row) => row.totalSales === 0);

  const groupTotals = new Map<string, number>();
  for (const row of selling) {
    groupTotals.set(row.productId, (groupTotals.get(row.productId) ?? 0) + row.totalSales);
  }

  selling.sort((a, b) => {
    const groupA = groupTotals.get(a.productId) ?? 0;
    const groupB = groupTotals.get(b.productId) ?? 0;
    if (groupA !== groupB) return groupB - groupA;
    const byName = a.pName.localeCompare(b.pName, undefined, { sensitivity: "base" });
    if (byName !== 0) return byName;
    if (a.totalSales !== b.totalSales) return b.totalSales - a.totalSales;
    return a.vDetails.localeCompare(b.vDetails, undefined, { numeric: true });
  });

  idle.sort((a, b) =>
    a.fullName.localeCompare(b.fullName, undefined, { numeric: true, sensitivity: "base" })
  );

  const dailyTotals: Record<number, number> = {};
  for (let day = 1; day <= daysInMonth; day++) dailyTotals[day] = 0;

  let grandTotal = 0;
  let totalUnitsInStock = 0;
  let topSeller: LedgerRow | null = null;

  for (const row of allRows) {
    totalUnitsInStock += row.currentStock;
    for (let day = 1; day <= daysInMonth; day++) {
      dailyTotals[day] += row.dailySales[day] ?? 0;
    }
    grandTotal += row.totalSales;
    if (row.totalSales > 0 && (!topSeller || row.totalSales > topSeller.totalSales)) {
      topSeller = row;
    }
  }

  return {
    year,
    month,
    daysInMonth,
    selling,
    idle,
    dailyTotals,
    grandTotal,
    sellingProducts: groupTotals.size,
    activeDays: Object.values(dailyTotals).filter((qty) => qty > 0).length,
    topSeller,
    totalUnitsInStock,
  };
}

/**
 * Read the database once and return the month's ledger.
 *
 * `stockByVariant` sums ALL events (stock is always derived from the whole
 * log), while the sales map only keeps SALE events inside the month.
 */
export async function fetchLedgerSnapshot(year: number, month: number): Promise<LedgerSnapshot> {
  const { start, end } = monthBounds(year, month);
  const [products, variants] = await Promise.all([getAllProducts(), getAllVariants()]);

  const stockByVariant = new Map<string, number>();
  const salesByVariantDay = new Map<string, Map<number, number>>();

  await db.inventory_events.each((event) => {
    stockByVariant.set(
      event.variant_id,
      (stockByVariant.get(event.variant_id) ?? 0) + stockDelta(event.type, event.quantity)
    );

    if (event.type !== "SALE" || event.created_at < start || event.created_at > end) return;

    const day = new Date(event.created_at).getDate();
    let days = salesByVariantDay.get(event.variant_id);
    if (!days) {
      days = new Map<number, number>();
      salesByVariantDay.set(event.variant_id, days);
    }
    days.set(day, (days.get(day) ?? 0) + event.quantity);
  });

  return buildLedgerSnapshot({
    products,
    variants,
    stockByVariant,
    salesByVariantDay,
    year,
    month,
  });
}
