// Analytics Engine — derives business metrics from raw events.
// Read-only. Never writes to IndexedDB. Never mutates data.
// All data comes from inventory_events via the engine layer.

import { db } from "../db/database";
import { getStockMap } from "./stock-engine";
import { getAllProducts, getAllVariants } from "./queries";

export const LOW_STOCK_THRESHOLD = 5;

const SIZE_ORDER: Record<string, number> = {
  XXS: 1,
  XS: 2,
  S: 3,
  M: 4,
  L: 5,
  XL: 6,
  XXL: 7,
  "2XL": 8,
  "3XL": 9,
  "4XL": 10,
};

function compareSizes(a: string, b: string): number {
  const aUpper = a.toUpperCase();
  const bUpper = b.toUpperCase();
  if (SIZE_ORDER[aUpper] && SIZE_ORDER[bUpper]) return SIZE_ORDER[aUpper] - SIZE_ORDER[bUpper];
  if (SIZE_ORDER[aUpper]) return -1;
  if (SIZE_ORDER[bUpper]) return 1;
  const numA = parseFloat(a);
  const numB = parseFloat(b);
  if (!isNaN(numA) && !isNaN(numB)) return numA - numB;
  return a.localeCompare(b);
}

// -----------------------------------------------------------------------
// 1. Daily Sales Summary
// -----------------------------------------------------------------------

export interface DailySales {
  date: string;
  totalSalesCount: number;
  totalQuantity: number;
  transactions: number;
}

/**
 * Get sales summary for a specific date (YYYY-MM-DD format).
 * Counts all SALE events that occurred on that date.
 */
export async function getDailySales(date: string): Promise<DailySales> {
  const dateStart = new Date(date).getTime();
  const dateEnd = dateStart + 86_400_000; // +24 hours

  const salesEvents = await db.inventory_events
    .where("type")
    .equals("SALE")
    .filter((e) => e.created_at >= dateStart && e.created_at < dateEnd)
    .toArray();

  return {
    date,
    totalSalesCount: salesEvents.length,
    totalQuantity: salesEvents.reduce((sum, e) => sum + e.quantity, 0),
    transactions: salesEvents.length,
  };
}

// -----------------------------------------------------------------------
// 2. Product Performance
// -----------------------------------------------------------------------

export interface ProductPerformance {
  productId: string;
  productName: string;
  totalSalesQuantity: number;
  totalSalesEvents: number;
}

/**
 * Get top-performing products based on SALE event volume.
 * Optionally bounded to [range.start, range.end) timestamps.
 */
export async function getTopProducts(
  limit = 10,
  range?: { start?: number; end?: number }
): Promise<ProductPerformance[]> {
  const [products, variants] = await Promise.all([
    getAllProducts(),
    getAllVariants(),
  ]);

  const productMap = new Map(products.map((p) => [p.id, p.name]));
  const variantToProduct = new Map(variants.map((v) => [v.id, v.product_id]));

  let saleEvents = await db.inventory_events
    .where("type")
    .equals("SALE")
    .toArray();

  if (range?.start !== undefined) {
    const start = range.start;
    saleEvents = saleEvents.filter((e) => e.created_at >= start);
  }
  if (range?.end !== undefined) {
    const end = range.end;
    saleEvents = saleEvents.filter((e) => e.created_at < end);
  }

  const productSales = new Map<string, { qty: number; count: number }>();

  for (const event of saleEvents) {
    const productId = variantToProduct.get(event.variant_id);
    if (!productId) continue;

    const current = productSales.get(productId) ?? { qty: 0, count: 0 };
    current.qty += event.quantity;
    current.count += 1;
    productSales.set(productId, current);
  }

  return [...productSales.entries()]
    .map(([productId, data]) => ({
      productId,
      productName: productMap.get(productId) ?? "Unknown Product",
      totalSalesQuantity: data.qty,
      totalSalesEvents: data.count,
    }))
    .sort((a, b) => b.totalSalesQuantity - a.totalSalesQuantity)
    .slice(0, limit);
}

// -----------------------------------------------------------------------
// 3. Stock Snapshot
// -----------------------------------------------------------------------

export interface StockSummary {
  totalProducts: number;
  totalVariants: number;
  totalStock: number;
  lowStockItems: number;
  outOfStockItems: number;
  lowStockThreshold: number;
}

/**
 * Get a snapshot of current inventory levels across all variants.
 * Consistent with Products, Sales, Ledger, and Reports:
 *   out of stock: stock <= 0
 *   low stock:    stock > 0 && stock <= LOW_STOCK_THRESHOLD (5)
 */
export async function getStockSummary(): Promise<StockSummary> {
  const [products, variants, stockMap] = await Promise.all([
    getAllProducts(),
    getAllVariants(),
    getStockMap(),
  ]);

  const activeProducts = products.filter((p) => !p.archived_at);
  const activeProductIds = new Set(activeProducts.map((p) => p.id));
  const activeVariants = variants.filter((v) => activeProductIds.has(v.product_id));

  let totalStock = 0;
  let lowStockItems = 0;
  let outOfStockItems = 0;

  for (const variant of activeVariants) {
    const stock = stockMap.get(variant.id) ?? 0;
    totalStock += stock;
    if (stock > 0 && stock <= LOW_STOCK_THRESHOLD) lowStockItems += 1;
    if (stock <= 0) outOfStockItems += 1;
  }

  return {
    totalProducts: activeProducts.length,
    totalVariants: activeVariants.length,
    totalStock,
    lowStockItems,
    outOfStockItems,
    lowStockThreshold: LOW_STOCK_THRESHOLD,
  };
}

// -----------------------------------------------------------------------
// 4. Event Trends
// -----------------------------------------------------------------------

export interface TrendData {
  label: string;
  stockIn: number;
  sale: number;
  ratio: number;
}

/**
 * Get STOCK_IN vs SALE trends over a time range.
 * range: "7d" = 7 days, "30d" = 30 days.
 */
export async function getEventTrends(
  range: "7d" | "30d" = "7d"
): Promise<TrendData[]> {
  const days = range === "7d" ? 7 : 30;
  const now = Date.now();
  const rangeStart = now - days * 86_400_000;

  const events = await db.inventory_events
    .where("created_at")
    .aboveOrEqual(rangeStart)
    .toArray();

  const dayBuckets = new Map<string, { stockIn: number; sale: number }>();

  for (let i = 0; i < days; i++) {
    const d = new Date(now - i * 86_400_000);
    const key = d.toISOString().slice(0, 10);
    dayBuckets.set(key, { stockIn: 0, sale: 0 });
  }

  for (const event of events) {
    const key = new Date(event.created_at).toISOString().slice(0, 10);
    const bucket = dayBuckets.get(key);
    if (!bucket) continue;

    if (event.type === "STOCK_IN") {
      bucket.stockIn += event.quantity;
    } else if (event.type === "SALE") {
      bucket.sale += event.quantity;
    }
  }

  return [...dayBuckets.entries()]
    .map(([label, data]) => ({
      label,
      stockIn: data.stockIn,
      sale: data.sale,
      ratio: data.sale > 0 ? data.stockIn / data.sale : 0,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

// -----------------------------------------------------------------------
// 5. Clothing-Specific Operational Insights (Read-Only)
// -----------------------------------------------------------------------

export interface RestockAlert {
  variantId: string;
  productId: string;
  productName: string;
  size: string;
  color: string;
  sku: string;
  stock: number;
  soldLast30d: number;
  /** Estimated days of stock remaining based on 30d sales velocity, or null if 0 recent sales. */
  daysLeft: number | null;
  status: "out" | "low";
}

export interface DemandRow {
  label: string;
  unitsSold: number;
  share: number;
}

export interface DeadStockItem {
  variantId: string;
  productId: string;
  productName: string;
  size: string;
  color: string;
  sku: string;
  stock: number;
  lastSoldAt: number | null;
}

export interface QualitySummary {
  salesUnits: number;
  returnUnits: number;
  returnCount: number;
  /** Percentage of sold units returned in the period (0-100). */
  returnRate: number;
  adjustmentUnits: number;
  adjustmentCount: number;
  topReturnedProducts: { productId: string; productName: string; returnUnits: number }[];
}

export interface ClothingInsights {
  restockAlerts: RestockAlert[];
  sizeDemand: DemandRow[];
  colorDemand: DemandRow[];
  deadStock: DeadStockItem[];
  quality: QualitySummary;
}

/**
 * Computes clothing-specific inventory insights in one efficient pass:
 *   - Restock alerts (out-of-stock & low-stock variants with 30d velocity and est. days left)
 *   - Size & color demand breakdown (last 30 days)
 *   - Slow-moving / dead stock (stock > 0 with 0 sales in last 30 days)
 *   - Return rate & adjustment shrinkage (last 30 days)
 */
export async function getClothingInsights(daysWindow = 30): Promise<ClothingInsights> {
  const cutoff = Date.now() - daysWindow * 86_400_000;

  const [products, variants, stockMap, allEvents] = await Promise.all([
    getAllProducts(),
    getAllVariants(),
    getStockMap(),
    db.inventory_events.toArray(),
  ]);

  const productMap = new Map(products.map((p) => [p.id, p.name]));
  const archivedProductIds = new Set(
    products.filter((p) => !!p.archived_at).map((p) => p.id)
  );
  const variantMap = new Map(variants.map((v) => [v.id, v]));

  const recentSalesByVariant = new Map<string, number>();
  const lastSoldByVariant = new Map<string, number>();
  const sizeSales = new Map<string, number>();
  const colorSales = new Map<string, number>();
  const returnsByProduct = new Map<string, number>();

  let salesUnits = 0;
  let returnUnits = 0;
  let returnCount = 0;
  let adjustmentUnits = 0;
  let adjustmentCount = 0;

  for (const event of allEvents) {
    if (event.type === "SALE") {
      const prevLast = lastSoldByVariant.get(event.variant_id) ?? 0;
      if (event.created_at > prevLast) {
        lastSoldByVariant.set(event.variant_id, event.created_at);
      }

      if (event.created_at >= cutoff) {
        salesUnits += event.quantity;
        recentSalesByVariant.set(
          event.variant_id,
          (recentSalesByVariant.get(event.variant_id) ?? 0) + event.quantity
        );
        const variant = variantMap.get(event.variant_id);
        if (variant) {
          const sizeKey = (variant.size || "Unspecified").trim();
          const colorKey = (variant.color || "Unspecified").trim();
          sizeSales.set(sizeKey, (sizeSales.get(sizeKey) ?? 0) + event.quantity);
          colorSales.set(colorKey, (colorSales.get(colorKey) ?? 0) + event.quantity);
        }
      }
    } else if (event.type === "RETURN" && event.created_at >= cutoff) {
      returnUnits += event.quantity;
      returnCount += 1;
      const variant = variantMap.get(event.variant_id);
      if (variant) {
        returnsByProduct.set(
          variant.product_id,
          (returnsByProduct.get(variant.product_id) ?? 0) + event.quantity
        );
      }
    } else if (event.type === "ADJUSTMENT" && event.created_at >= cutoff) {
      adjustmentUnits += event.quantity;
      adjustmentCount += 1;
    }
  }

  const restockAlerts: RestockAlert[] = [];
  const deadStock: DeadStockItem[] = [];

  for (const variant of variants) {
    // Phased-out products should not trigger restock or dead-stock alerts.
    if (archivedProductIds.has(variant.product_id)) continue;

    const stock = stockMap.get(variant.id) ?? 0;
    const soldLast30d = recentSalesByVariant.get(variant.id) ?? 0;
    const productName = productMap.get(variant.product_id) ?? "Unknown product";
    const size = (variant.size || "N/A").trim();
    const color = (variant.color || "N/A").trim();
    const sku = (variant.sku || "").trim();

    if (stock <= LOW_STOCK_THRESHOLD) {
      const velocity = soldLast30d / daysWindow;
      const daysLeft =
        stock <= 0 ? 0 : velocity > 0 ? Math.max(1, Math.floor(stock / velocity)) : null;

      restockAlerts.push({
        variantId: variant.id,
        productId: variant.product_id,
        productName,
        size,
        color,
        sku,
        stock,
        soldLast30d,
        daysLeft,
        status: stock <= 0 ? "out" : "low",
      });
    }

    if (stock > 0 && soldLast30d === 0) {
      deadStock.push({
        variantId: variant.id,
        productId: variant.product_id,
        productName,
        size,
        color,
        sku,
        stock,
        lastSoldAt: lastSoldByVariant.get(variant.id) ?? null,
      });
    }
  }

  // Out-of-stock first, then lowest stock, then fastest-moving items first
  restockAlerts.sort((a, b) => {
    if (a.status !== b.status) return a.status === "out" ? -1 : 1;
    if (a.stock !== b.stock) return a.stock - b.stock;
    if (b.soldLast30d !== a.soldLast30d) return b.soldLast30d - a.soldLast30d;
    return a.productName.localeCompare(b.productName);
  });

  // Highest tied-up units first
  deadStock.sort((a, b) => {
    if (b.stock !== a.stock) return b.stock - a.stock;
    return a.productName.localeCompare(b.productName);
  });

  const sizeDemand: DemandRow[] = [...sizeSales.entries()]
    .map(([label, unitsSold]) => ({
      label,
      unitsSold,
      share: salesUnits > 0 ? Math.round((unitsSold / salesUnits) * 100) : 0,
    }))
    .sort((a, b) => compareSizes(a.label, b.label));

  const colorDemand: DemandRow[] = [...colorSales.entries()]
    .map(([label, unitsSold]) => ({
      label,
      unitsSold,
      share: salesUnits > 0 ? Math.round((unitsSold / salesUnits) * 100) : 0,
    }))
    .sort((a, b) => b.unitsSold - a.unitsSold);

  const topReturnedProducts = [...returnsByProduct.entries()]
    .map(([productId, units]) => ({
      productId,
      productName: productMap.get(productId) ?? "Unknown product",
      returnUnits: units,
    }))
    .sort((a, b) => b.returnUnits - a.returnUnits)
    .slice(0, 5);

  return {
    restockAlerts,
    sizeDemand,
    colorDemand,
    deadStock,
    quality: {
      salesUnits,
      returnUnits,
      returnCount,
      returnRate: salesUnits > 0 ? Math.round((returnUnits / salesUnits) * 1000) / 10 : 0,
      adjustmentUnits,
      adjustmentCount,
      topReturnedProducts,
    },
  };
}
