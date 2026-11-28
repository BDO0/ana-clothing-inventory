// Dashboard — premium greeting, big numbers, activity timeline + sales chart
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
import { AreaChart, Area, XAxis, YAxis, Tooltip, ResponsiveContainer } from "recharts"

const greetings = ["Good morning", "Good afternoon", "Good evening"]

function getGreeting(): string {
  const h = new Date().getHours()
  if (h < 12) return greetings[0]
  if (h < 17) return greetings[1]
  return greetings[2]
}

interface DashboardData {
  totalProducts: number
  totalStock: number
  recentEvents: InventoryEvent[]
  metrics: SyncMetrics
  chartData: { date: string; sales: number }[]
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

  // One pass over the event log instead of one scan per variant.
  const totalStock = variants.reduce((sum, variant) => sum + (stockMap.get(variant.id) ?? 0), 0)

  const chartData: { date: string; sales: number }[] = []
  for (let i = 6; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000)
    const dateStr = d.toISOString().slice(0, 10)
    const daySales = await getDailySales(dateStr)
    chartData.push({ date: d.toLocaleDateString("en", { month: "short", day: "numeric" }), sales: daySales.totalQuantity })
  }

  return { totalProducts: products.length, totalStock, recentEvents: events, metrics, chartData }
}

function Loader() {
  return (
    <div>
      <div className="mb-6">
        <Skeleton className="h-6 w-[30%] mb-2" />
        <Skeleton className="h-3 w-[20%]" />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6">
        <Skeleton className="h-[100px] rounded-xxl" />
        <Skeleton className="h-[100px] rounded-xxl" />
        <Skeleton className="h-[100px] rounded-xxl" />
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Skeleton className="h-[250px] rounded-xxl" />
        <Skeleton className="h-[250px] rounded-xxl" />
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
    <div className="space-y-6">
      {/* Greeting + sync status */}
      <div>
        <h2 className="text-xl font-semibold text-text tracking-tight m-0">
          {getGreeting()}.
        </h2>
        <p className="mt-1 text-[13px] text-muted m-0">
          Inventory overview
          <span className={[
            "ml-2",
            !data.metrics.isOnline ? "text-error" : !data.metrics.isConfigured ? "text-muted" : "text-success"
          ].join(" ")}>
            · {!data.metrics.isOnline ? "Offline" : !data.metrics.isConfigured ? "Local only" : "Synced"}
          </span>
        </p>
      </div>

      {/* KPI grid */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <StatCard
          label="Total Products"
          value={data.totalProducts}
          accent="accent"
        />
        <StatCard
          label="Total Stock Units"
          value={data.totalStock}
          accent="success"
        />
        <StatCard
          label="Pending Sync"
          value={data.metrics.retryQueueSize}
          accent={data.metrics.retryQueueSize > 0 ? "warning" : "muted"}
          description={data.metrics.isOnline ? "Database online" : "Database offline"}
          warn={data.metrics.retryQueueSize > 0}
        />
      </div>

      {/* Two-column grid - Independent heights */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
        <Card header={`Recent Activity (${data.recentEvents.length})`} className="flex flex-col">
          <div className="max-h-[250px] overflow-y-auto custom-scrollbar pr-2 -mr-2">
            <Timeline events={timelineEvents} />
          </div>
        </Card>

        <Card header="7-Day Sales">
          {data.chartData.length > 0 ? (
            <ResponsiveContainer width="100%" height={180}>
              <AreaChart data={data.chartData} margin={{ top: 8, right: 0, left: -20, bottom: 0 }}>
                <defs>
                  <linearGradient id="salesGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={colors.accent} stopOpacity={0.15} />
                    <stop offset="100%" stopColor={colors.accent} stopOpacity={0} />
                  </linearGradient>
                </defs>
                <XAxis dataKey="date" axisLine={false} tickLine={false} tick={{ fontSize: 10, fill: colors.muted }} />
                <YAxis axisLine={false} tickLine={false} tick={{ fontSize: 10, fill: colors.muted }} />
                <Tooltip contentStyle={{ borderRadius: 8, border: `1px solid ${colors.border}`, boxShadow: "0 4px 12px rgba(0,0,0,0.08)", fontSize: 12, background: colors.surface }} />
                <Area type="monotone" dataKey="sales" stroke={colors.accent} strokeWidth={2} fill="url(#salesGrad)" />
              </AreaChart>
            </ResponsiveContainer>
          ) : (
            <div className="text-center py-5 text-muted text-[13px]">No sales data yet</div>
          )}
        </Card>
      </div>
    </div>
  )
}