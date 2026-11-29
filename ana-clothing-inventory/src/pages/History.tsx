// History — the audit trail.
//
// What this screen guarantees:
//   • Every row shown can be traced: date range, product, variant and type are
//     all explicit, and the range defaults to the current month instead of
//     quietly showing "the last 100 events".
//   • Reads are index-bounded (Dexie v3 compound indexes), not full scans.
//   • 50 rows per page with "Load more"; the header always says
//     "Showing X of Y" so nobody mistakes the first page for the whole result.
//   • The CSV export covers the whole filtered window, not just the visible
//     page — exporting half a month because it was still paged would be a lie.
//   • Deep links work: /history?variant=…&from=2026-11-01&to=2026-11-30
//     (used by the Ledger's product names, day cells and the dashboard feed).

import { Fragment, useCallback, useEffect, useMemo, useState } from "react"
import {
  ChevronDown,
  ChevronRight,
  Download,
  RefreshCw,
  X,
} from "lucide-react"
import {
  getAllProductsAlphabetical,
  getAllVariants,
  queryEventWindow,
  EVENT_WINDOW_LIMIT,
  type EventFilter,
  type EventWindow,
} from "../engine/queries"
import { onSyncPulled } from "../sync/sync-events"
import { syncEngine } from "../sync/sync-engine"
import type { Product, Variant } from "../db/models"
import Card from "../ui/components/Card"
import { Card as SurfaceCard } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import { downloadCsv, type CsvCell } from "../lib/csv"
import {
  endOfDay,
  formatDateRange,
  monthBounds,
  parseDateInput,
  parseMonthInput,
  startOfDay,
  toDateInput,
  toMonthInput,
} from "../lib/date-range"

const PAGE_SIZE = 50
const FILTER_KEY = "ana.history.filters"
const EVENT_TYPES = ["STOCK_IN", "SALE", "RETURN", "ADJUSTMENT"] as const

type RangeMode = "today" | "yesterday" | "week" | "month" | "custom"

interface RangeState {
  mode: RangeMode
  /** "YYYY-MM-DD" inclusive */
  from: string
  /** "YYYY-MM-DD" inclusive */
  to: string
}

interface HistoryQuery {
  pId: string
  vId: string
  type: string
  range: RangeState
}

// Static — defined once so it never invalidates render loops.
const typeDots: Record<string, string> = {
  STOCK_IN: "bg-event-stock-in",
  SALE: "bg-event-sale",
  RETURN: "bg-event-return",
  ADJUSTMENT: "bg-event-adjustment",
}

const typeLabels: Record<string, string> = {
  STOCK_IN: "Stock in",
  SALE: "Sale",
  RETURN: "Return",
  ADJUSTMENT: "Adjustment",
}

const RANGE_LABELS: { mode: Exclude<RangeMode, "custom">; label: string }[] = [
  { mode: "today", label: "Today" },
  { mode: "yesterday", label: "Yesterday" },
  { mode: "week", label: "Last 7 days" },
  { mode: "month", label: "This month" },
]

function isEventType(value: string): value is (typeof EVENT_TYPES)[number] {
  return (EVENT_TYPES as readonly string[]).includes(value)
}

/** Calendar-day arithmetic in local time (never `±86_400_000`, DST-safe). */
function shiftDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days)
}

function rangeFromMode(mode: Exclude<RangeMode, "custom">): RangeState {
  const today = new Date()
  if (mode === "today") {
    const day = toDateInput(startOfDay(today))
    return { mode, from: day, to: day }
  }
  if (mode === "yesterday") {
    const day = toDateInput(shiftDays(today, -1).getTime())
    return { mode, from: day, to: day }
  }
  if (mode === "week") {
    return {
      mode,
      from: toDateInput(shiftDays(today, -6).getTime()),
      to: toDateInput(today.getTime()),
    }
  }
  const { start, end } = monthBounds(today.getFullYear(), today.getMonth())
  return { mode: "month", from: toDateInput(start), to: toDateInput(end) }
}

/** Persistent filter state — only read when the URL carries no deep link. */
function readSavedQuery(): HistoryQuery | null {
  if (typeof sessionStorage === "undefined") return null
  try {
    const raw = sessionStorage.getItem(FILTER_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<HistoryQuery>
    if (!parsed || !parsed.range) return null
    const range = parsed.range
    if (!parseDateInput(range.from) || !parseDateInput(range.to)) return null
    return {
      pId: typeof parsed.pId === "string" ? parsed.pId : "",
      vId: typeof parsed.vId === "string" ? parsed.vId : "",
      type: isEventType(parsed.type ?? "") ? parsed.type ?? "" : "",
      range: { mode: "custom", from: range.from, to: range.to },
    }
  } catch {
    return null
  }
}

/**
 * Build the initial state from the URL (deep link wins) or the last session.
 * `day`, `from`/`to` and `month` all describe the same thing: a closed range.
 */
function readInitialQuery(search: string): HistoryQuery {
  const params = new URLSearchParams(search)
  const variant = params.get("variant") ?? ""
  const product = params.get("product") ?? ""
  const rawType = params.get("type") ?? ""
  const type = isEventType(rawType) ? rawType : ""
  const day = params.get("day") ?? ""
  const from = params.get("from") ?? ""
  const to = params.get("to") ?? ""
  const month = params.get("month") ?? ""

  const hasDeepLink = Boolean(variant || product || type || day || from || to || month)

  let range: RangeState | null = null
  const dayDate = day ? parseDateInput(day) : null
  const fromDate = from ? parseDateInput(from) : null
  const toDate = to ? parseDateInput(to) : null
  const monthDate = month ? parseMonthInput(month) : null

  if (dayDate) {
    const dayValue = toDateInput(dayDate.getTime())
    range = { mode: "custom", from: dayValue, to: dayValue }
  } else if (fromDate || toDate) {
    const start = fromDate ?? toDate
    const end = toDate ?? fromDate
    if (start && end) {
      range = {
        mode: "custom",
        from: toDateInput(start.getTime()),
        to: toDateInput(end.getTime()),
      }
    }
  } else if (monthDate) {
    const bounds = monthBounds(monthDate.getFullYear(), monthDate.getMonth())
    range = { mode: "month", from: toDateInput(bounds.start), to: toDateInput(bounds.end) }
  }

  if (!range) {
    range = (hasDeepLink ? null : readSavedQuery()?.range) ?? rangeFromMode("month")
  }

  const saved = hasDeepLink ? null : readSavedQuery()
  return {
    pId: product || saved?.pId || "",
    vId: variant || saved?.vId || "",
    type: type || saved?.type || "",
    range,
  }
}

/** Variants are compared by id; an empty product selection means "all". */
const NO_MATCH_ID = "__no_variants__"

export default function History() {
  // Read the URL once. `window.location` (not useLocation) keeps this page
  // renderable outside a Router — the UI tests mount it bare.
  const [initial] = useState<HistoryQuery>(() =>
    readInitialQuery(typeof window === "undefined" ? "" : window.location.search)
  )

  const [products, setProducts] = useState<Product[]>([])
  const [allVariants, setAllVariants] = useState<Variant[]>([])
  const [productMap, setProductMap] = useState<Map<string, Product>>(new Map())
  const [variantMap, setVariantMap] = useState<Map<string, Variant>>(new Map())

  const [pId, setPId] = useState(initial.pId)
  const [vId, setVId] = useState(initial.vId)
  const [filterType, setFilterType] = useState(initial.type)
  const [range, setRange] = useState<RangeState>(initial.range)

  const [windowData, setWindowData] = useState<EventWindow>({ events: [], total: 0, truncated: false })
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)
  const [loading, setLoading] = useState(true)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [resyncing, setResyncing] = useState(false)

  // Product + variant directory (for labels and pickers).
  useEffect(() => {
    let cancelled = false
    async function init() {
      const [productList, variantList] = await Promise.all([
        getAllProductsAlphabetical(),
        getAllVariants(),
      ])
      if (cancelled) return
      setProducts(productList)
      setAllVariants(variantList)
      setProductMap(new Map(productList.map((p) => [p.id, p] as const)))
      setVariantMap(new Map(variantList.map((v) => [v.id, v] as const)))
    }
    void init()
    const unsubscribe = onSyncPulled(() => {
      void init()
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  // The range the query actually uses. A hand-typed reversed range is a slip,
  // not an instruction, so the bounds are swapped instead of returning nothing.
  const bounds = useMemo(() => {
    const fromDate = parseDateInput(range.from)
    const toDate = parseDateInput(range.to)
    let from = fromDate ? startOfDay(fromDate) : undefined
    let to = toDate ? endOfDay(toDate) : undefined
    if (from !== undefined && to !== undefined && from > to) {
      const swap = from
      from = to
      to = swap
    }
    return { from, to }
  }, [range.from, range.to])

  const productVariantIds = useMemo(
    () => (pId ? allVariants.filter((v) => v.product_id === pId).map((v) => v.id) : []),
    [allVariants, pId]
  )

  const eventFilter = useMemo<EventFilter>(
    () => ({
      from: bounds.from,
      to: bounds.to,
      type: filterType ? (filterType as (typeof EVENT_TYPES)[number]) : undefined,
      variantIds: vId
        ? [vId]
        : pId
          ? productVariantIds.length > 0
            ? productVariantIds
            : [NO_MATCH_ID]
          : undefined,
    }),
    [bounds, filterType, vId, pId, productVariantIds]
  )

  useEffect(() => {
    let cancelled = false
    async function run() {
      setLoading(true)
      const result = await queryEventWindow(eventFilter)
      if (cancelled) return
      setWindowData(result)
      setVisibleCount(PAGE_SIZE)
      setLoading(false)
    }
    void run()
    // A pull from another device can add events inside the current range.
    const unsubscribe = onSyncPulled(() => {
      void queryEventWindow(eventFilter).then((result) => {
        if (cancelled) return
        setWindowData(result)
        setLoading(false)
      })
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [eventFilter, reloadKey])

  // Remember the filters for the next visit — session only, and a deep link
  // always wins because it is read before this effect can write.
  useEffect(() => {
    try {
      sessionStorage.setItem(FILTER_KEY, JSON.stringify({ pId, vId, type: filterType, range }))
    } catch {
      // Private mode or disabled storage: filters simply do not persist.
    }
  }, [pId, vId, filterType, range])

  const events = windowData.events
  const shownEvents = useMemo(() => events.slice(0, visibleCount), [events, visibleCount])
  const shownCount = Math.min(visibleCount, events.length)
  const remaining = Math.max(0, events.length - visibleCount)

  const isInbound = (type: string) => type === "STOCK_IN" || type === "RETURN"

  const variantLabel = useCallback(
    (id: string) => {
      const variant = variantMap.get(id)
      if (!variant) return "Unknown variant"
      const product = productMap.get(variant.product_id)?.name ?? "Unknown product"
      return `${product} — ${variant.size ?? "N/A"} / ${variant.color ?? "N/A"}`
    },
    [variantMap, productMap]
  )

  const variantOptions = useMemo(
    () => (pId ? allVariants.filter((v) => v.product_id === pId) : allVariants),
    [allVariants, pId]
  )

  const rangeLabel = useMemo(() => {
    if (bounds.from !== undefined && bounds.to !== undefined) {
      return formatDateRange(bounds.from, bounds.to)
    }
    if (bounds.from !== undefined) return `Since ${toDateInput(bounds.from)}`
    if (bounds.to !== undefined) return `Until ${toDateInput(bounds.to)}`
    return "All time"
  }, [bounds])

  const applyQuickRange = (mode: Exclude<RangeMode, "custom">) => {
    setRange(rangeFromMode(mode))
    setExpandedId(null)
  }

  const setBound = (key: "from" | "to", value: string) => {
    setRange((prev) =>
      key === "from"
        ? { mode: "custom", from: value, to: prev.to }
        : { mode: "custom", from: prev.from, to: value }
    )
  }

  const applyMonth = (value: string) => {
    const parsed = parseMonthInput(value)
    if (!parsed) return
    const monthRange = monthBounds(parsed.getFullYear(), parsed.getMonth())
    setRange({
      mode: "custom",
      from: toDateInput(monthRange.start),
      to: toDateInput(monthRange.end),
    })
  }

  const onProductChange = (id: string) => {
    setPId(id)
    setVId("")
    setExpandedId(null)
  }

  const resetFilters = () => {
    setPId("")
    setVId("")
    setFilterType("")
    setRange(rangeFromMode("month"))
    setExpandedId(null)
  }

  /**
   * Force a full pull from the cloud.
   *
   * The incremental pull only asks for events newer than the watermark, so a
   * device that somehow missed rows (cleared storage, clock skew, a failed
   * merge) would never see them again. This is the escape hatch.
   */
  const handleResync = async () => {
    if (resyncing) return
    setResyncing(true)
    try {
      await syncEngine.resyncFromCloud()
    } finally {
      setReloadKey((key) => key + 1)
      setResyncing(false)
    }
  }

  /**
   * Export every event in the filtered window — not just the visible page.
   */
  const exportCsv = () => {
    if (events.length === 0) return
    const rows: CsvCell[][] = [
      ["Inventory History", rangeLabel],
      ["Product", pId ? (productMap.get(pId)?.name ?? "Unknown product") : "All products"],
      ["Variant", vId ? variantLabel(vId) : "All variants"],
      ["Type", filterType || "All types"],
      ["Exported", new Date().toLocaleString()],
      ["Rows", events.length],
      [],
      ["Date", "Time", "Type", "Direction", "Qty", "Product", "Variant", "SKU", "Reference", "Note", "Sync"],
    ]

    for (const event of events) {
      const variant = variantMap.get(event.variant_id)
      const product = variant ? productMap.get(variant.product_id) : undefined
      rows.push([
        toDateInput(event.created_at),
        new Date(event.created_at).toLocaleTimeString(),
        event.type,
        isInbound(event.type) ? "IN" : "OUT",
        event.quantity,
        product?.name ?? "Unknown product",
        variant ? `${variant.size ?? "N/A"} / ${variant.color ?? "N/A"}` : "N/A",
        variant?.sku ?? "",
        event.reference ?? "",
        event.note ?? "",
        event.synced ? "Synced" : "Pending",
      ])
    }

    downloadCsv(`history_${range.from || "start"}_to_${range.to || "now"}.csv`, rows)
  }

  const inputClass =
    "flex h-9 w-full rounded-md border border-border bg-surface px-3 py-1 text-sm text-text shadow-[0_1px_2px_rgba(0,0,0,0.03)] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
  const labelClass = "block mb-1.5 text-xs font-medium text-muted"

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <h1 className="text-[28px] leading-[1.15] font-medium tracking-[-0.015em] text-text m-0">
            History
          </h1>
          <p className="text-[13px] text-muted m-0">
            Every stock movement — {rangeLabel}
          </p>
        </div>
        <Button type="button" variant="ghost" size="sm" onClick={handleResync} disabled={resyncing}>
          <RefreshCw size={15} strokeWidth={1.5} className={cn(resyncing && "animate-spin")} />
          {resyncing ? "Resyncing" : "Resync from cloud"}
        </Button>
      </header>

      <Card>
        <div className="space-y-4">
          {/* Quick ranges — one click to the periods a shop actually reports on. */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-bg border border-border">
              {RANGE_LABELS.map(({ mode, label }) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => applyQuickRange(mode)}
                  aria-pressed={range.mode === mode}
                  className={cn(
                    "h-7 px-2.5 rounded-md text-xs font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                    range.mode === mode
                      ? "bg-surface text-text shadow-[0_1px_2px_rgba(0,0,0,0.05)] border border-border"
                      : "text-muted hover:text-text border border-transparent"
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            {(pId || vId || filterType || range.mode !== "month") && (
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex items-center gap-1 rounded-md px-2 h-8 text-xs font-medium text-muted transition-colors duration-150 hover:text-text hover:bg-text/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <X size={14} strokeWidth={1.5} />
                Clear
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-[160px] flex-1">
              <label htmlFor="history-product" className={labelClass}>
                Product
              </label>
              <select
                id="history-product"
                value={pId}
                onChange={(event) => onProductChange(event.target.value)}
                className={inputClass}
              >
                <option value="">All products</option>
                {products.map((product) => (
                  <option key={product.id} value={product.id}>
                    {product.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-[160px] flex-1">
              <label htmlFor="history-variant" className={labelClass}>
                Variant
              </label>
              <select
                id="history-variant"
                value={vId}
                onChange={(event) => setVId(event.target.value)}
                className={inputClass}
              >
                <option value="">All variants</option>
                {variantOptions.map((variant) => (
                  <option key={variant.id} value={variant.id}>
                    {pId
                      ? `${variant.size ?? "N/A"} / ${variant.color ?? "N/A"}`
                      : `${productMap.get(variant.product_id)?.name ?? "Unknown"} — ${variant.size ?? "N/A"} / ${variant.color ?? "N/A"}`}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-[128px]">
              <label htmlFor="history-type" className={labelClass}>
                Type
              </label>
              <select
                id="history-type"
                value={filterType}
                onChange={(event) => setFilterType(event.target.value)}
                className={inputClass}
              >
                <option value="">All types</option>
                <option value="ADJUSTMENT">Adjustment</option>
                <option value="RETURN">Return</option>
                <option value="SALE">Sale</option>
                <option value="STOCK_IN">Stock in</option>
              </select>
            </div>

            <div>
              <label htmlFor="history-from" className={labelClass}>
                From
              </label>
              <input
                id="history-from"
                type="date"
                value={range.from}
                onChange={(event) => setBound("from", event.target.value)}
                className={cn(inputClass, "font-mono text-xs")}
              />
            </div>

            <div>
              <label htmlFor="history-to" className={labelClass}>
                To
              </label>
              <input
                id="history-to"
                type="date"
                value={range.to}
                onChange={(event) => setBound("to", event.target.value)}
                className={cn(inputClass, "font-mono text-xs")}
              />
            </div>

            <div>
              <label htmlFor="history-month" className={labelClass}>
                Month
              </label>
              <input
                id="history-month"
                type="month"
                value={range.from.slice(0, 7) || toMonthInput(new Date())}
                onChange={(event) => applyMonth(event.target.value)}
                className={cn(inputClass, "font-mono text-xs")}
              />
            </div>
          </div>
        </div>
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="m-0 text-xs text-muted">
          {loading ? (
            "Loading events"
          ) : (
            <>
              Showing{" "}
              <span className="font-mono font-medium text-text tabular-nums">
                {shownCount.toLocaleString()}
              </span>{" "}
              of{" "}
              <span className="font-mono font-medium text-text tabular-nums">
                {windowData.total.toLocaleString()}
              </span>{" "}
              {windowData.total === 1 ? "event" : "events"}
              {windowData.truncated && (
                <span className="text-warning">
                  {" "}
                  · window capped at the newest {EVENT_WINDOW_LIMIT.toLocaleString()} — narrow the
                  range for the rest
                </span>
              )}
            </>
          )}
        </p>
        <Button type="button" variant="outline" size="sm" onClick={exportCsv} disabled={events.length === 0}>
          <Download size={15} strokeWidth={1.5} />
          Export CSV
        </Button>
      </div>

      {loading && events.length === 0 ? (
        <Card>
          <div className="space-y-3">
            <Skeleton className="h-8 w-full rounded-md" />
            <Skeleton className="h-8 w-full rounded-md" />
            <Skeleton className="h-8 w-full rounded-md" />
            <Skeleton className="h-8 w-full rounded-md" />
            <Skeleton className="h-8 w-full rounded-md" />
          </div>
        </Card>
      ) : events.length === 0 ? (
        <SurfaceCard className="p-10 text-center">
          <p className="text-[13px] text-muted m-0">No events match your criteria</p>
        </SurfaceCard>
      ) : (
        <SurfaceCard className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow className="bg-bg/50 hover:bg-bg/50">
                <TableHead className="w-8" />
                <TableHead className="font-medium text-xs text-muted">Date</TableHead>
                <TableHead className="font-medium text-xs text-muted">Type</TableHead>
                <TableHead className="font-medium text-xs text-muted">Qty</TableHead>
                <TableHead className="font-medium text-xs text-muted">Product / Variant</TableHead>
                <TableHead className="font-medium text-xs text-muted">Reference / Note</TableHead>
                <TableHead className="font-medium text-xs text-muted">Sync</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shownEvents.map((event) => {
                const expanded = expandedId === event.id
                const variant = variantMap.get(event.variant_id)
                const product = variant ? productMap.get(variant.product_id) : undefined
                const inbound = isInbound(event.type)

                return (
                  <Fragment key={event.id}>
                    <TableRow
                      onClick={() => setExpandedId(expanded ? null : event.id)}
                      aria-expanded={expanded}
                      className="cursor-pointer transition-colors duration-150 hover:bg-text/[0.02]"
                    >
                      <TableCell className="w-8 pr-0 text-muted">
                        {expanded ? (
                          <ChevronDown size={15} strokeWidth={1.5} />
                        ) : (
                          <ChevronRight size={15} strokeWidth={1.5} />
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="font-mono text-xs text-text tabular-nums">
                          <div>{toDateInput(event.created_at)}</div>
                          <div className="mt-0.5 text-[11px] text-muted">
                            {new Date(event.created_at).toLocaleTimeString([], {
                              hour: "2-digit",
                              minute: "2-digit",
                              hour12: false,
                            })}
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>
                        <span className="inline-flex items-center gap-2 text-[13px] font-medium text-text">
                          <span
                            className={cn(
                              "h-2 w-2 rounded-full shrink-0",
                              typeDots[event.type] ?? "bg-muted"
                            )}
                          />
                          {typeLabels[event.type] ?? event.type}
                        </span>
                      </TableCell>
                      <TableCell>
                        <span
                          className={cn(
                            "font-mono text-[13px] font-medium tabular-nums",
                            inbound ? "text-success" : "text-error"
                          )}
                        >
                          {inbound ? "+" : "-"}
                          {event.quantity.toLocaleString()}
                        </span>
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-col">
                          <span className="text-[13px] font-medium text-text">
                            {product?.name ?? "Unknown product"}
                          </span>
                          <span className="mt-0.5 text-xs text-muted">
                            {variant?.size ?? "N/A"} / {variant?.color ?? "N/A"}
                            {variant?.sku && (
                              <>
                                {" · "}
                                <span className="font-mono text-[11px]">{variant.sku}</span>
                              </>
                            )}
                          </span>
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="text-xs">
                          <div className="font-mono text-text">{event.reference || "—"}</div>
                          {event.note && (
                            <div className="mt-0.5 text-xs text-muted">{event.note}</div>
                          )}
                        </div>
                      </TableCell>
                      <TableCell>
                        <span className="inline-flex items-center gap-1.5 text-xs text-muted">
                          <span
                            className={cn(
                              "h-1.5 w-1.5 rounded-full shrink-0",
                              event.synced ? "bg-success" : "bg-warning"
                            )}
                          />
                          {event.synced ? "Synced" : "Pending"}
                        </span>
                      </TableCell>
                    </TableRow>

                    {expanded && (
                      <TableRow className="bg-bg/60 hover:bg-bg/60">
                        <TableCell colSpan={7} className="py-4">
                          <div className="grid gap-4 text-xs sm:grid-cols-2 lg:grid-cols-3">
                            <div className="space-y-0.5">
                              <span className="block text-muted">Recorded</span>
                              <span className="font-mono text-text tabular-nums">
                                {new Date(event.created_at).toLocaleString()}
                              </span>
                            </div>
                            <div className="space-y-0.5">
                              <span className="block text-muted">Event ID</span>
                              <span className="break-all font-mono text-text">{event.id}</span>
                            </div>
                            <div className="space-y-0.5">
                              <span className="block text-muted">Reference</span>
                              <span className="font-mono text-text">{event.reference || "—"}</span>
                            </div>
                            <div className="space-y-0.5">
                              <span className="block text-muted">Note</span>
                              <span className="text-text">{event.note || "—"}</span>
                            </div>
                            <div className="space-y-0.5">
                              <span className="block text-muted">Recorded by</span>
                              <span className="break-all font-mono text-text">
                                {event.user_id ?? "—"}
                              </span>
                            </div>
                            <div className="space-y-0.5">
                              <span className="block text-muted">Cloud status</span>
                              <span className="text-text">
                                {event.synced ? "Stored in Supabase" : "Waiting to upload"}
                              </span>
                            </div>
                          </div>
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                )
              })}
            </TableBody>
          </Table>
        </SurfaceCard>
      )}

      {remaining > 0 && (
        <div className="flex flex-col items-center gap-1.5 pt-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}
          >
            Load more ({remaining.toLocaleString()} remaining)
          </Button>
          <span className="font-mono text-xs text-muted tabular-nums">
            Newest first · {PAGE_SIZE} per page
          </span>
        </div>
      )}
    </div>
  )
}



