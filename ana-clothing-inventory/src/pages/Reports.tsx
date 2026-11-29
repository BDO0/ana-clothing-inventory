// Reports — business overview, filterable inventory/reorder sheet, custom-range sales, and returns/adjustments audit
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { DownloadSimple, Printer } from "@phosphor-icons/react"
import {
  generateInventoryReport,
  generateSalesReport,
  generateReturnsAdjustmentsReport,
  generateBusinessOverview,
  type InventoryReport,
  type SalesReport,
  type ReturnsAdjustmentsReport,
  type BusinessOverview,
} from "../engine/report-engine"
import { LOW_STOCK_THRESHOLD } from "../engine/analytics-engine"
import { onSyncPulled } from "../sync/sync-events"
import { downloadCsv, type CsvCell } from "../lib/csv"
import { monthBounds, toDateInput } from "../lib/date-range"
import Card from "../ui/components/Card"
import StatCard from "../ui/components/StatCard"
import { Card as SurfaceCard } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

type ReportTab = "overview" | "inventory" | "sales" | "quality"
type StockFilter = "all" | "low" | "out"
type DatePreset = "7d" | "30d" | "thisMonth" | "lastMonth" | "custom"

interface DateRangeState {
  preset: DatePreset
  start: string
  end: string
}

function getRangeForPreset(preset: Exclude<DatePreset, "custom">): DateRangeState {
  const now = new Date()
  const today = toDateInput(now.getTime())

  if (preset === "7d") {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6)
    return { preset, start: toDateInput(start.getTime()), end: today }
  }
  if (preset === "30d") {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29)
    return { preset, start: toDateInput(start.getTime()), end: today }
  }
  if (preset === "thisMonth") {
    const bounds = monthBounds(now.getFullYear(), now.getMonth())
    return { preset, start: toDateInput(bounds.start), end: toDateInput(bounds.end) }
  }
  const prevMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1)
  const bounds = monthBounds(prevMonth.getFullYear(), prevMonth.getMonth())
  return { preset, start: toDateInput(bounds.start), end: toDateInput(bounds.end) }
}

function formatGeneratedAt(timestamp: string | number): string {
  const date = new Date(timestamp)
  const monthDay = date.toLocaleDateString("en", { month: "short", day: "numeric" })
  const time = date.toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit", hour12: false })
  return `${monthDay}, ${time}`
}

const DATE_PRESETS: { id: Exclude<DatePreset, "custom">; label: string }[] = [
  { id: "7d", label: "7 days" },
  { id: "30d", label: "30 days" },
  { id: "thisMonth", label: "This month" },
  { id: "lastMonth", label: "Last month" },
]

export default function Reports() {
  const [tab, setTab] = useState<ReportTab>("overview")
  const [stockFilter, setStockFilter] = useState<StockFilter>("all")
  const [dateRange, setDateRange] = useState<DateRangeState>(() => getRangeForPreset("30d"))

  const [overview, setOverview] = useState<BusinessOverview | null>(null)
  const [inventory, setInventory] = useState<InventoryReport | null>(null)
  const [sales, setSales] = useState<SalesReport | null>(null)
  const [qualityReport, setQualityReport] = useState<ReturnsAdjustmentsReport | null>(null)
  const [loading, setLoading] = useState(true)

  const tabRef = useRef<ReportTab>("overview")
  const rangeRef = useRef<DateRangeState>(dateRange)

  useEffect(() => {
    tabRef.current = tab
  }, [tab])

  useEffect(() => {
    rangeRef.current = dateRange
  }, [dateRange])

  const loadTabData = useCallback(
    async (targetTab: ReportTab, range: DateRangeState, silent = false) => {
      if (!silent) setLoading(true)
      try {
        if (targetTab === "overview") {
          setOverview(await generateBusinessOverview())
        } else if (targetTab === "inventory") {
          setInventory(await generateInventoryReport())
        } else if (targetTab === "sales") {
          setSales(await generateSalesReport(range.start, range.end))
        } else {
          setQualityReport(await generateReturnsAdjustmentsReport(range.start, range.end))
        }
      } catch {
        // Keep currently rendered report intact if a background refresh fails.
      } finally {
        if (!silent) setLoading(false)
      }
    },
    []
  )

  useEffect(() => {
    let cancelled = false
    void generateBusinessOverview().then((data) => {
      if (cancelled) return
      setOverview(data)
      setLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [])

  // Remote changes arrived from another device → silently regenerate the visible report.
  useEffect(
    () =>
      onSyncPulled(() => {
        void loadTabData(tabRef.current, rangeRef.current, true)
      }),
    [loadTabData]
  )

  function switchTab(nextTab: ReportTab) {
    setTab(nextTab)
    void loadTabData(nextTab, dateRange)
  }

  function applyPreset(preset: Exclude<DatePreset, "custom">) {
    const next = getRangeForPreset(preset)
    setDateRange(next)
    if (tab === "sales" || tab === "quality") {
      void loadTabData(tab, next)
    }
  }

  function updateCustomBound(field: "start" | "end", value: string) {
    if (!value) return
    const next: DateRangeState = { ...dateRange, preset: "custom", [field]: value }
    setDateRange(next)
    if (tab === "sales" || tab === "quality") {
      void loadTabData(tab, next)
    }
  }

  const filteredInventory = useMemo(() => {
    if (!inventory) return null
    if (stockFilter === "all") return inventory.items

    return inventory.items
      .map((item) => {
        const variants = item.variants.filter((v) =>
          stockFilter === "out"
            ? v.stock <= 0
            : v.stock > 0 && v.stock <= LOW_STOCK_THRESHOLD
        )
        return {
          ...item,
          variants,
          totalStock: variants.reduce((sum, v) => sum + v.stock, 0),
        }
      })
      .filter((item) => item.variants.length > 0)
  }, [inventory, stockFilter])

  const filteredInventoryCounts = useMemo(() => {
    if (!filteredInventory) return { products: 0, variants: 0, units: 0 }
    let variants = 0
    let units = 0
    for (const item of filteredInventory) {
      variants += item.variants.length
      units += item.totalStock
    }
    return { products: filteredInventory.length, variants, units }
  }, [filteredInventory])

  function exportInventoryCSV() {
    if (!filteredInventory) return
    const rows: CsvCell[][] = [["Product Name", "Size", "Color", "SKU", "Stock", "Status"]]
    for (const item of filteredInventory) {
      for (const v of item.variants) {
        const status =
          v.stock <= 0 ? "Out of stock" : v.stock <= LOW_STOCK_THRESHOLD ? "Low stock" : "In stock"
        rows.push([
          item.productName,
          v.size || "N/A",
          v.color || "N/A",
          v.sku || "N/A",
          v.stock,
          status,
        ])
      }
    }
    const prefix =
      stockFilter === "all"
        ? "inventory_report"
        : stockFilter === "out"
          ? "out_of_stock_reorder"
          : "low_stock_reorder"
    downloadCsv(`${prefix}_${new Date().toISOString().slice(0, 10)}.csv`, rows)
  }

  function exportSalesCSV() {
    if (!sales) return
    const rows: CsvCell[][] = [
      ["Sales Report", `${sales.startDate} to ${sales.endDate}`],
      ["Total Units Sold", sales.totalSales],
      ["Total Transactions", sales.totalTransactions],
      [],
      ["Date", "Total Quantity", "Transactions"],
    ]
    for (const day of sales.days) {
      rows.push([day.date, day.totalQuantity, day.transactions])
    }
    downloadCsv(`sales_report_${sales.startDate}_to_${sales.endDate}.csv`, rows)
  }

  function exportQualityCSV() {
    if (!qualityReport) return
    const rows: CsvCell[][] = [
      ["Returns & Adjustments Report", `${qualityReport.startDate} to ${qualityReport.endDate}`],
      ["Returned Units", qualityReport.totalReturns],
      ["Adjusted Units Removed", qualityReport.totalAdjustments],
      [],
      ["Date", "Type", "Quantity", "Product", "Variant", "SKU", "Reference", "Note"],
    ]
    for (const entry of qualityReport.entries) {
      rows.push([
        entry.date,
        entry.type === "RETURN" ? "Return" : "Adjustment",
        entry.quantity,
        entry.productName,
        entry.variantLabel,
        entry.sku,
        entry.reference,
        entry.note,
      ])
    }
    downloadCsv(
      `returns_adjustments_${qualityReport.startDate}_to_${qualityReport.endDate}.csv`,
      rows
    )
  }

  const maxSalesProductQty = sales
    ? sales.topProducts.reduce((max, p) => Math.max(max, p.quantity), 0)
    : 0

  const dateInputClass =
    "h-8 rounded-md border border-border bg-surface px-2.5 font-mono text-xs text-text shadow-[0_1px_2px_rgba(0,0,0,0.03)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"

  return (
    <div className="space-y-8">
      <header className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="space-y-1">
          <h1 className="text-[28px] leading-[1.15] font-medium tracking-[-0.015em] text-text m-0">
            Reports
          </h1>
          <p className="text-[13px] text-muted m-0">
            Business overview, reorder stock sheet, sales, and returns audit
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Report views"
          className="no-print inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-bg border border-border self-start lg:self-auto"
        >
          {(
            [
              { id: "overview", label: "Overview" },
              { id: "inventory", label: "Inventory" },
              { id: "sales", label: "Sales" },
              { id: "quality", label: "Returns & adjustments" },
            ] as const
          ).map((option) => (
            <button
              key={option.id}
              type="button"
              role="tab"
              aria-selected={tab === option.id}
              onClick={() => switchTab(option.id)}
              className={cn(
                "h-8 px-3 rounded-md text-xs font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                tab === option.id
                  ? "bg-surface text-text shadow-[0_1px_2px_rgba(0,0,0,0.05)] border border-border"
                  : "text-muted hover:text-text border border-transparent"
              )}
            >
              {option.label}
            </button>
          ))}
        </div>
      </header>

      {/* Date range toolbar for Sales & Returns/Adjustments tabs */}
      {(tab === "sales" || tab === "quality") && (
        <div className="no-print flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface px-4 py-3 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
          <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-bg border border-border">
            {DATE_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                aria-pressed={dateRange.preset === preset.id}
                onClick={() => applyPreset(preset.id)}
                className={cn(
                  "h-7 px-2.5 rounded-md text-xs font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                  dateRange.preset === preset.id
                    ? "bg-surface text-text shadow-[0_1px_2px_rgba(0,0,0,0.05)] border border-border"
                    : "text-muted hover:text-text border border-transparent"
                )}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
            <label htmlFor="report-start" className="sr-only">
              Start date
            </label>
            <input
              id="report-start"
              type="date"
              value={dateRange.start}
              onChange={(e) => updateCustomBound("start", e.target.value)}
              className={dateInputClass}
            />
            <span aria-hidden="true">–</span>
            <label htmlFor="report-end" className="sr-only">
              End date
            </label>
            <input
              id="report-end"
              type="date"
              value={dateRange.end}
              onChange={(e) => updateCustomBound("end", e.target.value)}
              className={dateInputClass}
            />
          </div>
        </div>
      )}

      {loading && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1, 2, 3, 4, 5, 6].map((i) => (
            <Skeleton key={i} className="h-28 rounded-xl" />
          ))}
        </div>
      )}

      {tab === "overview" && overview && !loading && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-medium text-text m-0">Business overview</h2>
            <span className="font-mono text-xs text-muted tabular-nums">
              Generated {formatGeneratedAt(overview.generatedAt)}
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <StatCard
              label="Total products"
              value={overview.products.total}
              description={`${overview.products.variants.toLocaleString()} variants in catalog`}
            />
            <StatCard label="Total stock" value={overview.stock.total} />
            <StatCard
              label="Low stock items"
              value={overview.stock.lowStock}
              accent={overview.stock.lowStock > 0 ? "warning" : "muted"}
              warn={overview.stock.lowStock > 0}
              description={
                overview.stock.lowStock > 0
                  ? `1–${LOW_STOCK_THRESHOLD} units on hand`
                  : "All levels stable"
              }
            />
            <StatCard
              label="Out of stock"
              value={overview.stock.outOfStock}
              accent={overview.stock.outOfStock > 0 ? "error" : "muted"}
              warn={overview.stock.outOfStock > 0}
              description={
                overview.stock.outOfStock > 0 ? "Needs restocking" : "All variants active"
              }
            />
            <StatCard
              label="Sales (30d)"
              value={overview.sales.recentSales}
              description="Transactions in the last 30 days"
            />
            <StatCard
              label="Units sold (30d)"
              value={overview.sales.totalEvents}
              description="Total units moved in the last 30 days"
            />
          </div>
        </section>
      )}

      {tab === "inventory" && inventory && filteredInventory && !loading && (
        <Card>
          <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
            <div className="space-y-1">
              <h2 className="text-sm font-medium text-text m-0">
                {stockFilter === "all"
                  ? "Inventory report"
                  : stockFilter === "low"
                    ? "Low-stock reorder sheet"
                    : "Out-of-stock reorder sheet"}
              </h2>
              <p className="font-mono text-xs text-muted tabular-nums m-0">
                {filteredInventoryCounts.products.toLocaleString()}{" "}
                {filteredInventoryCounts.products === 1 ? "product" : "products"} ·{" "}
                {filteredInventoryCounts.variants.toLocaleString()}{" "}
                {filteredInventoryCounts.variants === 1 ? "variant" : "variants"} ·{" "}
                {filteredInventoryCounts.units.toLocaleString()}{" "}
                {filteredInventoryCounts.units === 1 ? "unit" : "units"}
              </p>
            </div>

            <div className="no-print flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-bg border border-border">
                {(
                  [
                    { id: "all", label: "All" },
                    { id: "low", label: "Low stock" },
                    { id: "out", label: "Out of stock" },
                  ] as const
                ).map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={stockFilter === option.id}
                    onClick={() => setStockFilter(option.id)}
                    className={cn(
                      "h-7 px-2.5 rounded-md text-xs font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                      stockFilter === option.id
                        ? "bg-surface text-text shadow-[0_1px_2px_rgba(0,0,0,0.05)] border border-border"
                        : "text-muted hover:text-text border border-transparent"
                    )}
                  >
                    {option.label}
                  </button>
                ))}
              </div>

              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={exportInventoryCSV}
                disabled={filteredInventory.length === 0}
              >
                <DownloadSimple size={18} weight="regular" className="shrink-0" />
                {stockFilter === "all" ? "Export CSV" : "Reorder CSV"}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => window.print()}
              >
                <Printer size={18} weight="regular" className="shrink-0" />
                Print
              </Button>
            </div>
          </div>

          {filteredInventory.length === 0 ? (
            <p className="py-8 text-center text-[13px] text-muted m-0">
              No variants match this stock filter
            </p>
          ) : (
            <div className="space-y-3">
              {filteredInventory.map((item) => (
                <div
                  key={item.productId}
                  className="rounded-lg border border-border bg-bg/50 overflow-hidden break-inside-avoid"
                >
                  <div className="flex items-baseline justify-between gap-4 px-4 py-2.5 border-b border-border bg-bg/80">
                    <span className="text-sm font-medium text-text">{item.productName}</span>
                    <span className="font-mono text-xs font-medium tabular-nums text-muted shrink-0">
                      {item.totalStock.toLocaleString()}{" "}
                      {item.totalStock === 1 ? "unit" : "units"}
                    </span>
                  </div>
                  <div className="divide-y divide-border/60 bg-surface">
                    {item.variants.length === 0 ? (
                      <div className="px-4 py-2 text-xs text-muted">No variants</div>
                    ) : (
                      item.variants.map((v) => (
                        <div
                          key={v.variantId}
                          className="flex items-baseline justify-between gap-4 px-4 py-2 text-[13px]"
                        >
                          <div className="flex flex-wrap items-baseline gap-2 min-w-0">
                            <span className="text-text">
                              {v.size ?? "N/A"} / {v.color ?? "N/A"}
                            </span>
                            <span className="font-mono text-[11px] text-muted">
                              {v.sku ?? "No SKU"}
                            </span>
                          </div>
                          <span
                            className={cn(
                              "font-mono text-[13px] font-medium tabular-nums shrink-0",
                              v.stock <= LOW_STOCK_THRESHOLD ? "text-error" : "text-text"
                            )}
                          >
                            {v.stock.toLocaleString()}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {tab === "sales" && sales && !loading && (
        <section className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <h2 className="text-sm font-medium text-text m-0">Sales report</h2>
              <p className="font-mono text-xs text-muted tabular-nums m-0">
                {sales.startDate} – {sales.endDate} ·{" "}
                <span className="font-medium text-text">
                  {sales.totalSales.toLocaleString()}
                </span>{" "}
                {sales.totalSales === 1 ? "unit sold" : "units sold"} ·{" "}
                {sales.totalTransactions.toLocaleString()}{" "}
                {sales.totalTransactions === 1 ? "sale" : "sales"}
              </p>
            </div>
            <div className="no-print flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={exportSalesCSV}
                disabled={sales.days.length === 0}
              >
                <DownloadSimple size={18} weight="regular" className="shrink-0" />
                Export CSV
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => window.print()}>
                <Printer size={18} weight="regular" className="shrink-0" />
                Print
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <Card
              header="Daily breakdown"
              meta={`${sales.days.length} ${sales.days.length === 1 ? "day" : "days"}`}
              className="lg:col-span-7"
            >
              {sales.days.length === 0 ? (
                <p className="py-8 text-center text-[13px] text-muted m-0">
                  No sales in this period
                </p>
              ) : (
                <div className="divide-y divide-border/70">
                  {sales.days.map((day) => (
                    <div
                      key={day.date}
                      className="flex items-baseline justify-between gap-4 py-2.5 first:pt-0 last:pb-0 text-[13px]"
                    >
                      <span className="font-mono text-xs text-muted tabular-nums">
                        {day.date}
                      </span>
                      <div className="flex items-baseline gap-3">
                        <span className="font-mono font-medium text-text tabular-nums">
                          {day.totalQuantity.toLocaleString()}{" "}
                          {day.totalQuantity === 1 ? "unit" : "units"}
                        </span>
                        <span className="font-mono text-xs text-muted tabular-nums min-w-[76px] text-right">
                          {day.transactions.toLocaleString()}{" "}
                          {day.transactions === 1 ? "sale" : "sales"}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>

            <Card
              header="Top products"
              meta={`${sales.startDate} – ${sales.endDate}`}
              className="lg:col-span-5"
            >
              {sales.topProducts.length === 0 ? (
                <p className="py-8 text-center text-[13px] text-muted m-0">
                  No product sales in this period
                </p>
              ) : (
                <div className="divide-y divide-border/70">
                  {sales.topProducts.map((p, index) => {
                    const share =
                      maxSalesProductQty > 0
                        ? Math.round((p.quantity / maxSalesProductQty) * 100)
                        : 0
                    return (
                      <div
                        key={`${p.name}-${index}`}
                        className="py-3 first:pt-0 last:pb-0 space-y-1.5"
                      >
                        <div className="flex items-baseline justify-between gap-3">
                          <div className="flex items-baseline gap-2.5 min-w-0">
                            <span className="font-mono text-xs tabular-nums text-muted w-4 shrink-0">
                              {index + 1}
                            </span>
                            <span className="text-[13px] font-medium text-text truncate">
                              {p.name}
                            </span>
                          </div>
                          <span className="font-mono text-[13px] font-medium tabular-nums text-text shrink-0">
                            {p.quantity.toLocaleString()}
                          </span>
                        </div>
                        <div className="pl-6">
                          <div className="h-1 w-full overflow-hidden rounded-full bg-border/60">
                            <div
                              className={cn(
                                "h-full rounded-full",
                                index === 0 ? "bg-accent" : "bg-muted/50"
                              )}
                              style={{ width: `${share}%` }}
                            />
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </Card>
          </div>
        </section>
      )}

      {tab === "quality" && qualityReport && !loading && (
        <section className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <h2 className="text-sm font-medium text-text m-0">Returns & adjustments</h2>
              <p className="font-mono text-xs text-muted tabular-nums m-0">
                {qualityReport.startDate} – {qualityReport.endDate} ·{" "}
                {qualityReport.entries.length.toLocaleString()}{" "}
                {qualityReport.entries.length === 1 ? "entry" : "entries"}
              </p>
            </div>
            <div className="no-print flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={exportQualityCSV}
                disabled={qualityReport.entries.length === 0}
              >
                <DownloadSimple size={18} weight="regular" className="shrink-0" />
                Export CSV
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => window.print()}>
                <Printer size={18} weight="regular" className="shrink-0" />
                Print
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <StatCard
              label="Returned units"
              value={qualityReport.totalReturns}
              description={`${qualityReport.returnCount.toLocaleString()} ${qualityReport.returnCount === 1 ? "return" : "returns"} recorded`}
            />
            <StatCard
              label="Adjustments removed"
              value={qualityReport.totalAdjustments}
              accent={qualityReport.totalAdjustments > 0 ? "warning" : "muted"}
              warn={qualityReport.totalAdjustments > 0}
              description={`${qualityReport.adjustmentCount.toLocaleString()} ${qualityReport.adjustmentCount === 1 ? "correction" : "corrections"} recorded`}
            />
          </div>

          {qualityReport.entries.length === 0 ? (
            <SurfaceCard className="p-10 text-center">
              <p className="text-[13px] text-muted m-0">
                No returns or adjustments recorded in this period
              </p>
            </SurfaceCard>
          ) : (
            <SurfaceCard className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-[13px] min-w-[640px]">
                <thead>
                  <tr className="bg-bg/60 border-b border-border text-xs font-medium text-muted">
                    <th className="px-4 py-2.5 font-medium">Date</th>
                    <th className="px-4 py-2.5 font-medium">Type</th>
                    <th className="px-4 py-2.5 font-medium text-right">Qty</th>
                    <th className="px-4 py-2.5 font-medium">Product / Variant</th>
                    <th className="px-4 py-2.5 font-medium">Reference / Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {qualityReport.entries.map((entry) => {
                    const isReturn = entry.type === "RETURN"
                    return (
                      <tr key={entry.id}>
                        <td className="px-4 py-3 font-mono text-xs text-muted tabular-nums whitespace-nowrap">
                          {entry.date}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span className="inline-flex items-center gap-2 font-medium text-text">
                            <span
                              className={cn(
                                "w-2 h-2 rounded-full shrink-0",
                                isReturn ? "bg-event-return" : "bg-event-adjustment"
                              )}
                            />
                            {isReturn ? "Return" : "Adjustment"}
                          </span>
                        </td>
                        <td
                          className={cn(
                            "px-4 py-3 text-right font-mono font-medium tabular-nums whitespace-nowrap",
                            isReturn ? "text-success" : "text-error"
                          )}
                        >
                          {isReturn ? "+" : "-"}
                          {entry.quantity.toLocaleString()}
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-medium text-text">{entry.productName}</div>
                          <div className="text-xs text-muted">
                            {entry.variantLabel}
                            {entry.sku && (
                              <>
                                {" · "}
                                <span className="font-mono text-[11px]">{entry.sku}</span>
                              </>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-xs">
                          <div className="font-mono text-text">{entry.reference || "—"}</div>
                          {entry.note && <div className="text-muted mt-0.5">{entry.note}</div>}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </SurfaceCard>
          )}
        </section>
      )}
    </div>
  )
}
