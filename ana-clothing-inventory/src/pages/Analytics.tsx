// Analytics — stock health KPIs, inventory flow chart, restock alerts, size/color demand, dead stock, and returns
import { useCallback, useEffect, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import {
  getStockSummary,
  getTopProducts,
  getEventTrends,
  getClothingInsights,
  type StockSummary,
  type ProductPerformance,
  type TrendData,
  type ClothingInsights,
} from "../engine/analytics-engine"
import { onSyncPulled } from "../sync/sync-events"
import Card from "../ui/components/Card"
import StatCard from "../ui/components/StatCard"
import { Skeleton } from "@/components/ui/skeleton"
import {
  BarChart,
  Bar,
  CartesianGrid,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
} from "recharts"
import { colors } from "../ui/tokens"
import { cn } from "@/lib/utils"

type TrendRange = "7d" | "30d"
type RestockFilter = "all" | "out" | "low"
type BreakdownTab = "size" | "color" | "dead"

// Sales leads in ANA's maroon accent; stock-in sits quietly in a warm neutral step.
const chartColors = {
  stockIn: "#C6BEB5",
  sale: colors.accent,
}

type AnalyticsSnapshot = {
  summary: StockSummary
  products: ProductPerformance[]
  trends: TrendData[]
  insights: ClothingInsights
}

/** Pure read path — no React state involved. */
async function fetchAnalytics(range: TrendRange): Promise<AnalyticsSnapshot> {
  const [summary, products, trends, insights] = await Promise.all([
    getStockSummary(),
    getTopProducts(10),
    getEventTrends(range),
    getClothingInsights(30),
  ])
  return { summary, products, trends, insights }
}

function formatShortDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString("en", { month: "short", day: "numeric" })
}

interface FlowTooltipProps {
  active?: boolean
  payload?: { name?: string; value?: number; color?: string }[]
  label?: string
}

function FlowTooltip({ active, payload, label }: FlowTooltipProps) {
  if (!active || !payload || payload.length === 0) return null
  return (
    <div className="rounded-lg border border-border bg-surface px-3 py-2 shadow-[0_8px_24px_rgba(0,0,0,0.06)] space-y-1.5">
      <div className="font-mono text-[11px] text-muted">{label}</div>
      <div className="space-y-1">
        {payload.map((entry) => (
          <div key={entry.name} className="flex items-center justify-between gap-4 text-xs">
            <span className="flex items-center gap-1.5 text-muted">
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: entry.color }}
              />
              {entry.name}
            </span>
            <span className="font-mono font-medium text-text tabular-nums">
              {(entry.value ?? 0).toLocaleString()}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

function Loader() {
  return (
    <div className="space-y-8">
      <div className="space-y-2">
        <Skeleton className="h-8 w-36 rounded-lg" />
        <Skeleton className="h-4 w-64 rounded-md" />
      </div>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-28 rounded-xl" />
        ))}
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-8 space-y-6">
          <Skeleton className="h-96 rounded-xl" />
          <Skeleton className="h-80 rounded-xl" />
        </div>
        <div className="lg:col-span-4 space-y-6">
          <Skeleton className="h-96 rounded-xl" />
          <Skeleton className="h-80 rounded-xl" />
        </div>
      </div>
    </div>
  )
}

export default function Analytics() {
  const navigate = useNavigate()
  const [stockSummary, setStockSummary] = useState<StockSummary | null>(null)
  const [topProducts, setTopProducts] = useState<ProductPerformance[]>([])
  const [trends, setTrends] = useState<TrendData[]>([])
  const [insights, setInsights] = useState<ClothingInsights | null>(null)
  const [trendRange, setTrendRange] = useState<TrendRange>("7d")
  const [restockFilter, setRestockFilter] = useState<RestockFilter>("all")
  const [breakdownTab, setBreakdownTab] = useState<BreakdownTab>("size")
  const [loading, setLoading] = useState(true)
  const [trendsLoading, setTrendsLoading] = useState(false)

  // Latest selected range — a remote refresh must re-fetch the chart the user
  // is actually looking at, not always the default 7d view.
  const trendRangeRef = useRef<TrendRange>("7d")

  const applySnapshot = useCallback((snapshot: AnalyticsSnapshot) => {
    setStockSummary(snapshot.summary)
    setTopProducts(snapshot.products)
    setTrends(snapshot.trends)
    setInsights(snapshot.insights)
    setLoading(false)
  }, [])

  useEffect(() => {
    let cancelled = false
    void fetchAnalytics("7d").then((snapshot) => {
      if (!cancelled) applySnapshot(snapshot)
    })
    return () => {
      cancelled = true
    }
  }, [applySnapshot])

  // Remote changes arrived from another device → refresh without the skeleton.
  useEffect(
    () =>
      onSyncPulled(() => {
        void fetchAnalytics(trendRangeRef.current).then(applySnapshot)
      }),
    [applySnapshot]
  )

  async function changeTrendRange(range: TrendRange) {
    trendRangeRef.current = range
    setTrendRange(range)
    setTrendsLoading(true)
    const data = await getEventTrends(range)
    setTrends(data)
    setTrendsLoading(false)
  }

  function openVariantHistory(productId: string, variantId: string) {
    navigate(
      `/history?product=${encodeURIComponent(productId)}&variant=${encodeURIComponent(variantId)}`
    )
  }

  if (loading) return <Loader />

  const totalPeriodStockIn = trends.reduce((sum, row) => sum + row.stockIn, 0)
  const totalPeriodSales = trends.reduce((sum, row) => sum + row.sale, 0)
  const maxTopSales = topProducts.reduce((max, p) => Math.max(max, p.totalSalesQuantity), 0)

  const restockAlerts = insights?.restockAlerts ?? []
  const filteredRestock = restockAlerts.filter((item) =>
    restockFilter === "all" ? true : item.status === restockFilter
  )

  const sizeDemand = insights?.sizeDemand ?? []
  const colorDemand = insights?.colorDemand ?? []
  const deadStock = insights?.deadStock ?? []
  const quality = insights?.quality

  const activeDemandRows = breakdownTab === "size" ? sizeDemand : colorDemand
  const maxDemandUnits = activeDemandRows.reduce((max, r) => Math.max(max, r.unitsSold), 0)

  return (
    <div className="space-y-8">
      <header className="space-y-1">
        <h1 className="text-[28px] leading-[1.15] font-medium tracking-[-0.015em] text-text m-0">
          Analytics
        </h1>
        <p className="text-[13px] text-muted m-0">
          {stockSummary
            ? `${stockSummary.totalProducts.toLocaleString()} products · ${stockSummary.totalVariants.toLocaleString()} variants · low stock threshold ≤ ${stockSummary.lowStockThreshold} units`
            : "Stock health, movement trends, and demand"}
        </p>
      </header>

      {/* KPI Row — 4 balanced cards */}
      {stockSummary && (
        <section aria-label="Inventory summary" className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <StatCard
            label="Total stock units"
            value={stockSummary.totalStock}
            description={`${stockSummary.totalVariants.toLocaleString()} tracked variants`}
          />
          <StatCard
            label="Low stock"
            value={stockSummary.lowStockItems}
            accent={stockSummary.lowStockItems > 0 ? "warning" : "muted"}
            warn={stockSummary.lowStockItems > 0}
            description={
              stockSummary.lowStockItems > 0
                ? `1–${stockSummary.lowStockThreshold} units on hand`
                : "All levels stable"
            }
          />
          <StatCard
            label="Out of stock"
            value={stockSummary.outOfStockItems}
            accent={stockSummary.outOfStockItems > 0 ? "error" : "muted"}
            warn={stockSummary.outOfStockItems > 0}
            description={
              stockSummary.outOfStockItems > 0 ? "Needs restocking" : "All variants in stock"
            }
          />
          <StatCard
            label="Return rate (30d)"
            value={quality ? `${quality.returnRate}%` : "0%"}
            accent={quality && quality.returnRate >= 10 ? "warning" : "muted"}
            warn={Boolean(quality && quality.returnRate >= 10)}
            description={
              quality
                ? `${quality.returnUnits.toLocaleString()} returned · ${quality.adjustmentUnits.toLocaleString()} adjusted`
                : "No returns in 30 days"
            }
          />
        </section>
      )}

      {/* Two-column asymmetric layout — avoids dead vertical space between cards */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Main column (2/3): flow chart → restock table → returns & adjustments */}
        <div className="lg:col-span-8 space-y-6">
          <Card>
            <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
              <div className="space-y-1">
                <h2 className="text-sm font-medium text-text m-0">Inventory flow</h2>
                <div className="flex flex-wrap items-center gap-4 text-xs text-muted">
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: chartColors.sale }}
                    />
                    Sales
                    <span className="font-mono font-medium text-text tabular-nums">
                      {totalPeriodSales.toLocaleString()}
                    </span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: chartColors.stockIn }}
                    />
                    Stock in
                    <span className="font-mono font-medium text-text tabular-nums">
                      {totalPeriodStockIn.toLocaleString()}
                    </span>
                  </span>
                </div>
              </div>

              <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-bg border border-border">
                <button
                  type="button"
                  aria-pressed={trendRange === "7d"}
                  onClick={() => changeTrendRange("7d")}
                  className={cn(
                    "h-7 px-2.5 rounded-md text-xs font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                    trendRange === "7d"
                      ? "bg-surface text-text shadow-[0_1px_2px_rgba(0,0,0,0.05)] border border-border"
                      : "text-muted hover:text-text border border-transparent"
                  )}
                >
                  7 days
                </button>
                <button
                  type="button"
                  aria-pressed={trendRange === "30d"}
                  onClick={() => changeTrendRange("30d")}
                  className={cn(
                    "h-7 px-2.5 rounded-md text-xs font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                    trendRange === "30d"
                      ? "bg-surface text-text shadow-[0_1px_2px_rgba(0,0,0,0.05)] border border-border"
                      : "text-muted hover:text-text border border-transparent"
                  )}
                >
                  30 days
                </button>
              </div>
            </div>

            {trendsLoading ? (
              <Skeleton className="h-[300px] w-full rounded-lg" />
            ) : trends.length > 0 ? (
              <ResponsiveContainer width="100%" height={300}>
                <BarChart
                  data={trends}
                  margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
                  barGap={4}
                >
                  <CartesianGrid
                    vertical={false}
                    stroke={colors.border}
                    strokeDasharray="3 3"
                  />
                  <XAxis
                    dataKey="label"
                    axisLine={false}
                    tickLine={false}
                    tickMargin={8}
                    tick={{
                      fontSize: 11,
                      fill: colors.muted,
                      fontFamily: "var(--font-mono)",
                    }}
                  />
                  <YAxis
                    axisLine={false}
                    tickLine={false}
                    width={36}
                    allowDecimals={false}
                    tick={{
                      fontSize: 11,
                      fill: colors.muted,
                      fontFamily: "var(--font-mono)",
                    }}
                  />
                  <Tooltip
                    content={<FlowTooltip />}
                    cursor={{ fill: "rgba(28, 28, 28, 0.03)" }}
                  />
                  <Bar
                    dataKey="stockIn"
                    name="Stock in"
                    fill={chartColors.stockIn}
                    radius={[4, 4, 0, 0]}
                    maxBarSize={24}
                  />
                  <Bar
                    dataKey="sale"
                    name="Sales"
                    fill={chartColors.sale}
                    radius={[4, 4, 0, 0]}
                    maxBarSize={24}
                  />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="flex items-center justify-center h-[300px] text-muted text-[13px]">
                No movement data for this period
              </div>
            )}
          </Card>

          <Card>
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div className="space-y-0.5">
                <h2 className="text-sm font-medium text-text m-0">Needs restocking</h2>
                <p className="text-xs text-muted m-0">
                  Variants at or below {stockSummary?.lowStockThreshold ?? 5} units, ordered by urgency
                </p>
              </div>

              <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-bg border border-border">
                {(
                  [
                    { id: "all", label: `All (${restockAlerts.length})` },
                    {
                      id: "out",
                      label: `Out (${restockAlerts.filter((a) => a.status === "out").length})`,
                    },
                    {
                      id: "low",
                      label: `Low (${restockAlerts.filter((a) => a.status === "low").length})`,
                    },
                  ] as const
                ).map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={restockFilter === option.id}
                    onClick={() => setRestockFilter(option.id)}
                    className={cn(
                      "h-7 px-2.5 rounded-md text-xs font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                      restockFilter === option.id
                        ? "bg-surface text-text shadow-[0_1px_2px_rgba(0,0,0,0.05)] border border-border"
                        : "text-muted hover:text-text border border-transparent"
                    )}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>

            {filteredRestock.length === 0 ? (
              <p className="py-8 text-center text-[13px] text-muted m-0">
                No variants need restocking in this view
              </p>
            ) : (
              <div className="max-h-[360px] overflow-y-auto -mx-2 px-2">
                <div className="grid grid-cols-[1fr_4.5rem_4.5rem_4.5rem] gap-3 px-2 pb-2 border-b border-border text-xs text-muted">
                  <span>Variant</span>
                  <span className="text-right">Stock</span>
                  <span className="text-right">30d sold</span>
                  <span className="text-right">Est. left</span>
                </div>
                <div className="divide-y divide-border/60">
                  {filteredRestock.map((item) => (
                    <button
                      key={item.variantId}
                      type="button"
                      onClick={() => openVariantHistory(item.productId, item.variantId)}
                      title="Open variant movement history"
                      className="grid w-full grid-cols-[1fr_4.5rem_4.5rem_4.5rem] items-center gap-3 px-2 py-2.5 rounded-md text-left transition-colors duration-150 hover:bg-text/[0.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    >
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-text truncate">
                          {item.productName}
                        </div>
                        <div className="text-xs text-muted truncate">
                          {item.size} / {item.color}
                          {item.sku && (
                            <>
                              {" · "}
                              <span className="font-mono text-[11px]">{item.sku}</span>
                            </>
                          )}
                        </div>
                      </div>

                      <span
                        className={cn(
                          "text-right font-mono text-[13px] font-medium tabular-nums",
                          item.status === "out" ? "text-error" : "text-warning"
                        )}
                      >
                        {item.stock.toLocaleString()}
                      </span>

                      <span className="text-right font-mono text-xs tabular-nums text-muted">
                        {item.soldLast30d > 0 ? item.soldLast30d.toLocaleString() : "—"}
                      </span>

                      <span className="text-right font-mono text-xs tabular-nums text-muted">
                        {item.daysLeft === null
                          ? "—"
                          : item.daysLeft === 0
                            ? "0d"
                            : `~${item.daysLeft}d`}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </Card>

          {quality && (quality.returnUnits > 0 || quality.adjustmentUnits > 0) && (
            <Card header="Returns & adjustments" meta="Last 30 days">
              <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-start">
                <div className="md:col-span-5 grid grid-cols-2 gap-4">
                  <div className="rounded-lg border border-border bg-bg/50 p-4 space-y-1">
                    <div className="text-xs text-muted">Customer returns</div>
                    <div className="font-mono text-xl font-medium tabular-nums text-text">
                      {quality.returnUnits.toLocaleString()}
                    </div>
                    <div className="text-xs text-muted">
                      {quality.returnCount.toLocaleString()}{" "}
                      {quality.returnCount === 1 ? "return" : "returns"} · {quality.returnRate}% rate
                    </div>
                  </div>
                  <div className="rounded-lg border border-border bg-bg/50 p-4 space-y-1">
                    <div className="text-xs text-muted">Adjustments removed</div>
                    <div className="font-mono text-xl font-medium tabular-nums text-text">
                      {quality.adjustmentUnits.toLocaleString()}
                    </div>
                    <div className="text-xs text-muted">
                      {quality.adjustmentCount.toLocaleString()}{" "}
                      {quality.adjustmentCount === 1 ? "correction" : "corrections"}
                    </div>
                  </div>
                </div>

                <div className="md:col-span-7">
                  <div className="text-xs text-muted mb-2">Most returned products</div>
                  {quality.topReturnedProducts.length === 0 ? (
                    <p className="text-[13px] text-muted m-0">
                      No product returns in the last 30 days
                    </p>
                  ) : (
                    <div className="divide-y divide-border/60">
                      {quality.topReturnedProducts.map((item) => (
                        <div
                          key={item.productId}
                          className="flex items-baseline justify-between gap-4 py-2 first:pt-0 last:pb-0 text-[13px]"
                        >
                          <span className="font-medium text-text truncate">{item.productName}</span>
                          <span className="font-mono text-xs font-medium tabular-nums text-muted shrink-0">
                            {item.returnUnits.toLocaleString()}{" "}
                            {item.returnUnits === 1 ? "unit" : "units"}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </Card>
          )}
        </div>

        {/* Side column (1/3): top products → demand & dead stock */}
        <div className="lg:col-span-4 space-y-6">
          <Card
            header="Top products"
            meta={topProducts.length > 0 ? `Top ${topProducts.length}` : undefined}
          >
            {topProducts.length === 0 ? (
              <p className="py-8 text-center text-[13px] text-muted m-0">No sales data yet</p>
            ) : (
              <div className="divide-y divide-border/70">
                {topProducts.map((product, index) => {
                  const share =
                    maxTopSales > 0
                      ? Math.round((product.totalSalesQuantity / maxTopSales) * 100)
                      : 0
                  return (
                    <div key={product.productId} className="py-3 first:pt-0 last:pb-0 space-y-1.5">
                      <div className="flex items-baseline justify-between gap-3">
                        <div className="flex items-baseline gap-2.5 min-w-0">
                          <span className="font-mono text-xs tabular-nums text-muted w-4 shrink-0">
                            {index + 1}
                          </span>
                          <span className="text-[13px] font-medium text-text truncate">
                            {product.productName}
                          </span>
                        </div>
                        <span className="font-mono text-[13px] font-medium tabular-nums text-text shrink-0">
                          {product.totalSalesQuantity.toLocaleString()}
                        </span>
                      </div>

                      <div className="flex items-center gap-3 pl-6">
                        <div className="h-1 flex-1 overflow-hidden rounded-full bg-border/60">
                          <div
                            className={cn(
                              "h-full rounded-full",
                              index === 0 ? "bg-accent" : "bg-muted/50"
                            )}
                            style={{ width: `${share}%` }}
                          />
                        </div>
                        <span className="font-mono text-[11px] tabular-nums text-muted shrink-0">
                          {product.totalSalesEvents.toLocaleString()}{" "}
                          {product.totalSalesEvents === 1 ? "sale" : "sales"}
                        </span>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </Card>

          <Card>
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <h2 className="text-sm font-medium text-text m-0">Demand & dead stock</h2>
              <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-bg border border-border">
                {(
                  [
                    { id: "size", label: "By size" },
                    { id: "color", label: "By color" },
                    { id: "dead", label: `Unsold (${deadStock.length})` },
                  ] as const
                ).map((tabOption) => (
                  <button
                    key={tabOption.id}
                    type="button"
                    aria-pressed={breakdownTab === tabOption.id}
                    onClick={() => setBreakdownTab(tabOption.id)}
                    className={cn(
                      "h-7 px-2.5 rounded-md text-xs font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
                      breakdownTab === tabOption.id
                        ? "bg-surface text-text shadow-[0_1px_2px_rgba(0,0,0,0.05)] border border-border"
                        : "text-muted hover:text-text border border-transparent"
                    )}
                  >
                    {tabOption.label}
                  </button>
                ))}
              </div>
            </div>

            {breakdownTab === "dead" ? (
              deadStock.length === 0 ? (
                <p className="py-8 text-center text-[13px] text-muted m-0">
                  Every stocked variant sold in the last 30 days
                </p>
              ) : (
                <div className="max-h-[360px] overflow-y-auto -mx-2 px-2 divide-y divide-border/60">
                  {deadStock.map((item) => (
                    <button
                      key={item.variantId}
                      type="button"
                      onClick={() => openVariantHistory(item.productId, item.variantId)}
                      title="Open variant movement history"
                      className="flex w-full items-baseline justify-between gap-3 px-2 py-2.5 rounded-md text-left transition-colors duration-150 hover:bg-text/[0.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    >
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-text truncate">
                          {item.productName}
                        </div>
                        <div className="text-xs text-muted truncate">
                          {item.size} / {item.color}
                          {item.sku && (
                            <>
                              {" · "}
                              <span className="font-mono text-[11px]">{item.sku}</span>
                            </>
                          )}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div className="font-mono text-[13px] font-medium text-text tabular-nums">
                          {item.stock.toLocaleString()} {item.stock === 1 ? "unit" : "units"}
                        </div>
                        <div className="font-mono text-[11px] text-muted tabular-nums">
                          {item.lastSoldAt ? `Last ${formatShortDate(item.lastSoldAt)}` : "Never sold"}
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              )
            ) : activeDemandRows.length === 0 ? (
              <p className="py-8 text-center text-[13px] text-muted m-0">
                No sales recorded in the last 30 days
              </p>
            ) : (
              <div className="space-y-3 max-h-[360px] overflow-y-auto pr-1">
                {activeDemandRows.map((row) => {
                  const width =
                    maxDemandUnits > 0 ? Math.round((row.unitsSold / maxDemandUnits) * 100) : 0
                  const isLeader = row.unitsSold === maxDemandUnits && maxDemandUnits > 0
                  return (
                    <div key={row.label} className="space-y-1.5">
                      <div className="flex items-baseline justify-between gap-3 text-[13px]">
                        <span className="font-medium text-text truncate">{row.label}</span>
                        <div className="flex items-baseline gap-2 font-mono tabular-nums shrink-0">
                          <span className="text-text font-medium">
                            {row.unitsSold.toLocaleString()}
                          </span>
                          <span className="text-xs text-muted w-9 text-right">{row.share}%</span>
                        </div>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-border/60">
                        <div
                          className={cn(
                            "h-full rounded-full",
                            isLeader ? "bg-accent" : "bg-muted/50"
                          )}
                          style={{ width: `${width}%` }}
                        />
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </Card>
        </div>
      </section>
    </div>
  )
}
