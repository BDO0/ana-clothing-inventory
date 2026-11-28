// Read-only query helpers for UI consumption.
// UI calls these — NOT the DB directly.
// These only read, never mutate. No business logic.

import { db } from "../db/database";
import type { Product, Variant, InventoryEvent } from "../db/models";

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