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

  private headers(prefer = "return=minimal"): Record<string, string> {
    const token = getAuthToken();
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      apikey: this.config.supabaseKey!,
      Prefer: prefer,
    };
    // Only send Authorization when we actually hold a session.
    // `Bearer ` (empty) is rejected by PostgREST and hid the real cause
    // behind a generic 401 while the UI still reported "Synced".
    if (token) headers.Authorization = `Bearer ${token}`;
    return headers;
  }

  private formatErrorText(statusText: string, bodyText: string): string {
    const cleanStatus = statusText.trim();
    const cleanBody = bodyText.trim();
    if (cleanStatus && cleanBody) return `${cleanStatus} | ${cleanBody}`;
    return cleanBody || cleanStatus || "Request failed";
  }

  /**
   * POST a single event to Supabase.
   * Uses `on_conflict=id` + `ignore-duplicates` so retrying an event that
   * already landed in the cloud (e.g. after a timeout) succeeds idempotently
   * instead of failing with a 409/23505 duplicate-key error.
   */
  async postEvent(event: InventoryEventDTO): Promise<SupabaseResponse> {
    try {
      const response = await fetch(`${this.getEndpoint()}?on_conflict=id`, {
        method: "POST",
        headers: this.headers("return=minimal,resolution=ignore-duplicates"),
        body: JSON.stringify(event),
      });

      if (!response.ok) {
        const bodyText = await response.text().catch(() => "");
        return {
          ok: false,
          errorType: classifyError(response.status, response.statusText),
          status: response.status,
          statusText: this.formatErrorText(response.statusText, bodyText),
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
   * POST a single product to Supabase (idempotent on `id`).
   */
  async postProduct(product: import("./dto").ProductDTO): Promise<SupabaseResponse> {
    try {
      const response = await fetch(`${this.getTableEndpoint("products")}?on_conflict=id`, {
        method: "POST",
        headers: this.headers("return=minimal,resolution=ignore-duplicates"),
        body: JSON.stringify(product),
      });
      if (!response.ok) {
        const bodyText = await response.text().catch(() => "");
        return {
          ok: false,
          errorType: classifyError(response.status, response.statusText),
          status: response.status,
          statusText: this.formatErrorText(response.statusText, bodyText),
        };
      }
      return { ok: true, errorType: "NETWORK", status: 200, statusText: "OK" };
    } catch (err) {
      return { ok: false, errorType: "NETWORK", status: 0, statusText: err instanceof Error ? err.message : "Unknown network error" };
    }
  }

  /**
   * POST a single variant to Supabase (idempotent on `id`; duplicate SKUs on a
   * different variant id still surface a 409/23505 conflict).
   */
  async postVariant(variant: import("./dto").VariantDTO): Promise<SupabaseResponse> {
    try {
      const response = await fetch(`${this.getTableEndpoint("variants")}?on_conflict=id`, {
        method: "POST",
        headers: this.headers("return=minimal,resolution=ignore-duplicates"),
        body: JSON.stringify(variant),
      });
      if (!response.ok) {
        const bodyText = await response.text().catch(() => "");
        return {
          ok: false,
          errorType: classifyError(response.status, response.statusText),
          status: response.status,
          statusText: this.formatErrorText(response.statusText, bodyText),
        };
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
      if (!response.ok) {
        const bodyText = await response.text().catch(() => "");
        return {
          ok: false,
          errorType: classifyError(response.status, response.statusText),
          status: response.status,
          statusText: this.formatErrorText(response.statusText, bodyText),
        };
      }
      return { ok: true, errorType: "NETWORK", status: 200, statusText: "OK" };
    } catch (err) {
      return { ok: false, errorType: "NETWORK", status: 0, statusText: err instanceof Error ? err.message : "Unknown network error" };
    }
  }

  /**
   * PATCH a single variant in Supabase with a PARTIAL body.
   *
   * Only the keys present in `patch` are written; absent columns are left as
   * they are on the server. That is what stops a stale device from reverting
   * the other phone's edits.
   */
  async patchVariant(patch: import("./dto").VariantPatchDTO): Promise<SupabaseResponse> {
    try {
      const url = `${this.getTableEndpoint("variants")}?id=eq.${patch.id}`;
      const response = await fetch(url, {
        method: "PATCH",
        headers: this.headers(),
        body: JSON.stringify(patch),
      });
      if (!response.ok) {
        const bodyText = await response.text().catch(() => "");
        return {
          ok: false,
          errorType: classifyError(response.status, response.statusText),
          status: response.status,
          statusText: this.formatErrorText(response.statusText, bodyText),
        };
      }
      return { ok: true, errorType: "NETWORK", status: 200, statusText: "OK" };
    } catch (err) {
      return { ok: false, errorType: "NETWORK", status: 0, statusText: err instanceof Error ? err.message : "Unknown network error" };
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
   *
   * `since` bounds the request to events at/after that timestamp so a routine
   * pull stops downloading the whole table. `variantId` narrows it further.
   */
  async getEvents(
    options: { variantId?: string; since?: number } = {}
  ): Promise<InventoryEventDTO[]> {
    let query = "select=id,variant_id,type,quantity,reference,note,created_at,synced,user_id&order=created_at.asc";
    if (options.variantId) {
      query += `&variant_id=eq.${encodeURIComponent(options.variantId)}`;
    }
    if (options.since !== undefined) {
      query += `&created_at=gte.${encodeURIComponent(new Date(options.since).toISOString())}`;
    }
    return this.getCollection<InventoryEventDTO>("inventory_events", query);
  }

  /**
   * GET products from Supabase.
   */
  async getProducts(): Promise<import("./dto").ProductDTO[]> {
    return this.getCollection<import("./dto").ProductDTO>(
      "products",
      "select=id,name,category_id,description,created_at,archived_at&order=created_at.asc"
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