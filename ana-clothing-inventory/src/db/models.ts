// Event Model — TypeScript interfaces
// Follows /docs/02-event module.md and /docs/03-local-database.md

export type EventType = "STOCK_IN" | "SALE" | "RETURN" | "ADJUSTMENT";

export interface Product {
  id: string;
  name: string;
  category_id?: string;
  description?: string;
  created_at: number;
  synced?: boolean;
  /**
   * Local-only soft delete. Archiving hides the product in the UI but keeps its
   * variants and the whole inventory ledger intact, so stock history is never
   * destroyed. Deliberately NOT a server column and NOT part of the DTO.
   */
  archived?: boolean;
}

export interface Variant {
  id: string;
  product_id: string;
  size?: string;
  color?: string;
  sku?: string;
  barcode?: string;
  synced?: boolean;
  /** Local-only soft delete — see Product.archived. */
  archived?: boolean;
}

export interface InventoryEvent {
  id: string;
  variant_id: string;
  type: EventType;
  quantity: number;
  reference?: string;
  note?: string;
  created_at: number;
  synced: boolean;
  user_id?: string; // UUID of the authenticated user who created this event (for audit trail)
}

export type SyncStatus = "PENDING" | "SYNCED" | "FAILED";

/**
 * Variant fields that can be edited and therefore patched remotely.
 * `undefined` in a patch = "leave the column alone", `null` = "clear it".
 */
export const VARIANT_PATCH_FIELDS = ["size", "color", "sku", "barcode"] as const;

export type VariantPatchField = (typeof VARIANT_PATCH_FIELDS)[number];

/** Partial variant update — only the keys the user actually changed. */
export type VariantPatch = { id: string } & Partial<Record<VariantPatchField, string | null>>;

/**
 * Local key/value bag for sync bookkeeping — currently the event pull
 * watermark, so a pull can ask for "everything since X" instead of re-reading
 * the whole cloud table every 30 seconds. Never sent to the server.
 */
export interface SyncMeta {
  key: string;
  value: string;
}

export interface SyncQueueItem {
  id?: number;
  type:
    | "EVENT"
    | "PRODUCT"
    | "PRODUCT_UPDATE"
    | "VARIANT"
    | "VARIANT_UPDATE"
    /**
     * @deprecated Legacy hard-delete rows. Products/variants are archived now,
     * so these are discarded (never sent) when they turn up in an old queue.
     */
    | "PRODUCT_DELETE"
    /** @deprecated See PRODUCT_DELETE. */
    | "VARIANT_DELETE";
  payload: unknown;
  status: SyncStatus;
  retries: number;
  created_at: number;
  /** Last error returned by the server — shown in the sync chip tooltip. */
  error_msg?: string;
}