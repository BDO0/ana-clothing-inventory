// Supabase Client — write-only wrapper for sync engine.
// UI NEVER calls Supabase directly. Only sync engine does.
// Uses fetch() directly — no Supabase SDK dependency.

import type { InventoryEventDTO } from "./dto";
import { getAuthToken } from "../auth/auth-service";

export type SyncErrorType =
  | "NETWORK"
  | "VALIDATION"
  | "SERVER"
  | "UNKNOWN";

export interface SupabaseResponse {
  ok: boolean;
  errorType: SyncErrorType;
  status: number;
  statusText: string;
}

export type SyncConfig = {
  supabaseUrl?: string;
  supabaseKey?: string;
  tableName?: string;
};

/**
 * Classify a fetch error into a SyncErrorType.
 */
export function classifyError(
  status: number,
  statusText: string
): SyncErrorType {
  if (status === 0 || status === 429 || status >= 500) {
    return "SERVER"; // network failures, rate limits, 5xx errors — retryable
  }
  if (status === 400 || status === 409 || status === 422) {
    return "VALIDATION"; // 409 = conflict/duplicate, 400 = bad request — won't retry
  }
  if (status >= 400 && status < 500) {
    return "UNKNOWN";
  }
  if (statusText.includes("network") || statusText.includes("Failed to fetch")) {
    return "NETWORK";
  }
  return "UNKNOWN";
}

export class SupabaseClient {
  private config: SyncConfig;

  constructor(config: SyncConfig) {
    this.config = config;
  }

  private getEndpoint(): string {
    const { supabaseUrl, tableName } = this.config;
    return `${supabaseUrl}/rest/v1/${tableName}`;
  }

  private getTableEndpoint(table: string): string {
    return `${this.config.supabaseUrl}/rest/v1/${table}`;
  }

  private headers(): Record<string, string> {
    const token = getAuthToken();
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      apikey: this.config.supabaseKey!,
      Prefer: "return=minimal",
    };
    // Only send Authorization when we actually hold a session.
    // `Bearer ` (empty) is rejected by PostgREST and hid the real cause
    // behind a generic 401 while the UI still reported "Synced".
    if (token) headers.Authorization = `Bearer ${token}`;
    return headers;
  }

  /**
   * POST a single event to Supabase.
   */
  async postEvent(event: InventoryEventDTO): Promise<SupabaseResponse> {
    try {
      const response = await fetch(this.getEndpoint(), {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(event),
      });

      if (!response.ok) {
        const bodyText = await response.text().catch(() => "");
        return {
          ok: false,
          errorType: classifyError(response.status, response.statusText),
          status: response.status,
          statusText: `${response.statusText} | ${bodyText}`,
        };
      }

      return { ok: true, errorType: "NETWORK", status: 200, statusText: "OK" };
    } catch (err) {
      return {
        ok: false,
        errorType: "NETWORK",
        status: 0,
        statusText: err instanceof Error ? err.message : "Unknown network error",
      };
    }
  }

  /**
   * POST a single product to Supabase.
   */
  async postProduct(product: import("./dto").ProductDTO): Promise<SupabaseResponse> {
    try {
      const response = await fetch(this.getTableEndpoint("products"), {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(product),
      });
      if (!response.ok) {
        return { ok: false, errorType: classifyError(response.status, response.statusText), status: response.status, statusText: response.statusText };
      }
      return { ok: true, errorType: "NETWORK", status: 200, statusText: "OK" };
    } catch (err) {
      return { ok: false, errorType: "NETWORK", status: 0, statusText: err instanceof Error ? err.message : "Unknown network error" };
    }
  }

  /**
   * POST a single variant to Supabase.
   */
  async postVariant(variant: import("./dto").VariantDTO): Promise<SupabaseResponse> {
    try {
      const response = await fetch(this.getTableEndpoint("variants"), {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(variant),
      });
      if (!response.ok) {
        const bodyText = await response.text().catch(() => "");
        return { ok: false, errorType: classifyError(response.status, response.statusText), status: response.status, statusText: `${response.statusText} | ${bodyText}` };
      }
      return { ok: true, errorType: "NETWORK", status: 200, statusText: "OK" };
    } catch (err) {
      return { ok: false, errorType: "NETWORK", status: 0, statusText: err instanceof Error ? err.message : "Unknown network error" };
    }
  }

  /**
   * PATCH a single product in Supabase.
   */
  async patchProduct(product: import("./dto").ProductDTO): Promise<SupabaseResponse> {
    try {
      const url = `${this.getTableEndpoint("products")}?id=eq.${product.id}`;
      const response = await fetch(url, {
        method: "PATCH",
        headers: this.headers(),
        body: JSON.stringify(product),
      });
      if (!response.ok) return { ok: false, errorType: classifyError(response.status, response.statusText), status: response.status, statusText: response.statusText };
      return { ok: true, errorType: "NETWORK", status: 200, statusText: "OK" };
    } catch (err) {
      return { ok: false, errorType: "NETWORK", status: 0, statusText: err instanceof Error ? err.message : "Unknown network error" };
    }
  }

  /**
   * DELETE a single product from Supabase.
   */
  async deleteProduct(id: string): Promise<SupabaseResponse> {
    try {
      const url = `${this.getTableEndpoint("products")}?id=eq.${id}`;
      const response = await fetch(url, {
        method: "DELETE",
        headers: this.headers(),
      });
      if (!response.ok) return { ok: false, errorType: classifyError(response.status, response.statusText), status: response.status, statusText: response.statusText };
      return { ok: true, errorType: "NETWORK", status: 200, statusText: "OK" };
    } catch (err) {
      return { ok: false, errorType: "NETWORK", status: 0, statusText: err instanceof Error ? err.message : "Unknown network error" };
    }
  }

  /**
   * PATCH a single variant in Supabase.
   */
  async patchVariant(variant: import("./dto").VariantDTO): Promise<SupabaseResponse> {
    try {
      const url = `${this.getTableEndpoint("variants")}?id=eq.${variant.id}`;
      const response = await fetch(url, {
        method: "PATCH",
        headers: this.headers(),
        body: JSON.stringify(variant),
      });
      if (!response.ok) return { ok: false, errorType: classifyError(response.status, response.statusText), status: response.status, statusText: response.statusText };
      return { ok: true, errorType: "NETWORK", status: 200, statusText: "OK" };
    } catch (err) {
      return { ok: false, errorType: "NETWORK", status: 0, statusText: err instanceof Error ? err.message : "Unknown network error" };
    }
  }

  /**
   * DELETE a single variant from Supabase.
   */
  async deleteVariant(id: string): Promise<SupabaseResponse> {
    try {
      const url = `${this.getTableEndpoint("variants")}?id=eq.${id}`;
      const response = await fetch(url, {
        method: "DELETE",
        headers: this.headers(),
      });
      if (!response.ok) return { ok: false, errorType: classifyError(response.status, response.statusText), status: response.status, statusText: response.statusText };
      return { ok: true, errorType: "NETWORK", status: 200, statusText: "OK" };
    } catch (err) {
      return { ok: false, errorType: "NETWORK", status: 0, statusText: err instanceof Error ? err.message : "Unknown network error" };
    }
  }

  /**
   * POST multiple events as a batch to Supabase.
   * All events in a single request succeed or fail atomically.
   */
  async postEvents(events: InventoryEventDTO[]): Promise<SupabaseResponse> {
    try {
      const response = await fetch(this.getEndpoint(), {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(events),
      });

      if (!response.ok) {
        return {
          ok: false,
          errorType: classifyError(response.status, response.statusText),
          status: response.status,
          statusText: response.statusText,
        };
      }

      return { ok: true, errorType: "NETWORK", status: 200, statusText: "OK" };
    } catch (err) {
      return {
        ok: false,
        errorType: "NETWORK",
        status: 0,
        statusText: err instanceof Error ? err.message : "Unknown network error",
      };
    }
  }

  /**
   * GET a whole table (optionally filtered), following PostgREST pagination.
   *
   * Throws on any HTTP or transport failure instead of returning [].
   * That distinction matters enormously: an RLS-denied SELECT answers
   * `200 []`, while a broken request answers 4xx/5xx. Returning [] for both
   * made "cloud is empty" and "cloud call is broken" indistinguishable, so the
   * sync engine happily reported success while merging nothing.
   */
  private async getCollection<T>(table: string, query: string): Promise<T[]> {
    const PAGE_SIZE = 1000;
    const MAX_PAGES = 20; // hard stop: 20k rows — prevents an endless loop
    const rows: T[] = [];

    for (let page = 0; page < MAX_PAGES; page++) {
      const url = `${this.getTableEndpoint(table)}?${query}&limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`;
      const response = await fetch(url, { method: "GET", headers: this.headers() });

      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new Error(
          `GET ${table} failed: ${response.status} ${response.statusText}${body ? ` — ${body.slice(0, 300)}` : ""}`
        );
      }

      const pageRows = (await response.json()) as T[];
      if (!Array.isArray(pageRows)) {
        throw new Error(`GET ${table} returned an unexpected payload (not an array)`);
      }

      rows.push(...pageRows);
      if (pageRows.length < PAGE_SIZE) break; // last page
    }

    return rows;
  }

  /**
   * GET events from Supabase.
   */
  async getEvents(variantId?: string): Promise<InventoryEventDTO[]> {
    let query = "select=id,variant_id,type,quantity,reference,note,created_at,synced&order=created_at.asc";
    if (variantId) {
      query += `&variant_id=eq.${encodeURIComponent(variantId)}`;
    }
    return this.getCollection<InventoryEventDTO>("inventory_events", query);
  }

  /**
   * GET products from Supabase.
   */
  async getProducts(): Promise<import("./dto").ProductDTO[]> {
    return this.getCollection<import("./dto").ProductDTO>(
      "products",
      "select=id,name,category_id,description,created_at&order=created_at.asc"
    );
  }

  /**
   * GET variants from Supabase.
   */
  async getVariants(): Promise<import("./dto").VariantDTO[]> {
    return this.getCollection<import("./dto").VariantDTO>(
      "variants",
      "select=id,product_id,size,color,sku,barcode&order=id.asc"
    );
  }
}