// Dashboard — period overview, tabular KPI row, 7-day sales chart, and recent movement ledger
import { useEffect, useState, useCallback } from "react"
import { useNavigate } from "react-router-dom"
import { getAllProducts, getAllVariants, getRecentEvents } from "../engine/queries"
import { getStockMap } from "../engine/stock-engine"
import { toDateInput } from "../lib/date-range"
import { getDailySales } from "../engine/analytics-engine"
import { getSyncMetrics, type SyncMetrics } from "../sync/sync-monitor"
import { onSyncPulled } from "../sync/sync-events"
import type { InventoryEvent } from "../db/models"
import Card from "../ui/components/Card"
import Timeline, { type TimelineEvent } from "../ui/components/Timeline"
import StatCard from "../ui/components/StatCard"
import { Skeleton } from "@/components/ui/skeleton"
import { colors } from "../ui/tokens"
import {
  AreaChart,
  Area,
  CartesianGrid,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
} from "recharts"

interface SalesPoint {
  date: string
  sales: number
}

interface DashboardData {
  totalProducts: number
  totalVariants: number
  totalStock: number
  recentEvents: InventoryEvent[]
  metrics: SyncMetrics
  chartData: SalesPoint[]
}

/** Pure read path — computes the dashboard payload without touching React state. */
async function fetchDashboardData(): Promise<DashboardData> {
  const [products, variants, events, metrics, stockMap] = await Promise.all([
    getAllProducts(),
    getAllVariants(),
    getRecentEvents(10),
    getSyncMetrics(),
    getStockMap(),
  ])

  const activeProducts = products.filter((p) => !p.archived_at)
  const activeProductIds = new Set(activeProducts.map((p) => p.id))
  const activeVariants = variants.filter((v) => activeProductIds.has(v.product_id))

  // One pass over the event log instead of one scan per variant.
  const totalStock = activeVariants.reduce((sum, variant) => sum + (stockMap.get(variant.id) ?? 0), 0)

  const chartData: SalesPoint[] = []
  for (let i = 6; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000)
    const dateStr = d.toISOString().slice(0, 10)
    const daySales = await getDailySales(dateStr)
    chartData.push({
      date: d.toLocaleDateString("en", { month: "short", day: "numeric" }),
      sales: daySales.totalQuantity,
    })
  }

  return {
    totalProducts: activeProducts.length,
    totalVariants: activeVariants.length,
    totalStock,
    recentEvents: events,
    metrics,
    chartData,
  }
}

interface SalesTooltipProps {
  active?: boolean
  payload?: { value?: number }[]
  label?: string
}

function SalesTooltip({ active, payload, label }: SalesTooltipProps) {
  if (!active || !payload || payload.length === 0) return null
  const value = payload[0]?.value ?? 0
  return (
    <div className="rounded-lg border border-border bg-surface px-3 py-2 shadow-[0_8px_24px_rgba(0,0,0,0.06)]">
      <div className="font-mono text-[11px] text-muted">{label}</div>
      <div className="mt-1 flex items-center gap-2">
        <span className="w-2 h-2 rounded-full bg-accent shrink-0" />
        <span className="font-mono text-sm font-medium text-text tabular-nums">
          {value.toLocaleString()}
        </span>
        <span className="text-xs text-muted">
          {value === 1 ? "unit" : "units"}
        </span>
      </div>
    </div>
  )
}

function Loader() {
  return (
    <div className="space-y-8">
      <div className="space-y-2">
        <Skeleton className="h-8 w-48 rounded-lg" />
        <Skeleton className="h-4 w-44 rounded-md" />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Skeleton className="h-28 rounded-xl" />
        <Skeleton className="h-28 rounded-xl" />
        <Skeleton className="h-28 rounded-xl" />
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <Skeleton className="lg:col-span-8 h-96 rounded-xl" />
        <Skeleton className="lg:col-span-4 h-96 rounded-xl" />
      </div>
    </div>
  )
}

export default function Dashboard() {
  const navigate = useNavigate()
  const [data, setData] = useState<DashboardData | null>(null)
  const [loading, setLoading] = useState(true)

  // Fetching and committing are separate so the effect never sets state
  // synchronously (the data arrives in a `.then` continuation).
  const commit = useCallback((next: DashboardData) => {
    setData(next)
    setLoading(false)
  }, [])

  useEffect(() => {
    let cancelled = false
    void fetchDashboardData().then((next) => {
      if (!cancelled) commit(next)
    })
    // Re-load whenever the sync engine pulls remote changes
    const unsubscribe = onSyncPulled(() => {
      void fetchDashboardData().then(commit)
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [commit])

  if (loading) return <Loader />
  if (!data) return null

  const now = new Date()
  const currentMonth = now.toLocaleDateString("en", { month: "long" })
  const currentYear = now.getFullYear()

  const syncStatus = !data.metrics.isOnline
    ? { label: "Offline", dot: "bg-error", tone: "text-error" }
    : !data.metrics.isConfigured
      ? { label: "Local only", dot: "bg-muted", tone: "text-muted" }
      : { label: "Synced", dot: "bg-success", tone: "text-muted" }

  const totalWeekSales = data.chartData.reduce((sum, point) => sum + point.sales, 0)
  const dateRangeLabel =
    data.chartData.length >= 2
      ? `${data.chartData[0].date} – ${data.chartData[data.chartData.length - 1].date}`
      : undefined
  const peakPoint =
    totalWeekSales > 0
      ? data.chartData.reduce((best, point) => (point.sales > best.sales ? point : best), data.chartData[0])
      : null

  const timelineEvents: TimelineEvent[] = data.recentEvents.map((e) => ({
    id: e.id,
    type: e.type,
    quantity: e.quantity,
    label: e.reference ?? e.note ?? "No reference",
    timestamp: e.created_at,
    // Drill-through: the exact day this movement happened, for this variant.
    onSelect: () => {
      const day = toDateInput(e.created_at)
      navigate(`/history?variant=${encodeURIComponent(e.variant_id)}&day=${day}`)
    },
  }))

  return (
    <div className="space-y-8">
      {/* Period heading and sync context */}
      <header className="space-y-1">
        <h1 className="text-[28px] leading-[1.15] font-medium tracking-[-0.015em] text-text m-0">
          {currentMonth}{" "}
          <span className="text-muted font-normal">{currentYear}</span>
        </h1>
        <div className="flex items-center gap-2 text-[13px] text-muted">
          <span>Inventory overview</span>
          <span aria-hidden="true">·</span>
          <span className={`inline-flex items-center gap-1.5 ${syncStatus.tone}`}>
            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${syncStatus.dot}`} />
            {syncStatus.label}
          </span>
        </div>
      </header>

      {/* KPI row — equal-height compact stat cards */}
      <section aria-label="Key inventory metrics" className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCard
          label="Total products"
          value={data.totalProducts}
          description={`${data.totalVariants.toLocaleString()} ${data.totalVariants === 1 ? "variant" : "variants"} in catalog`}
        />
        <StatCard
          label="Total stock units"
          value={data.totalStock}
          description="On hand across all variants"
        />
        <StatCard
          label="Pending sync"
          value={data.metrics.retryQueueSize}
          accent={data.metrics.retryQueueSize > 0 ? "warning" : "muted"}
          warn={data.metrics.retryQueueSize > 0}
          description={
            !data.metrics.isOnline
              ? "Offline — queued locally"
              : data.metrics.retryQueueSize > 0
                ? "Waiting to push"
                : "All changes synced"
          }
        />
      </section>

      {/* Asymmetric content grid — primary chart (2/3) + recent movement list (1/3) */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <Card
          header="7-day sales"
          meta={dateRangeLabel}
          className="lg:col-span-8"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2 mb-6">
            <div className="flex items-baseline gap-2">
              <span className="text-[28px] leading-none font-medium tabular-nums tracking-[-0.015em] text-text">
                {totalWeekSales.toLocaleString()}
              </span>
              <span className="text-[13px] text-muted">
                {totalWeekSales === 1 ? "unit sold" : "units sold"}
              </span>
            </div>
            {peakPoint && (
              <div className="font-mono text-xs text-muted tabular-nums">
                Peak {peakPoint.date} · {peakPoint.sales.toLocaleString()}
              </div>
            )}
          </div>

          {data.chartData.length > 0 ? (
            <ResponsiveContainer width="100%" height={280}>
              <AreaChart
                data={data.chartData}
                margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
              >
                <defs>
                  <linearGradient id="salesGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={colors.accent} stopOpacity={0.14} />
                    <stop offset="100%" stopColor={colors.accent} stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid
                  vertical={false}
                  stroke={colors.border}
                  strokeDasharray="3 3"
                />
                <XAxis
                  dataKey="date"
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
                  content={<SalesTooltip />}
                  cursor={{ stroke: colors.border, strokeWidth: 1 }}
                />
                <Area
                  type="monotone"
                  dataKey="sales"
                  stroke={colors.accent}
                  strokeWidth={2}
                  fill="url(#salesGrad)"
                  activeDot={{
                    r: 4,
                    fill: colors.accent,
                    stroke: colors.surface,
                    strokeWidth: 2,
                  }}
                />
              </AreaChart>
            </ResponsiveContainer>
          ) : (
            <div className="flex items-center justify-center h-[280px] text-muted text-[13px]">
              No sales recorded in the last 7 days
            </div>
          )}
        </Card>

        <Card
          header="Recent activity"
          meta={data.recentEvents.length > 0 ? `${data.recentEvents.length} latest` : undefined}
          className="lg:col-span-4"
        >
          <div className="max-h-[344px] overflow-y-auto pr-2 -mr-2">
            <Timeline events={timelineEvents} />
          </div>
        </Card>
      </section>
    </div>
  )
}
