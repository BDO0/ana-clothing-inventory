import { useCallback, useEffect, useState } from "react"
import { Menu, LogOut, RefreshCw } from "lucide-react"
import { cn } from "@/lib/utils"
import { getSyncMetrics } from "../../sync/sync-monitor"
import { retryAllFailedItems, requeueOrphanedRecords } from "../../sync/sync-recovery"
import { syncEngine } from "../../sync/sync-engine"
import { supabase, isAuthEnabled } from "../../auth/auth-service"

function formatSyncError(raw: string): string {
  const cleaned = raw.replace(/^\s*\|\s*/, "").trim()
  const jsonStart = cleaned.indexOf("{")
  if (jsonStart !== -1) {
    try {
      const parsed = JSON.parse(cleaned.slice(jsonStart)) as {
        code?: string
        details?: string
        message?: string
      }
      const summary = parsed.details || parsed.message
      if (summary) {
        return parsed.code ? `Error ${parsed.code}: ${summary}` : summary
      }
    } catch {
      // Fall through to cleaned raw string
    }
  }
  return cleaned
}

type SyncState = "synced" | "syncing" | "offline" | "unconfigured" | "error" | "unknown"

/** Stamped by vite.config.ts — lets support tell builds apart at a glance. */
const BUILD_ID = (import.meta.env.VITE_BUILD_ID as string | undefined) ?? "dev"

interface TopbarProps {
  title: string
  onMenuClick?: () => void
}

const dotColors: Record<SyncState, string> = {
  synced: "bg-success",
  syncing: "bg-accent",
  offline: "bg-error",
  unconfigured: "bg-muted",
  error: "bg-error",
  unknown: "bg-muted",
}

const syncLabels: Record<SyncState, string> = {
  synced: "Synced",
  syncing: "Syncing",
  offline: "Offline",
  unconfigured: "Local only",
  error: "Sync error",
  unknown: "Checking",
}

async function readSyncStatus(): Promise<{ syncState: SyncState; errorMsg: string }> {
  try {
    const metrics = await getSyncMetrics()

    // Also check if there's an actual error we can display
    const { db } = await import("../../db/database")
    const stuck = await db.sync_queue.where("status").anyOf("PENDING", "FAILED").toArray()
    const retried = stuck.filter((i) => (i.retries ?? 0) > 0)

    if (!metrics.isOnline) {
      return { syncState: "offline", errorMsg: "" }
    } else if (!metrics.isConfigured) {
      return { syncState: "unconfigured", errorMsg: "" }
    } else if (retried.length > 0) {
      const msg = retried[0].error_msg || `Failing to sync ${retried[0].type}`
      return { syncState: "error", errorMsg: msg }
    } else if (metrics.lastPullError) {
      return { syncState: "error", errorMsg: `Pull failed: ${metrics.lastPullError}` }
    } else if (metrics.retryQueueSize > 0) {
      return { syncState: "syncing", errorMsg: "" }
    } else {
      return { syncState: "synced", errorMsg: "" }
    }
  } catch {
    return { syncState: "unknown", errorMsg: "" }
  }
}

export default function Topbar({ title, onMenuClick }: TopbarProps) {
  const [syncState, setSyncState] = useState<SyncState>("unknown")
  const [errorMsg, setErrorMsg] = useState<string>("")
  const [retrying, setRetrying] = useState(false)

  const applyStatus = useCallback((next: { syncState: SyncState; errorMsg: string }) => {
    setSyncState(next.syncState)
    setErrorMsg(next.errorMsg)
  }, [])

  useEffect(() => {
    let cancelled = false
    const refresh = () => {
      void readSyncStatus().then((next) => {
        if (!cancelled) applyStatus(next)
      })
    }
    refresh()
    const interval = setInterval(refresh, 5000)
    return () => {
      cancelled = true
      clearInterval(interval)
    }
  }, [applyStatus])

  async function handleRetry() {
    if (retrying) return
    setRetrying(true)
    try {
      await retryAllFailedItems()
      await requeueOrphanedRecords()
      await syncEngine.triggerImmediateSync()
    } catch {
      // The status bar keeps showing the failure; nothing useful to add here.
    } finally {
      applyStatus(await readSyncStatus())
      setRetrying(false)
    }
  }

  function handleLogout() {
    if (supabase) {
      supabase.auth.signOut()
    }
  }

  return (
    <header
      className={cn(
        "sticky top-0 z-50 flex items-center justify-between px-6 md:px-8 h-14",
        "bg-bg border-b border-border"
      )}
    >
      <div className="flex items-center gap-3 min-w-0">
        {onMenuClick && (
          <button
            type="button"
            onClick={onMenuClick}
            className="hidden max-md:flex items-center justify-center w-8 h-8 rounded-lg text-muted hover:text-text hover:bg-text/[0.04] transition-colors duration-150"
            aria-label="Open menu"
          >
            <Menu size={18} strokeWidth={1.5} />
          </button>
        )}
        <span className="text-sm font-medium text-text truncate">
          {title}
        </span>
      </div>

      <div className="flex items-center gap-4">
        {syncState === "error" ? (
          <div className="flex items-center gap-2 text-xs text-error pl-2.5 pr-1.5 py-1 rounded-lg border border-error/20 bg-error/[0.06] max-w-[360px]">
            <span className="w-1.5 h-1.5 rounded-full inline-block shrink-0 bg-error" />
            <span className="truncate" title={errorMsg}>
              {formatSyncError(errorMsg)}
            </span>
            <button
              type="button"
              onClick={handleRetry}
              disabled={retrying}
              title="Re-queue failed changes and sync now"
              className="ml-1 flex items-center gap-1 shrink-0 rounded-md bg-error/10 hover:bg-error/20 px-2 py-0.5 font-medium disabled:opacity-60 transition-colors duration-150"
            >
              <RefreshCw size={12} strokeWidth={1.5} className={retrying ? "animate-spin" : ""} />
              {retrying ? "Retrying" : "Retry"}
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2 text-xs text-muted">
            <span className={cn("w-1.5 h-1.5 rounded-full inline-block shrink-0", dotColors[syncState])} />
            <span>{syncLabels[syncState]}</span>
          </div>
        )}

        {isAuthEnabled() && (
          <button
            type="button"
            onClick={handleLogout}
            className="flex items-center justify-center w-8 h-8 rounded-lg text-muted hover:text-error hover:bg-error/10 transition-colors duration-150"
            title="Sign out"
            aria-label="Sign out"
          >
            <LogOut size={16} strokeWidth={1.5} />
          </button>
        )}

        {/* Avatar */}
        <div
          className="w-8 h-8 rounded-full bg-accent text-white flex items-center justify-center text-xs font-medium select-none"
          title={`Build ${BUILD_ID}`}
        >
          A
        </div>
      </div>
    </header>
  )
}
