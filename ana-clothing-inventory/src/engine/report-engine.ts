// Report Engine — structured business reports from analytics & events.
// Read-only. Never writes to IndexedDB or mutates state.

import { db } from "../db/database";
import { getTopProducts, getStockSummary } from "./analytics-engine";
import { getActiveProductsAlphabetical, getAllProductsAlphabetical, getAllVariants } from "./queries";
import { getStockMap } from "./stock-engine";
import { endOfDay, parseDateInput, startOfDay, toDateInput } from "../lib/date-range";
import type { Variant } from "../db/models";

// -----------------------------------------------------------------------
// 1. Inventory Report
// -----------------------------------------------------------------------

export interface InventoryReportItem {
  productId: string;
  productName: string;
  variants: {
    variantId: string;
    size?: string;
    color?: string;
    sku?: string;
    stock: number;
  }[];
  totalStock: number;
}

export interface InventoryReport {
  generatedAt: string;
  items: InventoryReportItem[];
  totalProducts: number;
  totalVariants: number;
  totalStock: number;
}

/**
 * Generate a full inventory report with alphabetical products and variant breakdown.
 * Computes all variant stocks in a single pass via getStockMap().
 */
export async function generateInventoryReport(): Promise<InventoryReport> {
  const [products, variants, stockMap] = await Promise.all([
    getActiveProductsAlphabetical(),
    getAllVariants(),
    getStockMap(),
  ]);

  const activeProductIds = new Set(products.map((p) => p.id));
  const activeVariants = variants.filter((v) => activeProductIds.has(v.product_id));

  const variantsByProduct = new Map<string, Variant[]>();
  for (const v of activeVariants) {
    const list = variantsByProduct.get(v.product_id) ?? [];
    list.push(v);
    variantsByProduct.set(v.product_id, list);
  }

  let totalStock = 0;
  const items: InventoryReportItem[] = [];

  for (const product of products) {
    const productVariants = variantsByProduct.get(product.id) ?? [];
    const variantStock = productVariants.map((v) => ({
      variantId: v.id,
      size: v.size,
      color: v.color,
      sku: v.sku,
      stock: stockMap.get(v.id) ?? 0,
    }));

    const productTotal = variantStock.reduce((sum, vs) => sum + vs.stock, 0);
    totalStock += productTotal;

    items.push({
      productId: product.id,
      productName: product.name,
      variants: variantStock,
      totalStock: productTotal,
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    items,
    totalProducts: products.length,
    totalVariants: activeVariants.length,
    totalStock,
  };
}

// -----------------------------------------------------------------------
// 2. Sales Report
// -----------------------------------------------------------------------

export interface SalesReportEntry {
  date: string;
  totalQuantity: number;
  transactions: number;
}

export interface SalesReport {
  generatedAt: string;
  startDate: string;
  endDate: string;
  totalSales: number;
  totalTransactions: number;
  days: SalesReportEntry[];
  topProducts: { name: string; quantity: number }[];
}

/**
 * Generate a sales report accurately bounded to [startDate, endDate] inclusive.
 * @param startDate YYYY-MM-DD
 * @param endDate YYYY-MM-DD
 */
export async function generateSalesReport(
  startDate: string,
  endDate: string
): Promise<SalesReport> {
  const parsedStart = parseDateInput(startDate);
  const parsedEnd = parseDateInput(endDate);
  let start = parsedStart ? startOfDay(parsedStart) : new Date(startDate).getTime();
  let endInclusive = parsedEnd ? endOfDay(parsedEnd) : new Date(endDate).getTime() + 86_399_999;

  if (start > endInclusive) {
    const swap = start;
    start = endInclusive;
    endInclusive = swap;
  }
  const endExclusive = endInclusive + 1;

  const [saleEvents, topProductsRaw] = await Promise.all([
    db.inventory_events
      .where("type")
      .equals("SALE")
      .filter((e) => e.created_at >= start && e.created_at < endExclusive)
      .toArray(),
    getTopProducts(10, { start, end: endExclusive }),
  ]);

  const byDay = new Map<string, { totalQuantity: number; transactions: number }>();
  let totalSales = 0;

  for (const event of saleEvents) {
    const dateKey = toDateInput(event.created_at);
    const entry = byDay.get(dateKey) ?? { totalQuantity: 0, transactions: 0 };
    entry.totalQuantity += event.quantity;
    entry.transactions += 1;
    byDay.set(dateKey, entry);
    totalSales += event.quantity;
  }

  const days: SalesReportEntry[] = [...byDay.entries()]
    .map(([date, data]) => ({
      date,
      totalQuantity: data.totalQuantity,
      transactions: data.transactions,
    }))
    .sort((a, b) => b.date.localeCompare(a.date));

  const topProducts = topProductsRaw.map((p) => ({
    name: p.productName,
    quantity: p.totalSalesQuantity,
  }));

  return {
    generatedAt: new Date().toISOString(),
    startDate: toDateInput(start),
    endDate: toDateInput(endInclusive),
    totalSales,
    totalTransactions: saleEvents.length,
    days,
    topProducts,
  };
}

// -----------------------------------------------------------------------
// 3. Returns & Adjustments Report
// -----------------------------------------------------------------------

export interface ReturnsAdjustmentsEntry {
  id: string;
  date: string;
  timestamp: number;
  type: "RETURN" | "ADJUSTMENT";
  quantity: number;
  productName: string;
  variantLabel: string;
  sku: string;
  reference: string;
  note: string;
}

export interface ReturnsAdjustmentsReport {
  generatedAt: string;
  startDate: string;
  endDate: string;
  totalReturns: number;
  returnCount: number;
  totalAdjustments: number;
  adjustmentCount: number;
  entries: ReturnsAdjustmentsEntry[];
}

export async function generateReturnsAdjustmentsReport(
  startDate: string,
  endDate: string
): Promise<ReturnsAdjustmentsReport> {
  const parsedStart = parseDateInput(startDate);
  const parsedEnd = parseDateInput(endDate);
  let start = parsedStart ? startOfDay(parsedStart) : new Date(startDate).getTime();
  let endInclusive = parsedEnd ? endOfDay(parsedEnd) : new Date(endDate).getTime() + 86_399_999;

  if (start > endInclusive) {
    const swap = start;
    start = endInclusive;
    endInclusive = swap;
  }
  const endExclusive = endInclusive + 1;

  const [products, variants, events] = await Promise.all([
    getAllProductsAlphabetical(),
    getAllVariants(),
    db.inventory_events
      .where("created_at")
      .between(start, endExclusive, true, false)
      .filter((e) => e.type === "RETURN" || e.type === "ADJUSTMENT")
      .toArray(),
  ]);

  const productMap = new Map(products.map((p) => [p.id, p.name]));
  const variantMap = new Map(variants.map((v) => [v.id, v]));

  let totalReturns = 0;
  let returnCount = 0;
  let totalAdjustments = 0;
  let adjustmentCount = 0;

  const entries: ReturnsAdjustmentsEntry[] = events
    .sort((a, b) => b.created_at - a.created_at)
    .map((event) => {
      const type = event.type as "RETURN" | "ADJUSTMENT";
      if (type === "RETURN") {
        totalReturns += event.quantity;
        returnCount += 1;
      } else {
        totalAdjustments += event.quantity;
        adjustmentCount += 1;
      }
      const variant = variantMap.get(event.variant_id);
      const productName = variant
        ? (productMap.get(variant.product_id) ?? "Unknown product")
        : "Unknown product";
      const variantLabel = variant
        ? `${variant.size ?? "N/A"} / ${variant.color ?? "N/A"}`
        : "N/A";

      return {
        id: event.id,
        date: toDateInput(event.created_at),
        timestamp: event.created_at,
        type,
        quantity: event.quantity,
        productName,
        variantLabel,
        sku: variant?.sku ?? "",
        reference: event.reference ?? "",
        note: event.note ?? "",
      };
    });

  return {
    generatedAt: new Date().toISOString(),
    startDate: toDateInput(start),
    endDate: toDateInput(endInclusive),
    totalReturns,
    returnCount,
    totalAdjustments,
    adjustmentCount,
    entries,
  };
}

// -----------------------------------------------------------------------
// 4. Business Overview
// -----------------------------------------------------------------------

export interface BusinessOverview {
  generatedAt: string;
  products: { total: number; variants: number };
  stock: {
    total: number;
    lowStock: number;
    outOfStock: number;
  };
  sales: {
    /** Total units sold over the last 30 days (no longer capped at 50 events). */
    totalEvents: number;
    /** Number of sale transactions over the last 30 days. */
    recentSales: number;
  };
}

/**
 * Generate a high-level business overview with accurate 30-day sales totals.
 */
export async function generateBusinessOverview(): Promise<BusinessOverview> {
  const thirtyDaysAgo = Date.now() - 30 * 86_400_000;

  const [stockSummary, salesLast30d] = await Promise.all([
    getStockSummary(),
    db.inventory_events
      .where("type")
      .equals("SALE")
      .filter((e) => e.created_at >= thirtyDaysAgo)
      .toArray(),
  ]);

  const totalSalesQuantity = salesLast30d.reduce((sum, e) => sum + e.quantity, 0);

  return {
    generatedAt: new Date().toISOString(),
    products: {
      total: stockSummary.totalProducts,
      variants: stockSummary.totalVariants,
    },
    stock: {
      total: stockSummary.totalStock,
      lowStock: stockSummary.lowStockItems,
      outOfStock: stockSummary.outOfStockItems,
    },
    sales: {
      totalEvents: totalSalesQuantity,
      recentSales: salesLast30d.length,
    },
  };
}
