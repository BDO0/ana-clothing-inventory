// Analytics — stock health KPIs, inventory flow chart, and ranked top products
import { useCallback, useEffect, useRef, useState } from "react"
import {
  getStockSummary,
  getTopProducts,
  getEventTrends,
  type StockSummary,
  type ProductPerformance,
  type TrendData,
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

// Sales leads in ANA's maroon accent; stock-in sits quietly in a warm neutral step.
const chartColors = {
  stockIn: "#C6BEB5",
  sale: colors.accent,
}

type AnalyticsSnapshot = {
  summary: StockSummary
  products: ProductPerformance[]
  trends: TrendData[]
}

/** Pure read path — no React state involved. */
async function fetchAnalytics(range: TrendRange): Promise<AnalyticsSnapshot> {
  const [summary, products, trends] = await Promise.all([
    getStockSummary(),
    getTopProducts(10),
    getEventTrends(range),
  ])
  return { summary, products, trends }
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
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {[1, 2, 3, 4, 5, 6].map((i) => (
          <Skeleton key={i} className="h-28 rounded-xl" />
        ))}
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <Skeleton className="lg:col-span-8 h-96 rounded-xl" />
        <Skeleton className="lg:col-span-4 h-96 rounded-xl" />
      </div>
    </div>
  )
}

export default function Analytics() {
  const [stockSummary, setStockSummary] = useState<StockSummary | null>(null)
  const [topProducts, setTopProducts] = useState<ProductPerformance[]>([])
  const [trends, setTrends] = useState<TrendData[]>([])
  const [trendRange, setTrendRange] = useState<TrendRange>("7d")
  const [loading, setLoading] = useState(true)
  const [trendsLoading, setTrendsLoading] = useState(false)

  // Latest selected range — a remote refresh must re-fetch the chart the user
  // is actually looking at, not always the default 7d view.
  const trendRangeRef = useRef<TrendRange>("7d")

  const applySnapshot = useCallback((snapshot: AnalyticsSnapshot) => {
    setStockSummary(snapshot.summary)
    setTopProducts(snapshot.products)
    setTrends(snapshot.trends)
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

  if (loading) return <Loader />

  const totalPeriodStockIn = trends.reduce((sum, row) => sum + row.stockIn, 0)
  const totalPeriodSales = trends.reduce((sum, row) => sum + row.sale, 0)
  const maxTopSales = topProducts.reduce((max, p) => Math.max(max, p.totalSalesQuantity), 0)

  return (
    <div className="space-y-8">
      <header className="space-y-1">
        <h1 className="text-[28px] leading-[1.15] font-medium tracking-[-0.015em] text-text m-0">
          Analytics
        </h1>
        <p className="text-[13px] text-muted m-0">
          Stock health, movement trends, and top sellers
        </p>
      </header>

      {/* KPI Grid */}
      {stockSummary && (
        <section aria-label="Inventory summary" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <StatCard label="Total products" value={stockSummary.totalProducts} />
          <StatCard label="Total variants" value={stockSummary.totalVariants} />
          <StatCard label="Total stock units" value={stockSummary.totalStock} />
          <StatCard
            label="Low stock items"
            value={stockSummary.lowStockItems}
            accent={stockSummary.lowStockItems > 0 ? "warning" : "muted"}
            warn={stockSummary.lowStockItems > 0}
            description={
              stockSummary.lowStockItems > 0 ? "Items need reordering" : "All levels stable"
            }
          />
          <StatCard
            label="Out of stock"
            value={stockSummary.outOfStockItems}
            accent={stockSummary.outOfStockItems > 0 ? "error" : "muted"}
            warn={stockSummary.outOfStockItems > 0}
            description={
              stockSummary.outOfStockItems > 0 ? "Replenish immediately" : "All variants active"
            }
          />
          <StatCard
            label="Low stock threshold"
            value={stockSummary.lowStockThreshold}
            accent="muted"
            description="Units before low-stock alert"
          />
        </section>
      )}

      {/* Asymmetric data grid — main flow chart (2/3) + ranked top products (1/3) */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <Card className="lg:col-span-8">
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

        <Card
          header="Top products"
          meta={topProducts.length > 0 ? `Top ${topProducts.length}` : undefined}
          className="lg:col-span-4"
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
      </section>
    </div>
  )
}
