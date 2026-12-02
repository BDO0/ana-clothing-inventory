// Product & Variant creation — engine-level wrappers
// UI calls these, not the DB directly.
// These are thin proxies; validation happens in the DB layer.

import { 
  addProduct as dbAddProduct, 
  addVariant as dbAddVariant,
  updateProduct as dbUpdateProduct,
  updateVariant as dbUpdateVariant
} from "../db/database";
import type { Product, Variant } from "../db/models";

/**
 * Create a new product. Returns the product ID.
 */
export async function createProduct(
  product: Omit<Product, "id" | "created_at">
): Promise<string> {
  return dbAddProduct(product);
}

/**
 * Create a new variant. Returns the variant ID.
 */
export async function createVariant(
  variant: Omit<Variant, "id">
): Promise<string> {
  return dbAddVariant(variant);
}

/**
 * Edit an existing product.
 */
export async function editProduct(
  id: string,
  updates: Partial<Omit<Product, "id" | "created_at">>
): Promise<void> {
  return dbUpdateProduct(id, updates);
}

/**
 * Edit an existing variant.
 */
export async function editVariant(
  id: string,
  updates: Partial<Omit<Variant, "id" | "product_id">>
): Promise<void> {
  return dbUpdateVariant(id, updates);
}

/**
 * Phase out (archive) a product across all devices.
 * Preserves all variants and historical inventory events.
 */
export async function archiveProduct(id: string): Promise<void> {
  return dbUpdateProduct(id, { archived_at: Date.now() });
}

/**
 * Restore a previously phased-out product back to active status.
 */
export async function restoreProduct(id: string): Promise<void> {
  return dbUpdateProduct(id, { archived_at: null });
}
