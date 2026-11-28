// Date helpers shared by the Ledger and History screens.
//
// Everything here works in LOCAL time: a shop's "today" is the shop's wall
// clock, not UTC. `<input type="date">` produces "YYYY-MM-DD" and
// `new Date("YYYY-MM-DD")` parses that as UTC midnight, which silently shifts
// the day by the timezone offset. Every Date below is therefore built from
// explicit year/month/day parts.

export const DAY_MS = 86_400_000;

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** First millisecond of the day containing `date` (local time). */
export function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** Last millisecond of the day containing `date` (local time). */
export function endOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999).getTime();
}

/** "YYYY-MM-DD" → Date at local midnight. Returns null for anything malformed. */
export function parseDateInput(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const date = new Date(year, month, day);
  if (Number.isNaN(date.getTime())) return null;
  // JS rolls impossible dates over (Feb 31 → Mar 3), so verify what we got.
  if (date.getFullYear() !== year || date.getMonth() !== month || date.getDate() !== day) {
    return null;
  }
  return date;
}

/** Epoch ms → "YYYY-MM-DD" in local time. */
export function toDateInput(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Inclusive bounds of a month. `month` is 0-indexed, like Date.getMonth(). */
export function monthBounds(year: number, month: number): {
  start: number;
  end: number;
  daysInMonth: number;
} {
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  return {
    start: new Date(year, month, 1, 0, 0, 0, 0).getTime(),
    end: new Date(year, month, daysInMonth, 23, 59, 59, 999).getTime(),
    daysInMonth,
  };
}

/** Date → "YYYY-MM" for `<input type="month">`. */
export function toMonthInput(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;
}

/** "YYYY-MM" → Date on the first day of that month. Null when malformed. */
export function parseMonthInput(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  if (month < 0 || month > 11) return null;
  const date = new Date(year, month, 1);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Human label such as "Nov 1 – Nov 30, 2026" (single day → "Nov 5, 2026"). */
export function formatDateRange(from: number, to: number): string {
  const sameDay = toDateInput(from) === toDateInput(to);
  const f = new Date(from);
  const t = new Date(to);
  const sameYear = f.getFullYear() === t.getFullYear();
  if (sameDay) {
    return t.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  }
  const fromLabel = f.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
  const toLabel = t.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  return `${fromLabel} – ${toLabel}`;
}
