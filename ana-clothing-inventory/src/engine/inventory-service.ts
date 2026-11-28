// Inventory Event Creation Logic
// Wraps appendEvent() with domain validation.

import { appendEvent, db } from "../db/database";
import { getStock } from "./stock-engine";

/**
 * Record a STOCK_IN event — adds inventory to a variant.
 * Validates variant exists and quantity > 0.
 */
export async function stockIn(
  variant_id: string,
  quantity: number,
  note?: string,
  reference?: string
): Promise<void> {
  if (quantity <= 0) {
    throw new Error("Quantity must be greater than 0");
  }

  const variant = await db.variants.get(variant_id);
  if (!variant) {
    throw new Error(`Variant not found: ${variant_id}`);
  }

  await appendEvent({
    variant_id,
    type: "STOCK_IN",
    quantity,
    note,
    reference,
  });
}

/**
 * Record a SALE event — removes inventory from a variant.
 * Validates variant exists, quantity > 0, and warns if stock goes negative.
 */
export async function recordSale(
  variant_id: string,
  quantity: number,
  note?: string,
  reference?: string,
  created_at?: number
): Promise<void> {
  if (quantity <= 0) {
    throw new Error("Quantity must be greater than 0");
  }

  const variant = await db.variants.get(variant_id);
  if (!variant) {
    throw new Error(`Variant not found: ${variant_id}`);
  }

  // Optional: warn but don't block negative stock
  const currentStock = await getStock(variant_id);
  if (currentStock - quantity < 0) {
    console.warn(
      `[Inventory] Sale of ${quantity} exceeds current stock (${currentStock}). ` +
        `Stock will go negative.`
    );
  }

  await appendEvent({
    variant_id,
    type: "SALE",
    quantity,
    note,
    reference,
    created_at,
  });
}

/**
 * Record a RETURN event — restocks inventory from a customer return.
 * Validates variant exists and quantity > 0.
 */
export async function recordReturn(
  variant_id: string,
  quantity: number,
  note?: string,
  reference?: string
): Promise<void> {
  if (quantity <= 0) {
    throw new Error("Quantity must be greater than 0");
  }

  const variant = await db.variants.get(variant_id);
  if (!variant) {
    throw new Error(`Variant not found: ${variant_id}`);
  }

  await appendEvent({
    variant_id,
    type: "RETURN",
    quantity,
    note,
    reference,
  });
}

/**
 * Record an ADJUSTMENT event — removes inventory for a correction (shrinkage,
 * damage, cycle-count write-off). ADJUSTMENT is SUBTRACTIVE: `getStock()` does
 * `stock -= quantity`, so the quantity must always be a positive magnitude.
 * To add stock use `stockIn()` (STOCK_IN is additive).
 * Validates variant exists.
 */
export async function recordAdjustment(
  variant_id: string,
  quantity: number,
  note?: string,
  reference?: string
): Promise<void> {
  // A negative quantity used to slip through here, get rejected by the
  // validators (quantity > 0) and vanish without a trace — "Remove" in the UI
  // silently wrote nothing. Rejecting it here keeps the two event types
  // unidirectional and impossible to invert by accident.
  if (!Number.isInteger(quantity) || quantity <= 0) {
    throw new Error(
      "Adjustment quantity must be a positive whole number — use stockIn() to add stock"
    );
  }

  const variant = await db.variants.get(variant_id);
  if (!variant) {
    throw new Error(`Variant not found: ${variant_id}`);
  }

  await appendEvent({
    variant_id,
    type: "ADJUSTMENT",
    quantity,
    note,
    reference,
  });
}
