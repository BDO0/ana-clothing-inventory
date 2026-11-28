// Product & Variant creation — engine-level wrappers
// UI calls these, not the DB directly.
// These are thin proxies; validation happens in the DB layer.

import { 
  addProduct as dbAddProduct, 
  addVariant as dbAddVariant,
  updateProduct as dbUpdateProduct,
  archiveProduct as dbArchiveProduct,
  updateVariant as dbUpdateVariant,
  archiveVariant as dbArchiveVariant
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
 * Archive (or restore) a product. Archiving keeps the product's variants and
 * inventory history intact — the UI just hides it.
 */
export async function archiveProduct(id: string, archived: boolean = true): Promise<void> {
  return dbArchiveProduct(id, archived);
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
 * Archive (or restore) a variant. Never deletes its inventory history.
 */
export async function archiveVariant(id: string, archived: boolean = true): Promise<void> {
  return dbArchiveVariant(id, archived);
}