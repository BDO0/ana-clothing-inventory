// Reports — business overview, exportable inventory sheet, and 30-day sales report
import { useEffect, useRef, useState } from "react"
import {
  generateInventoryReport,
  generateSalesReport,
  generateBusinessOverview,
  type InventoryReport,
  type SalesReport,
  type BusinessOverview,
} from "../engine/report-engine"
import { onSyncPulled } from "../sync/sync-events"
import { downloadCsv, type CsvCell } from "../lib/csv"
import Card from "../ui/components/Card"
import StatCard from "../ui/components/StatCard"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Download } from "lucide-react"
import { cn } from "@/lib/utils"

type ReportTab = "inventory" | "sales" | "overview"

function formatGeneratedAt(timestamp: string | number): string {
  const date = new Date(timestamp)
  const monthDay = date.toLocaleDateString("en", { month: "short", day: "numeric" })
  const time = date.toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit", hour12: false })
  return `${monthDay}, ${time}`
}

export default function Reports() {
  const [tab, setTab] = useState<ReportTab>("overview")
  const [overview, setOverview] = useState<BusinessOverview | null>(null)
  const [inventory, setInventory] = useState<InventoryReport | null>(null)
  const [sales, setSales] = useState<SalesReport | null>(null)
  const [loading, setLoading] = useState(true)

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

  // Track the visible tab so a remote refresh reloads the right report.
  const tabRef = useRef<ReportTab>("overview")
  useEffect(() => {
    tabRef.current = tab
  }, [tab])

  // Remote changes arrived from another device → silently regenerate the
  // visible report (no skeleton, no tab switch).
  useEffect(
    () =>
      onSyncPulled(() => {
        void (async () => {
          try {
            if (tabRef.current === "inventory") {
              setInventory(await generateInventoryReport())
            } else if (tabRef.current === "sales") {
              const end = new Date().toISOString().slice(0, 10)
              const start = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10)
              setSales(await generateSalesReport(start, end))
            } else {
              setOverview(await generateBusinessOverview())
            }
          } catch {
            // A failed refresh must never break the report that is on screen.
          }
        })()
      }),
    []
  )

  async function loadInventory() {
    setLoading(true)
    const data = await generateInventoryReport()
    setInventory(data)
    setTab("inventory")
    setLoading(false)
  }

  async function loadSales() {
    setLoading(true)
    const end = new Date().toISOString().slice(0, 10)
    const start = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10)
    const data = await generateSalesReport(start, end)
    setSales(data)
    setTab("sales")
    setLoading(false)
  }

  function exportInventoryCSV() {
    if (!inventory) return
    const rows: CsvCell[][] = [["Product Name", "Size", "Color", "SKU", "Stock"]]
    for (const item of inventory.items) {
      for (const v of item.variants) {
        rows.push([
          item.productName,
          v.size || "N/A",
          v.color || "N/A",
          v.sku || "N/A",
          v.stock,
        ])
      }
    }
    downloadCsv(`inventory_report_${new Date().toISOString().slice(0, 10)}.csv`, rows)
  }

  function exportSalesCSV() {
    if (!sales) return
    const rows: CsvCell[][] = [["Date", "Total Quantity", "Transactions"]]
    for (const day of sales.days) {
      rows.push([day.date, day.totalQuantity, day.transactions])
    }
    downloadCsv(`sales_report_${sales.startDate}_to_${sales.endDate}.csv`, rows)
  }

  const maxSalesProductQty = sales
    ? sales.topProducts.reduce((max, p) => Math.max(max, p.quantity), 0)
    : 0

  return (
    <div className="space-y-8">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <h1 className="text-[28px] leading-[1.15] font-medium tracking-[-0.015em] text-text m-0">
            Reports
          </h1>
          <p className="text-[13px] text-muted m-0">
            Business overview, stock sheet, and 30-day sales summary
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Report views"
          className="inline-flex items-center gap-1 p-1 rounded-lg bg-bg border border-border self-start sm:self-auto"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === "overview"}
            onClick={() => setTab("overview")}
            className={cn(
              "h-8 px-3 rounded-md text-xs font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
              tab === "overview"
                ? "bg-surface text-text shadow-[0_1px_2px_rgba(0,0,0,0.05)] border border-border"
                : "text-muted hover:text-text border border-transparent"
            )}
          >
            Business overview
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "inventory"}
            onClick={loadInventory}
            className={cn(
              "h-8 px-3 rounded-md text-xs font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
              tab === "inventory"
                ? "bg-surface text-text shadow-[0_1px_2px_rgba(0,0,0,0.05)] border border-border"
                : "text-muted hover:text-text border border-transparent"
            )}
          >
            Inventory
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "sales"}
            onClick={loadSales}
            className={cn(
              "h-8 px-3 rounded-md text-xs font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
              tab === "sales"
                ? "bg-surface text-text shadow-[0_1px_2px_rgba(0,0,0,0.05)] border border-border"
                : "text-muted hover:text-text border border-transparent"
            )}
          >
            Sales (30d)
          </button>
        </div>
      </header>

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
            <StatCard label="Total products" value={overview.products.total} />
            <StatCard label="Total stock" value={overview.stock.total} />
            <StatCard
              label="Low stock items"
              value={overview.stock.lowStock}
              accent={overview.stock.lowStock > 0 ? "warning" : "muted"}
              warn={overview.stock.lowStock > 0}
              description={
                overview.stock.lowStock > 0 ? "Items need replenishment" : "All levels stable"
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
            <StatCard label="Recent sales (50)" value={overview.sales.recentSales} />
            <StatCard label="Total sales qty" value={overview.sales.totalEvents} />
          </div>
        </section>
      )}

      {tab === "inventory" && inventory && !loading && (
        <Card>
          <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
            <div className="space-y-1">
              <h2 className="text-sm font-medium text-text m-0">Inventory report</h2>
              <p className="font-mono text-xs text-muted tabular-nums m-0">
                {inventory.totalProducts.toLocaleString()}{" "}
                {inventory.totalProducts === 1 ? "product" : "products"} ·{" "}
                {inventory.totalVariants.toLocaleString()}{" "}
                {inventory.totalVariants === 1 ? "variant" : "variants"} ·{" "}
                {inventory.totalStock.toLocaleString()}{" "}
                {inventory.totalStock === 1 ? "unit" : "units"}
              </p>
            </div>
            <Button type="button" variant="outline" size="sm" onClick={exportInventoryCSV}>
              <Download size={15} strokeWidth={1.5} />
              Export CSV
            </Button>
          </div>

          {inventory.items.length === 0 ? (
            <p className="py-8 text-center text-[13px] text-muted m-0">
              No inventory items to report
            </p>
          ) : (
            <div className="space-y-3">
              {inventory.items.map((item) => (
                <div
                  key={item.productId}
                  className="rounded-lg border border-border bg-bg/50 overflow-hidden"
                >
                  <div className="flex items-baseline justify-between gap-4 px-4 py-2.5 border-b border-border bg-bg/80">
                    <span className="text-sm font-medium text-text">{item.productName}</span>
                    <span className="font-mono text-xs font-medium tabular-nums text-muted shrink-0">
                      {item.totalStock.toLocaleString()}{" "}
                      {item.totalStock === 1 ? "unit" : "units"}
                    </span>
                  </div>
                  <div className="divide-y divide-border/60 bg-surface">
                    {item.variants.map((v) => (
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
                            v.stock <= 5 ? "text-error" : "text-text"
                          )}
                        >
                          {v.stock.toLocaleString()}
                        </span>
                      </div>
                    ))}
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
                {sales.totalSales === 1 ? "unit sold" : "units sold"}
              </p>
            </div>
            <Button type="button" variant="outline" size="sm" onClick={exportSalesCSV}>
              <Download size={15} strokeWidth={1.5} />
              Export CSV
            </Button>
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
              meta="Last 30 days"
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
    </div>
  )
}
