// Test setup — polyfill IndexedDB + MSW lifecycle before any test code runs
import "fake-indexeddb/auto";
import { server } from "./mocks/server";
import { setSupabaseConfigured } from "../src/db/database";

// `appendEvent()` only writes to sync_queue when Supabase is configured, so
// without this every queue assertion in the suite silently ran against an empty
// queue (12 tests were red on `main` because of it). Tests drive the queue
// explicitly via `engine.processQueue()`, and the singleton engine has no
// credentials until a test supplies them, so the fire-and-forget
// `triggerSync()` inside appendEvent stays a no-op here.
beforeEach(() => setSupabaseConfigured(true));

beforeAll(() => server.listen({ onUnhandledRequest: "bypass" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
