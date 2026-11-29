// Ledger — the monthly sales matrix.
//
// Reading rules enforced here:
//   • Only variants that actually sold are shown by default ("Only selling
//     items"), because the screen answers "what sold", not "what exists".
//   • The hidden rows are never lost: one click reveals them, and the count is
//     always on screen.
//   • Sellers come first; idle variants are alphabetical.
//   • The month total is visible at the top, in the toolbar and in the sticky
//     footer row, so it is never scrolled away.
//   • CSV export uses the identical rule as the screen (the rows and columns
//     on screen, subtotalled), so the file never disagrees with what the user
//     is looking at.
//
// The four KPI cards double as lenses on the matrix: Selling Items shows only
// sellers, Days With Sales hides the days that had no sales, Top Seller shows
// that product's whole group, Units Sold returns to the whole month. The month
// total in the header never changes — only the footer subtotal does.

import { useCallback, useEffect, useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import {
  CalendarBlank,
  CalendarCheck,
  CaretLeft,
  CaretRight,
  DownloadSimple,
  MagnifyingGlass,
  Rows,
  ShoppingBag,
  Table,
  Tag,
  TrendUp,
  X,
} from "@phosphor-icons/react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import StatCard from "../ui/components/StatCard"
import { fetchLedgerSnapshot, type LedgerRow, type LedgerSnapshot } from "../engine/ledger-engine"
import { getSalesDateRange } from "../engine/queries"
import { onSyncPulled } from "../sync/sync-events"
import { downloadCsv, type CsvCell } from "../lib/csv"
import { monthBounds, parseMonthInput, toDateInput, toMonthInput } from "../lib/date-range"

const pad2 = (n: number) => String(n).padStart(2, "0")

/** Which KPI card is narrowing the matrix. "all" = the whole month. */
type LedgerFocus = "all" | "selling" | "days" | "top"

const FOCUS_LABELS: Record<LedgerFocus, string> = {
  all: "Whole month",
  selling: "Only items that sold",
  days: "Only days with sales",
  top: "Top seller's product",
}

function matchesSearch(row: LedgerRow, term: string): boolean {
  if (!term) return true
  return `${row.pName} ${row.vDetails} ${row.sku}`.toLowerCase().includes(term)
}

/** Months covered by the shop's sales history, plus the month on screen. */
function buildMonthOptions(
  range: { min: number; max: number } | null,
  year: number,
  month: number
): { value: string; label: string }[] {
  const options = new Map<string, string>()
  const add = (y: number, m: number) => {
    const value = `${y}-${pad2(m + 1)}`
    if (!options.has(value)) {
      options.set(
        value,
        new Date(y, m, 1).toLocaleDateString(undefined, { month: "short", year: "numeric" })
      )
    }
  }

  if (range) {
    const first = new Date(range.min)
    const last = new Date(range.max)
    let y = first.getFullYear()
    let m = first.getMonth()
    // Hard stop: a corrupt timestamp must not spin here forever.
    for (let i = 0; i < 240; i++) {
      add(y, m)
      if (y === last.getFullYear() && m === last.getMonth()) break
      m += 1
      if (m > 11) {
        m = 0
        y += 1
      }
    }
  }

  add(year, month)
  return [...options.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([value, label]) => ({ value, label }))
}

export default function Ledger() {
  const navigate = useNavigate()
  const [currentDate, setCurrentDate] = useState(() => {
    const now = new Date()
    return new Date(now.getFullYear(), now.getMonth(), 1)
  })
  const [snapshot, setSnapshot] = useState<LedgerSnapshot | null>(null)
  const [salesRange, setSalesRange] = useState<{ min: number; max: number } | null>(null)
  const [onlySelling, setOnlySelling] = useState(true)
  const [compact, setCompact] = useState(false)
  const [search, setSearch] = useState("")

  const year = currentDate.getFullYear()
  const month = currentDate.getMonth()
  const { daysInMonth, start: monthStart, end: monthEnd } = monthBounds(year, month)
  const monthName = currentDate.toLocaleDateString(undefined, { month: "long", year: "numeric" })
  const monthKey = `${year}-${pad2(month + 1)}`

  // A lens belongs to the month it was applied to, so changing month starts
  // clean — the stored month key makes the reset a derivation, not an effect.
  const [lensState, setLensState] = useState<{ monthKey: string; lens: LedgerFocus }>(
    () => ({ monthKey, lens: "all" })
  )
  const focus: LedgerFocus = lensState.monthKey === monthKey ? lensState.lens : "all"
  const setFocus = (next: LedgerFocus) => setLensState({ monthKey, lens: next })

  const days = useMemo(
    () => Array.from({ length: daysInMonth }, (_, i) => i + 1),
    [daysInMonth]
  )

  const commitSnapshot = useCallback((next: LedgerSnapshot) => {
    setSnapshot(next)
  }, [])

  useEffect(() => {
    let cancelled = false
    void fetchLedgerSnapshot(year, month).then((next) => {
      if (!cancelled) commitSnapshot(next)
    })
    // Remote data arrived from another device → refresh silently (no skeleton).
    const unsubscribe = onSyncPulled(() => {
      void fetchLedgerSnapshot(year, month).then(commitSnapshot)
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [year, month, commitSnapshot])

  useEffect(() => {
    let cancelled = false
    void getSalesDateRange().then((range) => {
      if (!cancelled) setSalesRange(range)
    })
    const unsubscribe = onSyncPulled(() => {
      void getSalesDateRange().then(setSalesRange)
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  // The previous month stays on screen until the new one is ready, so switching
  // months does not flash a skeleton over data the user is reading.
  const data = snapshot && snapshot.year === year && snapshot.month === month ? snapshot : null

  const { rows, sellingCount, totalCount } = useMemo(() => {
    if (!data) return { rows: [] as LedgerRow[], sellingCount: 0, totalCount: 0 }
    const term = search.trim().toLowerCase()

    // The lens chooses the pool; the search box and the toggle narrow it further.
    const topProductId = data.topSeller?.productId
    const pool =
      focus === "top"
        ? [...data.selling, ...data.idle].filter((row) =>
            topProductId ? row.productId === topProductId : false
          )
        : focus === "selling"
          ? data.selling
          : [...data.selling, ...data.idle]

    const matched = pool.filter((row) => matchesSearch(row, term))
    const selling = matched.filter((row) => row.totalSales > 0)
    const idle = matched.filter((row) => row.totalSales === 0)
    // While searching, idle rows stay reachable even with the toggle on —
    // otherwise a search for an item that did not sell returns "nothing".
    // The Top Seller lens keeps the winner's idle siblings for context, but the
    // Selling Items lens means only sellers.
    const showIdle = focus === "selling" ? false : term.length > 0 || !onlySelling || focus === "top"
    return {
      rows: showIdle ? [...selling, ...idle] : selling,
      sellingCount: selling.length,
      totalCount: data.selling.length + data.idle.length,
    }
  }, [data, search, onlySelling, focus])

  const visibleTotals = useMemo(() => {
    const daily: Record<number, number> = {}
    for (const day of days) daily[day] = 0
    let grand = 0
    for (const row of rows) {
      for (const day of days) daily[day] += row.dailySales[day] ?? 0
      grand += row.totalSales
    }
    return { daily, grand }
  }, [rows, days])

  /**
   * Day columns on screen. The "Days With Sales" lens drops the days that had
   * no sales at all — no row can have a value there, so nothing is lost and the
   * matrix fits without horizontal scrolling.
   */
  const dayColumns = useMemo(
    () =>
      focus === "days" && data
        ? days.filter((day) => (data.dailyTotals[day] ?? 0) > 0)
        : days,
    [focus, data, days]
  )

  const monthOptions = useMemo(
    () => buildMonthOptions(salesRange, year, month),
    [salesRange, year, month]
  )

  /** Largest cell of the compact view's bars. */
  const maxRowTotal = useMemo(
    () => rows.reduce((max, row) => Math.max(max, row.totalSales), 0),
    [rows]
  )

  const shiftMonth = (delta: number) => {
    setCurrentDate(new Date(year, month + delta, 1))
  }

  /** A card click applies its lens; clicking the active card returns to the month. */
  const toggleFocus = (next: LedgerFocus) => {
    setFocus(focus === next ? "all" : next)
  }

  const clearFilters = () => {
    setFocus("all")
    setSearch("")
  }

  /** "Show the hidden items" — an explicit reset to the whole month. */
  const revealIdle = () => {
    setOnlySelling(false)
    setFocus("all")
  }

  const goToMonth = (value: string) => {
    const parsed = parseMonthInput(value)
    if (parsed) setCurrentDate(parsed)
  }

  /** Deep link into History for the whole month, or for one day of it. */
  const openHistory = (row: LedgerRow, day?: number) => {
    const params = new URLSearchParams()
    params.set("product", row.productId)
    params.set("variant", row.id)
    if (day !== undefined) {
      const date = toDateInput(new Date(year, month, day).getTime())
      params.set("from", date)
      params.set("to", date)
    } else {
      params.set("from", toDateInput(monthStart))
      params.set("to", toDateInput(monthEnd))
    }
    navigate(`/history?${params.toString()}`)
  }

  /**
   * Export the matrix exactly as it is on screen.
   *
   * Screen rule: the rows and day columns you can see, subtotalled — a month
   * with no sales produces a header plus a zero TOTAL row, not a wall of
   * zeroes. Stock movements live in the History export.
   */
  const exportMatrix = () => {
    if (!data) return
    const header: CsvCell[] = [
      "Product",
      "Variant",
      "SKU",
      "Stock",
      ...dayColumns.map(String),
      "Total",
    ]
    const body: CsvCell[][] = rows.map((row) => [
      row.pName,
      row.vDetails,
      row.sku,
      row.currentStock,
      ...dayColumns.map((day) => row.dailySales[day] ?? 0),
      row.totalSales,
    ])
    const totalRow: CsvCell[] = [
      "TOTAL",
      "",
      "",
      "",
      ...dayColumns.map((day) => visibleTotals.daily[day] ?? 0),
      visibleTotals.grand,
    ]

    downloadCsv(`ledger_${year}-${pad2(month + 1)}_sales.csv`, [
      ["Monthly Sales Ledger", monthName],
      ["Exported", new Date().toLocaleString()],
      ...(focus === "all" ? [] : [["Filtered by", FOCUS_LABELS[focus]]]),
      [],
      header,
      ...body,
      totalRow,
    ])
  }

  /** Export a per-variant summary of what is on screen. */
  const exportSummary = () => {
    if (!data) return
    const stockShown = rows.reduce((sum, row) => sum + row.currentStock, 0)
    downloadCsv(`ledger_${year}-${pad2(month + 1)}_summary.csv`, [
      ["Monthly Sales Summary", monthName],
      ["Exported", new Date().toLocaleString()],
      ...(focus === "all" ? [] : [["Filtered by", FOCUS_LABELS[focus]]]),
      [],
      ["Product", "Variant", "SKU", "Units Sold", "Stock Left"],
      ...rows.map((row) => [
        row.pName,
        row.vDetails,
        row.sku,
        row.totalSales,
        row.currentStock,
      ]),
      ["TOTAL", "", "", visibleTotals.grand, stockShown],
    ])
  }

  /**
   * Nearest month that actually has sales, when the month on screen has none.
   * A shop that opens the app in a quiet month should still find its data.
   */
  const nearestSalesMonth = useMemo(() => {
    if (!salesRange) return null
    const target = salesRange.max < monthStart ? salesRange.max : salesRange.min > monthEnd ? salesRange.min : null
    if (target === null) return null
    const date = new Date(target)
    return { year: date.getFullYear(), month: date.getMonth() }
  }, [salesRange, monthStart, monthEnd])

  return (
    <div className="flex flex-col gap-6 min-h-[calc(100dvh-120px)]">
      {/* Header */}
      <header className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between shrink-0">
        <div className="space-y-1">
          <h1 className="text-[28px] leading-[1.15] font-medium tracking-[-0.015em] text-text m-0">
            Monthly Ledger
          </h1>
          <p className="text-[13px] text-muted m-0">
            Daily sales by variant — items with no sales stay one click away
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 bg-surface border border-border p-1 rounded-md shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => shiftMonth(-1)}
              className="h-7 w-7 p-0 text-muted hover:text-text"
              aria-label="Previous month"
            >
              <CaretLeft size={18} weight="regular" className="shrink-0" />
            </Button>
            <select
              value={toMonthInput(currentDate)}
              onChange={(event) => goToMonth(event.target.value)}
              aria-label="Ledger month"
              className="h-7 border-0 bg-transparent px-1 text-sm font-medium text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-sm cursor-pointer"
            >
              {monthOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => shiftMonth(1)}
              className="h-7 w-7 p-0 text-muted hover:text-text"
              aria-label="Next month"
            >
              <CaretRight size={18} weight="regular" className="shrink-0" />
            </Button>
            <button
              type="button"
              onClick={() => {
                const now = new Date()
                setCurrentDate(new Date(now.getFullYear(), now.getMonth(), 1))
              }}
              title="Jump to the current month"
              className="flex items-center gap-1.5 rounded-sm px-2 h-7 text-xs font-medium text-muted hover:text-text hover:bg-text/[0.04] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <CalendarBlank size={18} weight="regular" className="shrink-0" />
              Today
            </button>
          </div>

          {/* Month total pinned in the header */}
          <div className="flex h-9 items-center gap-2 rounded-md border border-border bg-surface px-3 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
            <span className="text-xs text-muted">Total</span>
            <span className="font-mono text-sm font-medium tabular-nums text-accent">
              {data ? data.grandTotal.toLocaleString() : "—"}
            </span>
            <span className="text-xs text-muted">units</span>
          </div>

          <Button type="button" variant="outline" size="sm" onClick={exportMatrix} disabled={!data}>
            <DownloadSimple size={18} weight="regular" className="shrink-0" />
            Export CSV
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={exportSummary} disabled={!data}>
            Summary CSV
          </Button>
        </div>
      </header>

      {/* KPI strip — each card is a lens on the matrix below */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 shrink-0">
        <StatCard
          label="Units Sold"
          value={data ? data.grandTotal : "—"}
          icon={ShoppingBag}
          description={monthName}
          onClick={() => setFocus("all")}
          hint="Show the whole month"
        />
        <StatCard
          label="Selling Items"
          value={data ? data.selling.length : "—"}
          accent="success"
          icon={Tag}
          description={
            data
              ? `${data.sellingProducts} ${data.sellingProducts === 1 ? "product" : "products"} · ${data.idle.length} idle`
              : undefined
          }
          onClick={() => toggleFocus("selling")}
          active={focus === "selling"}
          hint="Show only the items that sold"
        />
        <StatCard
          label="Days With Sales"
          value={data ? data.activeDays : "—"}
          accent="muted"
          icon={CalendarCheck}
          description={data ? `of ${data.daysInMonth} days in ${monthName}` : undefined}
          onClick={() => toggleFocus("days")}
          active={focus === "days"}
          hint="Hide the days that had no sales"
        />
        <StatCard
          label="Top Seller"
          value={data?.topSeller ? data.topSeller.totalSales : "—"}
          accent="warning"
          icon={TrendUp}
          description={
            data?.topSeller
              ? `${data.topSeller.pName} · ${data.topSeller.vDetails}`
              : "No sales this month"
          }
          onClick={() => toggleFocus("top")}
          active={focus === "top"}
          hint="Show only the top seller's product"
        />
      </div>

      {/* Matrix */}
      <div className="bg-surface rounded-xl border border-border shadow-[0_1px_2px_rgba(0,0,0,0.04)] flex flex-col flex-1 min-h-0 overflow-hidden">
        {/* Toolbar — actions and the month total stay reachable while scrolling */}
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3 shrink-0">
          <div className="relative">
            <MagnifyingGlass
              size={18}
              weight="regular"
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted shrink-0"
            />
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search"
              aria-label="Search ledger rows"
              className="h-8 w-56 rounded-md border border-border bg-bg pl-9 pr-2.5 text-xs text-text placeholder:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent transition-colors duration-150"
            />
          </div>

          <button
            type="button"
            onClick={() => setOnlySelling((value) => !value)}
            aria-pressed={onlySelling}
            className={cn(
              "inline-flex items-center gap-1.5 h-8 rounded-md border px-2.5 text-xs font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
              onlySelling
                ? "border-accent/30 bg-accent/[0.06] text-accent"
                : "border-border bg-surface text-muted hover:text-text"
            )}
          >
            Only selling items
          </button>

          <button
            type="button"
            onClick={() => setCompact((value) => !value)}
            className="flex h-8 items-center gap-1.5 rounded-md border border-border bg-surface px-2.5 text-xs font-medium text-muted transition-colors duration-150 hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {compact ? (
              <Table size={18} weight="regular" className="shrink-0" />
            ) : (
              <Rows size={18} weight="regular" className="shrink-0" />
            )}
            {compact ? "Matrix view" : "Totals view"}
          </button>

          <div className="ml-auto flex items-center gap-2 text-xs text-muted">
            <span>Total</span>
            <span className="font-mono text-sm font-medium tabular-nums text-accent">
              {data ? data.grandTotal.toLocaleString() : "—"}
            </span>
            <span>units</span>
          </div>
        </div>

        {/* Lens strip — only when something is narrowing the matrix */}
        {focus !== "all" && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-accent/[0.04] px-4 py-2 text-xs text-muted">
            <span className="font-medium text-accent">{FOCUS_LABELS[focus]}</span>
            {data && (
              <span className="font-mono tabular-nums">
                · <span className="font-medium text-text">{rows.length.toLocaleString()}</span> of{" "}
                {totalCount.toLocaleString()} items ·{" "}
                <span className="font-medium text-text">{visibleTotals.grand.toLocaleString()}</span>{" "}
                of {data.grandTotal.toLocaleString()} units
                {focus === "days" && ` · ${dayColumns.length} of ${days.length} days`}
              </span>
            )}
            <button
              type="button"
              onClick={clearFilters}
              className="ml-auto flex items-center gap-1 rounded-sm px-2 py-0.5 font-medium text-muted transition-colors duration-150 hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <X size={18} weight="regular" className="shrink-0" />
              Clear
            </button>
          </div>
        )}

        <div className="overflow-x-auto overflow-y-auto flex-1 min-h-0">
          {!data ? (
            <div className="p-8 text-center text-[13px] text-muted">Loading ledger data</div>
          ) : compact ? (
            <div className="space-y-1 p-4">
              <div className="grid grid-cols-[1fr_5rem_5rem] gap-3 px-2 pb-2 border-b border-border text-xs font-normal text-muted">
                <span>Item</span>
                <span className="text-right">Sold</span>
                <span className="text-right">Stock</span>
              </div>
              {rows.length === 0 ? (
                <p className="py-8 text-center text-[13px] text-muted m-0">
                  Nothing to show for {monthName}
                </p>
              ) : (
                rows.map((row) => (
                  <button
                    key={row.id}
                    type="button"
                    onClick={() => openHistory(row)}
                    title="Open this variant's history"
                    className="grid w-full grid-cols-[1fr_5rem_5rem] items-center gap-3 rounded-lg px-2 py-2.5 text-left transition-colors duration-150 hover:bg-text/[0.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-[13px] font-medium text-text">{row.pName}</div>
                      <div className="truncate text-xs text-muted">
                        {row.vDetails}
                        {row.sku && (
                          <>
                            {" · "}
                            <span className="font-mono text-[11px]">{row.sku}</span>
                          </>
                        )}
                      </div>
                      <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-border/60">
                        <div
                          className="h-full rounded-full bg-accent"
                          style={{
                            width: `${maxRowTotal > 0 ? Math.round((row.totalSales / maxRowTotal) * 100) : 0}%`,
                          }}
                        />
                      </div>
                    </div>
                    <span className="text-right font-mono text-sm font-medium tabular-nums text-accent">
                      {row.totalSales > 0 ? row.totalSales.toLocaleString() : "—"}
                    </span>
                    <span
                      className={cn(
                        "text-right font-mono text-xs tabular-nums",
                        row.currentStock <= 5 ? "text-error" : "text-muted"
                      )}
                    >
                      {row.currentStock.toLocaleString()}
                    </span>
                  </button>
                ))
              )}
            </div>
          ) : (
            <table className="w-full min-w-max border-collapse text-left text-[13px]">
              <thead className="sticky top-0 z-20 bg-surface shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
                <tr>
                  <th className="sticky left-0 z-30 min-w-[160px] max-w-[160px] border-b border-r border-border bg-surface px-3 py-2.5 text-xs font-medium text-muted shadow-[2px_0_4px_-2px_rgba(0,0,0,0.04)] md:min-w-[240px] md:max-w-[240px]">
                    Product Variant
                  </th>
                  <th className="min-w-[64px] border-b border-r border-border bg-surface px-3 py-2.5 text-center text-xs font-medium text-muted md:sticky md:left-[240px] md:z-30 md:min-w-[80px]">
                    Stock
                  </th>
                  {dayColumns.map((day) => (
                    <th
                      key={day}
                      className="min-w-[36px] border-b border-border bg-bg/60 px-2 py-2.5 text-center font-mono text-xs font-normal tabular-nums text-muted"
                    >
                      {day}
                    </th>
                  ))}
                  <th className="sticky right-0 z-20 min-w-[68px] border-b border-l border-border bg-surface px-3 py-2.5 text-center text-xs font-medium text-accent shadow-[-2px_0_4px_-2px_rgba(0,0,0,0.04)]">
                    Total
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={dayColumns.length + 3} className="p-8 text-center">
                      {data.selling.length === 0 && search.trim() === "" ? (
                        <div className="flex flex-col items-center gap-3">
                          <p className="m-0 text-[13px] text-muted">
                            No sales recorded in {monthName}
                          </p>
                          {nearestSalesMonth && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                setCurrentDate(
                                  new Date(nearestSalesMonth.year, nearestSalesMonth.month, 1)
                                )
                              }
                            >
                              Go to{" "}
                              {new Date(
                                nearestSalesMonth.year,
                                nearestSalesMonth.month,
                                1
                              ).toLocaleDateString(undefined, {
                                month: "long",
                                year: "numeric",
                              })}
                            </Button>
                          )}
                          {data.idle.length > 0 && (
                            <button
                              type="button"
                              onClick={revealIdle}
                              className="text-xs font-medium text-muted transition-colors duration-150 hover:text-accent"
                            >
                              + {data.idle.length} item{data.idle.length === 1 ? "" : "s"} with no
                              sales — show
                            </button>
                          )}
                        </div>
                      ) : (
                        <p className="m-0 text-[13px] text-muted">
                          No items match &quot;{search}&quot;
                        </p>
                      )}
                    </td>
                  </tr>
                ) : (
                  <>
                    {rows.map((row, index) => (
                      <tr
                        key={row.id}
                        className={cn(
                          "group border-b border-border transition-colors duration-150 last:border-0 hover:bg-text/[0.02]",
                          index >= sellingCount && "bg-bg/40"
                        )}
                      >
                        <td
                          onClick={() => openHistory(row)}
                          title="Open this variant's history"
                          className="sticky left-0 z-10 min-w-[160px] max-w-[160px] cursor-pointer border-r border-border bg-surface px-3 py-2.5 align-top shadow-[2px_0_4px_-2px_rgba(0,0,0,0.02)] group-hover:bg-[#FDFCFB] md:min-w-[240px] md:max-w-[240px]"
                        >
                          <div
                            className="line-clamp-2 whitespace-normal break-words text-xs leading-4 text-muted"
                            title={row.pName}
                          >
                            {row.pName}
                          </div>
                          <div
                            className="mt-0.5 w-full truncate text-[13px] font-medium text-text"
                            title={row.vDetails}
                          >
                            {row.vDetails}
                          </div>
                          <div
                            className="mt-0.5 w-full truncate font-mono text-[11px] text-muted"
                            title={row.sku}
                          >
                            {row.sku}
                          </div>
                        </td>
                        <td className="min-w-[64px] border-r border-border bg-surface px-3 py-2.5 text-center group-hover:bg-[#FDFCFB] md:sticky md:left-[240px] md:z-10 md:min-w-[80px]">
                          <span
                            className={cn(
                              "font-mono text-[13px] font-medium tabular-nums",
                              row.currentStock <= 5 ? "text-error" : "text-text"
                            )}
                          >
                            {row.currentStock.toLocaleString()}
                          </span>
                        </td>
                        {dayColumns.map((day) => {
                          const value = row.dailySales[day] ?? 0
                          return (
                            <td
                              key={day}
                              className="border-r border-border/40 px-2 py-2.5 text-center last:border-r-0"
                            >
                              {value > 0 ? (
                                <button
                                  type="button"
                                  onClick={() => openHistory(row, day)}
                                  title={`Open ${row.pName} on day ${day}`}
                                  className="rounded px-1 font-mono text-[13px] font-medium tabular-nums text-text transition-colors duration-150 hover:text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                                >
                                  {value.toLocaleString()}
                                </button>
                              ) : (
                                <span className="text-muted/35">—</span>
                              )}
                            </td>
                          )
                        })}
                        <td className="sticky right-0 z-10 min-w-[68px] border-l border-border bg-surface px-3 py-2.5 text-center font-mono text-[13px] font-medium tabular-nums text-accent group-hover:bg-[#FDFCFB]">
                          {row.totalSales > 0 ? (
                            row.totalSales.toLocaleString()
                          ) : (
                            <span className="text-muted/35 font-sans font-normal">—</span>
                          )}
                        </td>
                      </tr>
                    ))}

                    {onlySelling && focus === "all" && search.trim() === "" && data.idle.length > 0 && (
                      <tr>
                        <td colSpan={dayColumns.length + 3} className="border-t border-border p-3 text-center">
                          <button
                            type="button"
                            onClick={revealIdle}
                            className="text-xs font-medium text-muted transition-colors duration-150 hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded px-2 py-0.5"
                          >
                            + {data.idle.length} item{data.idle.length === 1 ? "" : "s"} with no
                            sales this month — show
                          </button>
                        </td>
                      </tr>
                    )}

                    <tr className="sticky bottom-0 z-20 bg-surface shadow-[0_-1px_3px_rgba(0,0,0,0.04)]">
                      <td className="sticky left-0 z-30 min-w-[160px] max-w-[160px] border-t border-r border-border bg-surface px-3 py-3 text-xs font-medium text-text shadow-[2px_0_4px_-2px_rgba(0,0,0,0.04)] md:min-w-[240px] md:max-w-[240px]">
                        {focus === "all" ? "Daily Totals" : "Subtotal"}
                      </td>
                      <td className="min-w-[64px] border-t border-r border-border bg-surface px-3 py-3 text-center font-mono text-xs tabular-nums text-muted md:sticky md:left-[240px] md:z-30 md:min-w-[80px]">
                        {rows.length} shown
                      </td>
                      {dayColumns.map((day) => {
                        const value = visibleTotals.daily[day]
                        return (
                          <td
                            key={day}
                            className="border-t border-r border-border/40 bg-bg/60 px-2 py-3 text-center font-mono text-xs font-medium tabular-nums last:border-r-0"
                          >
                            {value > 0 ? (
                              <span className="text-accent">{value.toLocaleString()}</span>
                            ) : (
                              <span className="text-muted/35 font-sans font-normal">—</span>
                            )}
                          </td>
                        )
                      })}
                      <td className="sticky right-0 z-20 min-w-[68px] border-t border-l border-border bg-accent px-3 py-3 text-center font-mono text-[13px] font-medium tabular-nums text-white shadow-[-2px_0_4px_-2px_rgba(0,0,0,0.04)]">
                        {visibleTotals.grand.toLocaleString()}
                      </td>
                    </tr>
                  </>
                )}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  )
}
