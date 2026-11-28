// Integration tests — the INBOUND half of sync (cloud → this device).
// This is the path that was broken: a device that never writes anything only
// ever pulls, so "pull silently merged nothing" looked exactly like "Synced".
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { db, mergeFromCloud } from "../../src/db/database";
import { SyncEngine } from "../../src/sync/sync-engine";
import { getPullStatus } from "../../src/sync/sync-monitor";
import { onSyncPulled } from "../../src/sync/sync-events";
import { server } from "../mocks/server";
import {
  successHandlers,
  setCloudData,
  resetCloudData,
  createFailureHandlers,
  getEventGetUrls,
} from "../mocks/supabaseHandlers";
import { resetDatabase } from "../utils/testHelpers";
import type { InventoryEvent, Product, Variant } from "../../src/db/models";

// A pull is only allowed once a session exists (RLS would return 200 [] for an
// anonymous read). Simulate an authenticated session for these tests.
vi.mock("../../src/auth/auth-service", () => ({
  getAuthToken: () => "test-access-token",
  isAuthEnabled: () => true,
  getCurrentUserId: () => "test-user-id",
  supabase: null,
}));

const iso = (ms: number) => new Date(ms).toISOString();
const T0 = Date.UTC(2024, 0, 1, 12, 0, 0);

const cloudProduct = {
  id: "prod-1",
  name: "Cloud Hoodie",
  category_id: null,
  description: null,
  created_at: iso(T0),
};

const cloudVariant = {
  id: "var-1",
  product_id: "prod-1",
  size: "M",
  color: "Black",
  sku: "CH-M-BLK",
  barcode: null,
};

const cloudEvent = {
  id: "evt-1",
  variant_id: "var-1",
  type: "STOCK_IN",
  quantity: 25,
  reference: "PO-9",
  note: null,
  created_at: iso(T0 + 1000),
  synced: true,
};

/** Local-model snapshots fed to mergeFromCloud(). */
const localProduct = (over: Partial<Product> = {}): Product => ({
  id: "prod-1",
  name: "Cloud Hoodie",
  created_at: T0,
  synced: true,
  ...over,
});

const localVariant = (over: Partial<Variant> = {}): Variant => ({
  id: "var-1",
  product_id: "prod-1",
  size: "M",
  color: "Black",
  sku: "CH-M-BLK",
  synced: true,
  ...over,
});

const localEvent = (over: Partial<InventoryEvent> = {}): InventoryEvent => ({
  id: "evt-1",
  variant_id: "var-1",
  type: "STOCK_IN",
  quantity: 25,
  created_at: T0 + 1000,
  synced: true,
  ...over,
});

describe("mergeFromCloud — inbound merge rules", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("writes cloud rows that do not exist locally and reports the change count", async () => {
    const result = await mergeFromCloud(
      [localProduct()],
      [localVariant()],
      [localEvent()]
    );

    expect(result).toEqual({ products: 1, variants: 1, events: 1, changed: 3 });
    expect(await db.products.count()).toBe(1);
    expect(await db.variants.count()).toBe(1);
    expect(await db.inventory_events.count()).toBe(1);

    const stored = await db.products.get("prod-1");
    expect(stored?.name).toBe("Cloud Hoodie");
    expect(stored?.synced).toBe(true);
  });

  it("is a no-op when the local database already matches the cloud", async () => {
    await mergeFromCloud([localProduct()], [localVariant()], [localEvent()]);

    const second = await mergeFromCloud(
      [localProduct()],
      [localVariant()],
      [localEvent()]
    );

    // Nothing new → the UI must not be told to reload.
    expect(second.changed).toBe(0);
  });

  it("applies remote edits to rows that are already synced", async () => {
    await mergeFromCloud([localProduct()], [], []);

    const result = await mergeFromCloud(
      [localProduct({ name: "Renamed In Cloud" })],
      [],
      []
    );

    expect(result.products).toBe(1);
    expect((await db.products.get("prod-1"))?.name).toBe("Renamed In Cloud");
  });

  it("does not overwrite a row that still has a PENDING outbound write", async () => {
    await mergeFromCloud(
      [localProduct({ name: "Local Pending Rename", synced: false })],
      [],
      []
    );

    await db.sync_queue.add({
      type: "PRODUCT_UPDATE",
      payload: { id: "prod-1", name: "Local Pending Rename", created_at: T0 },
      status: "PENDING",
      retries: 0,
      created_at: Date.now(),
    });

    const result = await mergeFromCloud(
      [localProduct({ name: "Stale Cloud Name" })],
      [],
      []
    );

    expect(result.products).toBe(0);
    expect((await db.products.get("prod-1"))?.name).toBe("Local Pending Rename");
  });

  it("never lets a stale cloud row resurrect a variant that is pending deletion", async () => {
    await mergeFromCloud([], [localVariant()], []);

    await db.sync_queue.add({
      type: "VARIANT_DELETE",
      payload: "var-1",
      status: "PENDING",
      retries: 0,
      created_at: Date.now(),
    });

    const result = await mergeFromCloud(
      [],
      [localVariant({ sku: "CHANGED-IN-CLOUD" })],
      []
    );

    expect(result.variants).toBe(0);
    expect((await db.variants.get("var-1"))?.sku).toBe("CH-M-BLK");
  });

  it("accepts cloud data for a row whose push failed permanently (no pending item)", async () => {
    // synced=false but nothing is queued: this row used to be frozen forever.
    await mergeFromCloud(
      [localProduct({ name: "Stuck Local", synced: false })],
      [],
      []
    );

    const result = await mergeFromCloud([localProduct({ name: "Cloud Truth" })], [], []);

    expect(result.products).toBe(1);
    const stored = await db.products.get("prod-1");
    expect(stored?.name).toBe("Cloud Truth");
    expect(stored?.synced).toBe(true);
  });

  it("clears a stale synced:false flag when the row is confirmed in the cloud", async () => {
    await mergeFromCloud([localProduct({ synced: false })], [], []);
    expect((await db.products.get("prod-1"))?.synced).toBe(false);

    const result = await mergeFromCloud([localProduct()], [], []);

    expect(result.products).toBe(1);
    expect((await db.products.get("prod-1"))?.synced).toBe(true);
  });

  it("marks a locally-unsynced event as synced once it exists in the cloud", async () => {
    await mergeFromCloud([], [], [localEvent({ synced: false })]);
    expect((await db.inventory_events.get("evt-1"))?.synced).toBe(false);

    const result = await mergeFromCloud([], [], [localEvent()]);

    // Confirming the flag is not a content change → no UI reload
    expect(result.changed).toBe(0);
    expect((await db.inventory_events.get("evt-1"))?.synced).toBe(true);
  });
});

describe("pullFromCloud — inbound sync over HTTP", () => {
  beforeEach(async () => {
    await resetDatabase();
    resetCloudData();
    server.resetHandlers(...successHandlers);
    SyncEngine.resetInstance();
    setCloudData({
      products: [cloudProduct],
      variants: [cloudVariant],
      events: [cloudEvent],
    });
    Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
  });

  afterEach(() => {
    SyncEngine.resetInstance();
    resetCloudData();
  });

  function makeEngine(): SyncEngine {
    return SyncEngine.getInstance({
      supabaseUrl: "https://mock.supabase.co",
      supabaseKey: "mock-anon-key",
    });
  }

  it("merges remote rows into IndexedDB and notifies the UI once", async () => {
    const engine = makeEngine();
    let notified = 0;
    const unsubscribe = onSyncPulled(() => {
      notified += 1;
    });

    try {
      const result = await engine.pullFromCloud();

      expect(result.ok).toBe(true);
      expect(result.changed).toBe(3);
      expect(await db.products.count()).toBe(1);
      expect(await db.variants.count()).toBe(1);
      expect(await db.inventory_events.count()).toBe(1);

      const storedEvent = await db.inventory_events.get("evt-1");
      expect(storedEvent?.quantity).toBe(25);
      expect(storedEvent?.variant_id).toBe("var-1");
      // ISO timestamp from PostgREST must come back as epoch ms locally
      expect(storedEvent?.created_at).toBe(T0 + 1000);
      expect(storedEvent?.synced).toBe(true);

      expect(notified).toBe(1);
      expect(getPullStatus().error).toBeNull();
      expect(getPullStatus().counts).toEqual({ products: 1, variants: 1, events: 1 });
    } finally {
      unsubscribe();
    }
  });

  it("does not notify the UI when the cloud has nothing new", async () => {
    const engine = makeEngine();
    await engine.pullFromCloud();

    let notified = 0;
    const unsubscribe = onSyncPulled(() => {
      notified += 1;
    });

    try {
      const second = await engine.pullFromCloud();
      expect(second.ok).toBe(true);
      expect(second.changed).toBe(0);
      expect(notified).toBe(0);
    } finally {
      unsubscribe();
    }
  });

  it("keeps remote changes that arrive after the first pull", async () => {
    const engine = makeEngine();
    await engine.pullFromCloud();

    // Another device records a sale
    setCloudData({
      events: [
        cloudEvent,
        {
          id: "evt-2",
          variant_id: "var-1",
          type: "SALE",
          quantity: 3,
          reference: null,
          note: null,
          created_at: iso(T0 + 2000),
          synced: true,
        },
      ],
    });

    const result = await engine.pullFromCloud();
    expect(result.changed).toBe(1);
    expect(await db.inventory_events.count()).toBe(2);
  });

  it("surfaces HTTP failures instead of reporting a successful empty pull", async () => {
    const engine = makeEngine();
    server.use(...createFailureHandlers());

    const result = await engine.pullFromCloud();

    expect(result.ok).toBe(false);
    expect(result.reason).toBe("ERROR");
    expect(getPullStatus().error).toContain("503");

    // One failing table used to throw away the tables that answered fine, so a
    // single broken endpoint left the device stale while the pull reported
    // nothing. Now the healthy tables are merged and only the broken one is
    // missing — and the failure is still reported above.
    expect(await db.products.count()).toBe(1);
    expect(await db.variants.count()).toBe(1);
    expect(await db.inventory_events.count()).toBe(0);
    expect(result.changed).toBe(2);
  });

  it("collapses concurrent pulls (timer + realtime) into one merge", async () => {
    const engine = makeEngine();

    const [a, b] = await Promise.all([
      engine.pullFromCloud(),
      engine.pullFromCloud(),
    ]);

    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    expect(await db.inventory_events.count()).toBe(1);
  });

  it("skips the pull when Supabase is not configured", async () => {
    SyncEngine.resetInstance();
    const engine = SyncEngine.getInstance();

    const result = await engine.pullFromCloud();
    expect(result).toEqual({ ok: false, reason: "NOT_CONFIGURED" });
  });
});

describe("pullFromCloud — incremental event cursor", () => {
  beforeEach(async () => {
    await resetDatabase();
    resetCloudData();
    server.resetHandlers(...successHandlers);
    SyncEngine.resetInstance();
    setCloudData({
      products: [cloudProduct],
      variants: [cloudVariant],
      events: [cloudEvent],
    });
    Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
  });

  afterEach(() => {
    SyncEngine.resetInstance();
    resetCloudData();
  });

  function makeEngine(): SyncEngine {
    return SyncEngine.getInstance({
      supabaseUrl: "https://mock.supabase.co",
      supabaseKey: "mock-anon-key",
    });
  }

  it("downloads everything once, then only the delta", async () => {
    const engine = makeEngine();
    await engine.pullFromCloud();

    // No watermark yet → a full pull (no created_at filter).
    const first = new URL(getEventGetUrls()[0]);
    expect(first.searchParams.get("created_at")).toBeNull();

    await engine.pullFromCloud();

    // Newest known event is T0+1000; the cursor rewinds by the 5-minute overlap.
    const second = new URL(getEventGetUrls()[1]);
    expect(second.searchParams.get("created_at")).toBe(
      `gte.${iso(T0 + 1000 - 5 * 60_000)}`
    );
  });

  it("keeps the overlap wide enough for an event uploaded late", async () => {
    const engine = makeEngine();
    await engine.pullFromCloud();

    // A phone with a slow clock records a movement one minute "in the past".
    const lateTimestamp = T0 + 1000 - 60_000;
    setCloudData({
      events: [
        cloudEvent,
        {
          id: "evt-late",
          variant_id: "var-1",
          type: "SALE",
          quantity: 1,
          reference: null,
          note: null,
          created_at: iso(lateTimestamp),
          synced: true,
        },
      ],
    });

    const result = await engine.pullFromCloud();
    expect(result.ok).toBe(true);

    const url = new URL(getEventGetUrls()[1]);
    const cursor = url.searchParams.get("created_at") ?? "";
    expect(cursor.startsWith("gte.")).toBe(true);
    // The request must reach back further than the late event, otherwise it
    // would be invisible on this device forever.
    expect(Date.parse(cursor.slice(4))).toBeLessThanOrEqual(lateTimestamp);
    expect(await db.inventory_events.get("evt-late")).toBeDefined();
  });

  it("resyncFromCloud clears the cursor and re-downloads without duplicating", async () => {
    const engine = makeEngine();
    await engine.pullFromCloud();
    await engine.pullFromCloud();
    expect(new URL(getEventGetUrls()[1]).searchParams.get("created_at")).not.toBeNull();

    const result = await engine.resyncFromCloud();

    expect(result.ok).toBe(true);
    const third = new URL(getEventGetUrls()[2]);
    expect(third.searchParams.get("created_at")).toBeNull();
    // Events are append-only: re-reading the whole table must not duplicate.
    expect(await db.inventory_events.count()).toBe(1);
  });

  it("ignores a stale watermark on the first pull of a new session", async () => {
    const engine = makeEngine();
    await engine.pullFromCloud();
    await engine.pullFromCloud();
    expect(new URL(getEventGetUrls()[1]).searchParams.get("created_at")).not.toBeNull();

    // "App relaunch": a device that was offline may have uploaded week-old
    // events (created_at is client time), so the session still starts with a
    // full read and only the 30s ticks use the cursor.
    SyncEngine.resetInstance();
    const relaunched = makeEngine();
    await relaunched.pullFromCloud();

    expect(new URL(getEventGetUrls()[2]).searchParams.get("created_at")).toBeNull();
  });

  it("does not resync when Supabase is not configured", async () => {
    SyncEngine.resetInstance();
    const engine = SyncEngine.getInstance();

    expect(await engine.resyncFromCloud()).toEqual({ ok: false, reason: "NOT_CONFIGURED" });
  });
});

