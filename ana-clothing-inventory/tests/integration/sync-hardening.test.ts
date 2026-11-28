// Integration tests — the hardening pass.
//
// Covers the three failure modes that made the app lie to the user:
//  1. Hard delete destroyed the shared, append-only inventory ledger.
//  2. VARIANT_UPDATE pushed the whole row, reverting the other device's edits.
//  3. `Promise.all` on a pull threw away the tables that answered fine.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { db, mergeFromCloud, updateVariant } from "../../src/db/database";
import {
  createProduct,
  createVariant,
  archiveProduct,
  archiveVariant,
} from "../../src/engine/product-service";
import { stockIn } from "../../src/engine/inventory-service";
import { getStock } from "../../src/engine/stock-engine";
import { getSelectableProducts, getSelectableVariantsByProduct } from "../../src/engine/queries";
import { SyncEngine } from "../../src/sync/sync-engine";
import { getPullStatus } from "../../src/sync/sync-monitor";
import { markFailed } from "../../src/sync/sync-queue";
import { retryAllFailedItems, retryFailedItem, requeueOrphanedEvents } from "../../src/sync/sync-recovery";
import { server } from "../mocks/server";
import {
  successHandlers,
  setCloudData,
  resetCloudData,
  getVariantPatches,
  getDeleteRequests,
} from "../mocks/supabaseHandlers";
import { resetDatabase } from "../utils/testHelpers";

// A pull only runs once a session exists (RLS answers 200 [] otherwise).
vi.mock("../../src/auth/auth-service", () => ({
  getAuthToken: () => "test-access-token",
  isAuthEnabled: () => true,
  getCurrentUserId: () => "test-user-id",
  supabase: null,
}));

const engineConfig = {
  supabaseUrl: "https://mock.supabase.co",
  supabaseKey: "mock-anon-key",
  tableName: "inventory_events",
};

describe("hardening — archive replaces hard delete", () => {
  beforeEach(async () => {
    await resetDatabase();
    resetCloudData();
    server.resetHandlers(...successHandlers);
    SyncEngine.resetInstance();
  });

  it("keeps the ledger intact while hiding the product from pickers", async () => {
    const productId = await createProduct({ name: "Retired Tee" });
    const variantId = await createVariant({ product_id: productId, size: "M", sku: "RT-M" });
    await stockIn(variantId, 12, "Opening");

    await archiveProduct(productId);

    // Gone from the pickers...
    expect((await getSelectableProducts()).map((p) => p.id)).not.toContain(productId);
    expect(await getSelectableVariantsByProduct(productId)).toHaveLength(0);

    // ...but the history that produces stock is untouched.
    expect(await db.products.get(productId)).toBeDefined();
    expect(await db.variants.get(variantId)).toBeDefined();
    expect(await db.inventory_events.where("variant_id").equals(variantId).count()).toBe(1);
    expect(await getStock(variantId)).toBe(12);

    // Archiving is local-only: it must not queue a remote delete.
    const queued = await db.sync_queue.toArray();
    expect(
      queued.some((q) => q.type === "PRODUCT_DELETE" || q.type === "VARIANT_DELETE")
    ).toBe(false);
  });

  it("can restore an archived product", async () => {
    const productId = await createProduct({ name: "Back Again" });

    await archiveProduct(productId);
    await archiveProduct(productId, false);

    expect((await getSelectableProducts()).map((p) => p.id)).toContain(productId);
  });

  it("archives a variant without deleting its events", async () => {
    const productId = await createProduct({ name: "Tee" });
    const variantId = await createVariant({ product_id: productId, size: "L", sku: "T-L" });
    await stockIn(variantId, 4);

    await archiveVariant(variantId);

    expect(await getSelectableVariantsByProduct(productId)).toHaveLength(0);
    expect(await getStock(variantId)).toBe(4);
    expect(await db.inventory_events.where("variant_id").equals(variantId).count()).toBe(1);
  });

  it("a cloud pull never un-archives anything", async () => {
    const productId = await createProduct({ name: "Retired Tee" });
    await archiveProduct(productId);
    const local = await db.products.get(productId);
    // Nothing pending: the cloud copy is allowed to overwrite the row.
    await db.sync_queue.clear();

    await mergeFromCloud(
      [
        {
          id: productId,
          name: "Retired Tee (renamed remotely)",
          created_at: local!.created_at,
          synced: true,
        },
      ],
      [],
      []
    );

    const after = await db.products.get(productId);
    expect(after?.name).toBe("Retired Tee (renamed remotely)");
    expect(after?.archived).toBe(true);
  });

  it("discards a legacy PRODUCT_DELETE row instead of deleting remotely", async () => {
    await db.sync_queue.add({
      type: "PRODUCT_DELETE",
      payload: "prod-legacy",
      status: "PENDING",
      retries: 0,
      created_at: Date.now(),
    });

    await SyncEngine.getInstance(engineConfig).processQueue(true);

    expect(getDeleteRequests()).toHaveLength(0);
    expect(await db.sync_queue.count()).toBe(0);
  });
});


describe("hardening — VARIANT_UPDATE is a partial patch", () => {
  let variantId: string;

  beforeEach(async () => {
    await resetDatabase();
    resetCloudData();
    server.resetHandlers(...successHandlers);
    SyncEngine.resetInstance();

    const productId = await createProduct({ name: "Tee" });
    variantId = await createVariant({
      product_id: productId,
      size: "M",
      color: "Black",
      sku: "T-M-BLK",
    });
    await db.sync_queue.clear();
  });

  it("queues only the field that changed", async () => {
    await updateVariant(variantId, { color: "Navy" });

    const queued = await db.sync_queue.toArray();
    expect(queued).toHaveLength(1);
    expect(queued[0].type).toBe("VARIANT_UPDATE");
    expect(queued[0].payload).toEqual({ id: variantId, color: "Navy" });
  });

  it("sends an explicit null when a field is cleared", async () => {
    await updateVariant(variantId, { sku: "" });

    const queued = await db.sync_queue.toArray();
    expect(queued[0].payload).toEqual({ id: variantId, sku: null });
  });

  it("does not push when only the local archived flag changes", async () => {
    await updateVariant(variantId, { archived: true });

    expect(await db.sync_queue.count()).toBe(0);
    expect((await db.variants.get(variantId))?.archived).toBe(true);
  });

  it("POSTs the partial body, not the whole row", async () => {
    await updateVariant(variantId, { color: "Navy" });

    await SyncEngine.getInstance(engineConfig).processQueue(true);

    const patches = getVariantPatches();
    expect(patches).toHaveLength(1);
    expect(patches[0]).toEqual({ id: variantId, color: "Navy" });
    // The untouched fields must not ride along.
    expect(patches[0]).not.toHaveProperty("sku");
    expect(patches[0]).not.toHaveProperty("size");
    expect(patches[0]).not.toHaveProperty("product_id");
  });
});

describe("hardening — a partial pull still merges what worked", () => {
  beforeEach(async () => {
    await resetDatabase();
    resetCloudData();
    server.resetHandlers(...successHandlers);
    SyncEngine.resetInstance();
  });

  it("merges products, keeps the failure visible and reports it", async () => {
    setCloudData({
      products: [
        {
          id: "prod-partial",
          name: "Cloud Only",
          category_id: null,
          description: null,
          created_at: new Date().toISOString(),
        },
      ],
      variants: [],
      events: [],
    });
    server.use(
      http.get("*/inventory_events", () => HttpResponse.json({ message: "boom" }, { status: 503 }))
    );

    const result = await SyncEngine.getInstance(engineConfig).pullFromCloud();

    expect((await db.products.get("prod-partial"))?.name).toBe("Cloud Only");
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("ERROR");
    expect(result.changed).toBe(1);
    expect(getPullStatus().error).toMatch(/events/);
  });
});

describe("hardening — failed items are recoverable", () => {
  beforeEach(async () => {
    await resetDatabase();
    resetCloudData();
  });

  it("re-queues every FAILED item immediately (the UI Retry button)", async () => {
    const id = await db.sync_queue.add({
      type: "EVENT",
      payload: { id: "evt-1" },
      status: "FAILED",
      retries: 5,
      created_at: Date.now() - 1000,
    });

    expect(await retryAllFailedItems()).toBe(1);

    const item = await db.sync_queue.get(id);
    expect(item?.status).toBe("PENDING");
    expect(item?.retries).toBe(0);
  });

  it("stores the server error so the Topbar can explain the failure", async () => {
    const id = await db.sync_queue.add({
      type: "EVENT",
      payload: { id: "evt-2" },
      status: "PENDING",
      retries: 0,
      created_at: Date.now(),
    });

    await markFailed(id, "SERVER", "503 Service Unavailable");

    expect((await db.sync_queue.get(id))?.error_msg).toBe("503 Service Unavailable");
  });

  it("can reset a single failed item", async () => {
    const id = await db.sync_queue.add({
      type: "EVENT",
      payload: { id: "evt-3" },
      status: "FAILED",
      retries: 3,
      created_at: Date.now(),
    });

    await retryFailedItem(id);

    expect((await db.sync_queue.get(id))?.status).toBe("PENDING");
  });

  it("re-queues a local event that lost its queue row (orphan)", async () => {
    const event = {
      id: "evt-orphan",
      variant_id: "var-1",
      type: "SALE" as const,
      quantity: 1,
      created_at: Date.now(),
      synced: false,
    };
    await db.inventory_events.add(event);
    // No queue row at all — nothing would ever push this.

    expect(await requeueOrphanedEvents()).toBe(1);

    const queued = await db.sync_queue.toArray();
    expect(queued).toHaveLength(1);
    expect((queued[0].payload as { id: string }).id).toBe("evt-orphan");
  });

  it("does not double-queue an event that already has a queue row", async () => {
    const event = {
      id: "evt-queued",
      variant_id: "var-1",
      type: "SALE" as const,
      quantity: 1,
      created_at: Date.now(),
      synced: false,
    };
    await db.inventory_events.add(event);
    await db.sync_queue.add({
      type: "EVENT",
      payload: event,
      status: "PENDING",
      retries: 0,
      created_at: Date.now(),
    });

    expect(await requeueOrphanedEvents()).toBe(0);
    expect(await db.sync_queue.count()).toBe(1);
  });
});

