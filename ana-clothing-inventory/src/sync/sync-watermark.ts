// Sync watermark — how far the event log has been pulled.
//
// Every 30s tick used to download the entire `inventory_events` table and hand
// it to mergeFromCloud, which then had to diff thousands of rows to discover
// that nothing changed. The watermark lets a pull ask PostgREST for
// `created_at >= watermark - overlap` instead, so the request size tracks what
// actually happened rather than how long the shop has existed.
//
// Two safety rules:
//  • OVERLAP: re-read a few minutes before the watermark. Events can be written
//    with a slightly older timestamp (clock skew between phones, a queued write
//    uploaded late), and a hard watermark would create a permanent hole.
//    Re-reading is free — mergeFromCloud only inserts ids it does not have.
//  • A FULL PULL STILL HAPPENS ONCE PER SESSION (and on demand from History's
//    "Resync from cloud"): `created_at` is the time the movement happened on
//    the recording phone, so a device that was offline for days uploads old
//    timestamps that a watermark query would never reach. See SyncEngine's
//    `needsFullPull`.
//  • Never clear old events: stock is derived from the whole log, so a partial
//    local history would corrupt every stock number.

import { db } from "../db/database";

const WATERMARK_KEY = "events_watermark";

/** Re-read window behind the watermark. */
export const PULL_OVERLAP_MS = 5 * 60_000;

/** Newest event timestamp this device has merged, or null when unknown. */
export async function getEventWatermark(): Promise<number | null> {
  const row = await db.sync_meta.get(WATERMARK_KEY);
  if (!row) return null;
  const value = Number(row.value);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** Record the newest merged event timestamp (monotonic: never goes backwards). */
export async function setEventWatermark(value: number): Promise<void> {
  if (!Number.isFinite(value) || value <= 0) return;
  const current = await getEventWatermark();
  if (current !== null && current >= value) return;
  await db.sync_meta.put({ key: WATERMARK_KEY, value: String(Math.floor(value)) });
}

/** Forget the watermark → the next pull is a full download. */
export async function clearEventWatermark(): Promise<void> {
  await db.sync_meta.delete(WATERMARK_KEY);
}

/**
 * `created_at` lower bound for the next events pull, or `undefined` for a full
 * pull (no watermark yet, e.g. first run after an update).
 */
export async function getPullSince(): Promise<number | undefined> {
  const watermark = await getEventWatermark();
  if (watermark === null) return undefined;
  return Math.max(0, watermark - PULL_OVERLAP_MS);
}
