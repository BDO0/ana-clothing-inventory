// Integration tests — the hardening pass.
//
// Covers the three failure modes that made the app lie to the user:
//  1. Hard delete destroyed the shared, append-only inventory ledger.
//  2. VARIANT_UPDATE pushed the whole row, reverting the other device's edits.
//  3. `Promise.all` on a pull threw away the tables that answered fine.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { db, updateVariant } from "../../src/db/database";
import { createProduct, createVariant, archiveProduct, restoreProduct } from "../../src/engine/product-service";
import { getActiveProductsAlphabetical, getAllProductsAlphabetical } from "../../src/engine/queries";
import { SyncEngine } from "../../src/sync/sync-engine";
import { getPullStatus } from "../../src/sync/sync-monitor";
import { markFailed } from "../../src/sync/sync-queue";
import {
  retryAllFailedItems,
  retryFailedItem,
  requeueOrphanedEvents,
  requeueOrphanedCatalog,
  requeueRecoverableFailedItems,
} from "../../src/sync/sync-recovery";
import { server } from "../mocks/server";
import {
  successHandlers,
  setCloudData,
  resetCloudData,
  getVariantPatches,
  getProductPatches,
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

describe("hardening — legacy hard-delete rows are never replayed", () => {
  beforeEach(async () => {
    await resetDatabase();
    resetCloudData();
    server.resetHandlers(...successHandlers);
    SyncEngine.resetInstance();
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

  it("discards a legacy VARIANT_DELETE row as well", async () => {
    await db.sync_queue.add({
      type: "VARIANT_DELETE",
      payload: "var-legacy",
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

  it("does not push when nothing server-visible changed", async () => {
    await updateVariant(variantId, {});

    expect(await db.sync_queue.count()).toBe(0);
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

  it("re-queues unsynced products and variants that lost their queue rows", async () => {
    await db.products.add({
      id: "prod-orphan",
      name: "Orphan Shirt",
      created_at: Date.now(),
      synced: false,
    });
    await db.variants.add({
      id: "var-orphan",
      product_id: "prod-orphan",
      size: "M",
      color: "White",
      sku: "ORPHAN-M-WHT",
      synced: false,
    });

    expect(await requeueOrphanedCatalog()).toBe(2);

    const queued = await db.sync_queue.toArray();
    expect(queued.map((q) => q.type).sort()).toEqual(["PRODUCT", "VARIANT"]);
    // Idempotent on second run
    expect(await requeueOrphanedCatalog()).toBe(0);
  });

  it("re-queues previously FAILED 23503 items on startup for self-healing", async () => {
    const fkId = await db.sync_queue.add({
      type: "EVENT",
      payload: { id: "evt-fk" },
      status: "FAILED",
      retries: 1,
      created_at: Date.now(),
      error_msg: '|{"code":"23503","details":"Key is not present in table \\"variants\\"."}',
    });
    const badId = await db.sync_queue.add({
      type: "EVENT",
      payload: { id: "evt-bad" },
      status: "FAILED",
      retries: 1,
      created_at: Date.now(),
      error_msg: "400 Bad Request | invalid input syntax",
    });

    expect(await requeueRecoverableFailedItems()).toBe(1);
    expect((await db.sync_queue.get(fkId))?.status).toBe("PENDING");
    expect((await db.sync_queue.get(badId))?.status).toBe("FAILED");
  });
});

describe("hardening — 23503 FK self-healing and non-blocking queue", () => {
  beforeEach(async () => {
    await resetDatabase();
    resetCloudData();
    server.resetHandlers(...successHandlers);
    SyncEngine.resetInstance();
    Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
  });

  it("heals a 23503 EVENT failure by pushing missing parent product and variant first", async () => {
    const product = {
      id: "prod-missing",
      name: "Phased Out Jacket",
      created_at: Date.now(),
      synced: false,
    };
    const variant = {
      id: "var-missing",
      product_id: product.id,
      size: "L",
      color: "Navy",
      sku: "POJ-L-NVY",
      synced: false,
    };
    const event = {
      id: "evt-sale-1",
      variant_id: variant.id,
      type: "SALE" as const,
      quantity: 2,
      created_at: Date.now(),
      synced: false,
    };

    await db.products.add(product);
    await db.variants.add(variant);
    await db.inventory_events.add(event);
    await db.sync_queue.add({
      type: "EVENT",
      payload: event,
      status: "PENDING",
      retries: 0,
      created_at: Date.now(),
    });

    const cloudProducts = new Set<string>();
    const cloudVariants = new Set<string>();
    const cloudEvents: string[] = [];

    server.use(
      http.post("*/products", async ({ request }) => {
        const body = (await request.json()) as { id: string };
        cloudProducts.add(body.id);
        return HttpResponse.json({}, { status: 201 });
      }),
      http.post("*/variants", async ({ request }) => {
        const body = (await request.json()) as { id: string; product_id: string };
        if (!cloudProducts.has(body.product_id)) {
          return HttpResponse.json(
            { code: "23503", details: 'Key is not present in table "products".' },
            { status: 409 }
          );
        }
        cloudVariants.add(body.id);
        return HttpResponse.json({}, { status: 201 });
      }),
      http.post("*/inventory_events", async ({ request }) => {
        const body = (await request.json()) as { id: string; variant_id: string };
        if (!cloudVariants.has(body.variant_id)) {
          return HttpResponse.json(
            { code: "23503", details: 'Key is not present in table "variants".' },
            { status: 409 }
          );
        }
        cloudEvents.push(body.id);
        return HttpResponse.json({}, { status: 201 });
      })
    );

    await SyncEngine.getInstance(engineConfig).processQueue(true);

    expect(cloudProducts.has(product.id)).toBe(true);
    expect(cloudVariants.has(variant.id)).toBe(true);
    expect(cloudEvents).toEqual([event.id]);
    expect((await db.products.get(product.id))?.synced).toBe(true);
    expect((await db.variants.get(variant.id))?.synced).toBe(true);
    expect((await db.inventory_events.get(event.id))?.synced).toBe(true);
    expect(await db.sync_queue.where("status").equals("PENDING").count()).toBe(0);
    expect(await db.sync_queue.where("status").equals("FAILED").count()).toBe(0);
  });

  it("recovers from a SKU collision while healing a missing parent variant", async () => {
    const product = {
      id: "prod-sku",
      name: "Polo",
      created_at: Date.now(),
      synced: true,
    };
    const variant = {
      id: "var-old-id",
      product_id: product.id,
      size: "M",
      color: "Black",
      sku: "DUPLICATE-SKU",
      synced: false,
    };
    const event = {
      id: "evt-sku-sale",
      variant_id: variant.id,
      type: "SALE" as const,
      quantity: 1,
      created_at: Date.now(),
      synced: false,
    };

    await db.products.add(product);
    await db.variants.add(variant);
    await db.inventory_events.add(event);
    await db.sync_queue.add({
      type: "EVENT",
      payload: event,
      status: "PENDING",
      retries: 0,
      created_at: Date.now(),
    });

    const cloudVariants = new Map<string, { id: string; sku?: string }>();
    const cloudEvents: string[] = [];

    server.use(
      http.post("*/products", () => HttpResponse.json({}, { status: 201 })),
      http.post("*/variants", async ({ request }) => {
        const body = (await request.json()) as { id: string; sku?: string };
        if (body.sku === "DUPLICATE-SKU") {
          return HttpResponse.json(
            { code: "23505", message: 'duplicate key value violates unique constraint "variants_sku_key"' },
            { status: 409 }
          );
        }
        cloudVariants.set(body.id, body);
        return HttpResponse.json({}, { status: 201 });
      }),
      http.post("*/inventory_events", async ({ request }) => {
        const body = (await request.json()) as { id: string; variant_id: string };
        if (!cloudVariants.has(body.variant_id)) {
          return HttpResponse.json(
            { code: "23503", details: 'Key is not present in table "variants".' },
            { status: 409 }
          );
        }
        cloudEvents.push(body.id);
        return HttpResponse.json({}, { status: 201 });
      })
    );

    await SyncEngine.getInstance(engineConfig).processQueue(true);

    expect(cloudEvents).toEqual([event.id]);
    expect(cloudVariants.get(variant.id)?.sku).toBeUndefined();
    expect((await db.inventory_events.get(event.id))?.synced).toBe(true);
  });

  it("retries without user_id when an event hits a 23503 on auth.users", async () => {
    const event = {
      id: "evt-bad-user",
      variant_id: "var-ok",
      type: "SALE" as const,
      quantity: 1,
      created_at: Date.now(),
      synced: false,
      user_id: "deleted-user-uuid",
    };

    await db.inventory_events.add(event);
    await db.sync_queue.add({
      type: "EVENT",
      payload: event,
      status: "PENDING",
      retries: 0,
      created_at: Date.now(),
    });

    const received: Array<{ id: string; user_id?: string }> = [];
    server.use(
      http.post("*/inventory_events", async ({ request }) => {
        const body = (await request.json()) as { id: string; user_id?: string };
        if (body.user_id) {
          return HttpResponse.json(
            { code: "23503", details: 'Key (user_id)=(deleted-user-uuid) is not present in table "users".' },
            { status: 409 }
          );
        }
        received.push(body);
        return HttpResponse.json({}, { status: 201 });
      })
    );

    await SyncEngine.getInstance(engineConfig).processQueue(true);

    expect(received).toHaveLength(1);
    expect(received[0].user_id).toBeUndefined();
    expect((await db.inventory_events.get(event.id))?.synced).toBe(true);
  });

  it("does not let one unrecoverable VALIDATION failure block subsequent valid events", async () => {
    const brokenEvent = {
      id: "evt-unrecoverable",
      variant_id: "var-nowhere", // missing both locally and remotely
      type: "SALE" as const,
      quantity: 1,
      created_at: Date.now() - 2000,
      synced: false,
    };
    const validEvent1 = {
      id: "evt-good-1",
      variant_id: "var-healthy",
      type: "SALE" as const,
      quantity: 3,
      created_at: Date.now() - 1000,
      synced: false,
    };
    const validEvent2 = {
      id: "evt-good-2",
      variant_id: "var-healthy",
      type: "SALE" as const,
      quantity: 2,
      created_at: Date.now(),
      synced: false,
    };

    await db.inventory_events.bulkAdd([brokenEvent, validEvent1, validEvent2]);
    await db.sync_queue.bulkAdd([
      { type: "EVENT", payload: brokenEvent, status: "PENDING", retries: 0, created_at: 1000 },
      { type: "EVENT", payload: validEvent1, status: "PENDING", retries: 0, created_at: 2000 },
      { type: "EVENT", payload: validEvent2, status: "PENDING", retries: 0, created_at: 3000 },
    ]);

    const syncedIds: string[] = [];
    server.use(
      http.post("*/inventory_events", async ({ request }) => {
        const body = (await request.json()) as { id: string; variant_id: string };
        if (body.variant_id === "var-nowhere") {
          return HttpResponse.json(
            { code: "23503", details: 'Key is not present in table "variants".' },
            { status: 409 }
          );
        }
        syncedIds.push(body.id);
        return HttpResponse.json({}, { status: 201 });
      })
    );

    await SyncEngine.getInstance(engineConfig).processQueue(true);

    expect(syncedIds).toEqual(["evt-good-1", "evt-good-2"]);
    expect(await db.sync_queue.where("status").equals("PENDING").count()).toBe(0);
    expect(await db.sync_queue.where("status").equals("FAILED").count()).toBe(1);
    expect(await db.sync_queue.where("status").equals("SYNCED").count()).toBe(2);
  });

  it("pushes PRODUCT before VARIANT before EVENT even when re-queued out of timestamp order", async () => {
    const product = { id: "p-order", name: "Ordered Tee", created_at: 3000, synced: false };
    const variant = { id: "v-order", product_id: "p-order", size: "M", color: "Red", sku: "ORD-M", synced: false };
    const event = { id: "e-order", variant_id: "v-order", type: "SALE" as const, quantity: 1, created_at: 1000, synced: false };

    await db.products.add(product);
    await db.variants.add(variant);
    await db.inventory_events.add(event);

    // Deliberately inverted timestamps (event oldest, product newest)
    await db.sync_queue.bulkAdd([
      { type: "EVENT", payload: event, status: "PENDING", retries: 0, created_at: 1000 },
      { type: "VARIANT", payload: variant, status: "PENDING", retries: 0, created_at: 2000 },
      { type: "PRODUCT", payload: product, status: "PENDING", retries: 0, created_at: 3000 },
    ]);

    const order: string[] = [];
    server.use(
      http.post("*/products", () => {
        order.push("PRODUCT");
        return HttpResponse.json({}, { status: 201 });
      }),
      http.post("*/variants", () => {
        order.push("VARIANT");
        return HttpResponse.json({}, { status: 201 });
      }),
      http.post("*/inventory_events", () => {
        order.push("EVENT");
        return HttpResponse.json({}, { status: 201 });
      })
    );

    await SyncEngine.getInstance(engineConfig).processQueue(true);

    expect(order).toEqual(["PRODUCT", "VARIANT", "EVENT"]);
  });
});

describe("cloud-synced product phase-out (archive & restore)", () => {
  beforeEach(async () => {
    await resetDatabase();
    resetCloudData();
    server.resetHandlers(...successHandlers);
    SyncEngine.resetInstance();
    Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
  });

  it("pushes archived_at ISO timestamp on archive and explicit null on restore", async () => {
    const productId = await createProduct({ name: "Seasonal Cardigan" });
    await db.sync_queue.clear();

    await archiveProduct(productId);
    expect((await getActiveProductsAlphabetical()).map((p) => p.id)).toEqual([]);
    expect((await getAllProductsAlphabetical()).map((p) => p.id)).toEqual([productId]);

    await SyncEngine.getInstance(engineConfig).processQueue(true);

    const patchesAfterArchive = getProductPatches();
    expect(patchesAfterArchive).toHaveLength(1);
    expect(typeof patchesAfterArchive[0].archived_at).toBe("string");

    await restoreProduct(productId);
    expect((await getActiveProductsAlphabetical()).map((p) => p.id)).toEqual([productId]);

    await SyncEngine.getInstance(engineConfig).processQueue(true);

    const patchesAfterRestore = getProductPatches();
    expect(patchesAfterRestore).toHaveLength(2);
    expect(patchesAfterRestore[1].archived_at).toBeNull();
  });

  it("pulls remote archived_at changes onto another device", async () => {
    const archivedIso = "2026-12-02T10:00:00.000Z";
    setCloudData({
      products: [
        {
          id: "prod-remote-arch",
          name: "Discontinued Jacket",
          category_id: null,
          description: null,
          created_at: "2026-01-01T00:00:00.000Z",
          archived_at: archivedIso,
        },
      ],
      variants: [],
      events: [],
    });

    await SyncEngine.getInstance(engineConfig).pullFromCloud();

    const stored = await db.products.get("prod-remote-arch");
    expect(stored?.archived_at).toBe(Date.parse(archivedIso));
    expect(await getActiveProductsAlphabetical()).toHaveLength(0);
    expect(await getAllProductsAlphabetical()).toHaveLength(1);

    // Remote device restores it
    setCloudData({
      products: [
        {
          id: "prod-remote-arch",
          name: "Discontinued Jacket",
          category_id: null,
          description: null,
          created_at: "2026-01-01T00:00:00.000Z",
          archived_at: null,
        },
      ],
    });

    const result = await SyncEngine.getInstance(engineConfig).pullFromCloud();
    expect(result.changed).toBe(1);
    expect((await db.products.get("prod-remote-arch"))?.archived_at).toBeNull();
    expect(await getActiveProductsAlphabetical()).toHaveLength(1);
  });
});

