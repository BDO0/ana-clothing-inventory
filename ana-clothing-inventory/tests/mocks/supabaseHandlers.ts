// MSW handlers — mocks Supabase REST API for sync engine testing
import { http, HttpResponse, delay } from "msw";

// In-memory store to simulate Supabase behavior
let storedEvents: unknown[] = [];
let storedProducts: unknown[] = [];
let storedVariants: unknown[] = [];

export function getStoredEvents(): unknown[] {
  return storedEvents;
}

export function getStoredProducts(): unknown[] {
  return storedProducts;
}

export function getStoredVariants(): unknown[] {
  return storedVariants;
}

export function clearStoredEvents(): void {
  storedEvents = [];
}

/**
 * Seed the fake cloud so a pull can be exercised.
 * Rows must already be in DTO shape (ISO timestamps, snake_case).
 */
export function setCloudData(data: {
  products?: unknown[];
  variants?: unknown[];
  events?: unknown[];
}): void {
  if (data.products) storedProducts = data.products;
  if (data.variants) storedVariants = data.variants;
  if (data.events) storedEvents = data.events;
}

/** Reset all fake-cloud tables. */
export function resetCloudData(): void {
  storedProducts = [];
  storedVariants = [];
  storedEvents = [];
}

// Default success handlers
const baseSuccessHandlers = [
  // POST /inventory_events — accepts single or batch array
  http.post("*/inventory_events", async ({ request }) => {
    const body = await request.json();
    // Support both single event POST and batch POST (array)
    if (Array.isArray(body)) {
      storedEvents.push(...body);
    } else {
      storedEvents.push(body);
    }
    const first = Array.isArray(body) ? (body[0] as Record<string, unknown> | undefined) : body;
    return HttpResponse.json({ success: true, id: (first as Record<string, unknown>)?.id ?? "supabase-id" }, { status: 201 });
  }),

  // GET /inventory_events — list events
  http.get("*/inventory_events", () => {
    return HttpResponse.json(storedEvents, { status: 200 });
  }),

  // GET /products — list products (used by pullFromCloud)
  http.get("*/products", () => {
    return HttpResponse.json(storedProducts, { status: 200 });
  }),

  // GET /variants — list variants (used by pullFromCloud)
  http.get("*/variants", () => {
    return HttpResponse.json(storedVariants, { status: 200 });
  }),
];

export const handlers = baseSuccessHandlers;
export const successHandlers = baseSuccessHandlers;

// ---- Error simulation handlers ----

export function createFailureHandlers() {
  return [
    http.post("*/inventory_events", async () => {
      await delay(100);
      return HttpResponse.json({ error: "Internal Server Error" }, { status: 500 });
    }),
    http.get("*/inventory_events", async () => {
      await delay(100);
      return HttpResponse.json({ error: "Service Unavailable" }, { status: 503 });
    }),
  ];
}

export function createTimeoutHandlers() {
  return [
    http.post("*/inventory_events", async () => {
      await delay(10_000); // never resolves in time
      return HttpResponse.json({}, { status: 200 });
    }),
    http.get("*/inventory_events", async () => {
      return HttpResponse.json([], { status: 200 });
    }),
  ];
}

export function createValidationErrorHandlers() {
  return [
    http.post("*/inventory_events", async () => {
      return HttpResponse.json({ error: "Validation failed: variant_id is required" }, { status: 400 });
    }),
    http.get("*/inventory_events", async () => {
      return HttpResponse.json([], { status: 200 });
    }),
  ];
}