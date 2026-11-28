import { useEffect, useState } from "react"
import { Menu, LogOut, RefreshCw } from "lucide-react"
import { cn } from "@/lib/utils"
import { getSyncMetrics } from "../../sync/sync-monitor"
import { retryAllFailedItems, requeueOrphanedEvents } from "../../sync/sync-recovery"
import { syncEngine } from "../../sync/sync-engine"
import { supabase, isAuthEnabled } from "../../auth/auth-service"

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


export default function Topbar({ title, onMenuClick }: TopbarProps) {
  const [syncState, setSyncState] = useState<SyncState>("unknown")
  const [errorMsg, setErrorMsg] = useState<string>("")
  const [retrying, setRetrying] = useState(false)

  useEffect(() => {
    async function check() {
      try {
        const metrics = await getSyncMetrics()
        
        // Also check if there's an actual error we can display
        const { db } = await import("../../db/database")
        const stuck = await db.sync_queue.where("status").anyOf("PENDING", "FAILED").toArray()
        const retried = stuck.filter(i => (i.retries ?? 0) > 0)
        
        if (!metrics.isOnline) {
          setSyncState("offline")
          setErrorMsg("")
        }
        else if (!metrics.isConfigured) {
          setSyncState("unconfigured")
          setErrorMsg("")
        }
        else if (retried.length > 0) {
          setSyncState("error")
          // If we attached an error_msg in markFailed, show it. Otherwise show generic.
          const msg = retried[0].error_msg || `Failing to sync ${retried[0].type}`
          setErrorMsg(msg)
        }
        // Incoming changes can fail while the outbound queue is empty, which
        // used to display a cheerful "Synced" while the device received nothing.
        else if (metrics.lastPullError) {
          setSyncState("error")
          setErrorMsg(`Pull failed: ${metrics.lastPullError}`)
        }
        else if (metrics.retryQueueSize > 0) {
          setSyncState("syncing")
          setErrorMsg("")
        }
        else {
          setSyncState("synced")
          setErrorMsg("")
        }
      } catch {
        setSyncState("unknown")
        setErrorMsg("")
      }
    }
    check()
    const interval = setInterval(check, 5000)
    return () => clearInterval(interval)
  }, [])

  /**
   * Re-queue every FAILED item and push immediately. Until now a failed write
   * was invisible and unrecoverable from the UI: the queue only retried items
   * that were already 10 minutes old, and nothing told the user it was stuck.
   *
   * Also re-queues local events that lost their queue row, which would
   * otherwise never leave this device.
   */
  async function handleRetry() {
    if (retrying) return
    setRetrying(true)
    try {
      await retryAllFailedItems()
      await requeueOrphanedEvents()
      await syncEngine.triggerImmediateSync()
    } catch {
      // The chip keeps showing the failure; nothing useful to add here.
    } finally {
      setRetrying(false)
    }
  }

  function handleLogout() {
    if (supabase) {
      supabase.auth.signOut()
    }
  }

  return (
    <header className={cn(
      "sticky top-0 z-50 flex items-center justify-between px-6 min-h-[48px]",
      "bg-bg/85 backdrop-blur-[16px] border-b border-border"
    )}>
      <div className="flex items-center gap-3">
        {onMenuClick && (
          <button
            onClick={onMenuClick}
            className="hidden max-md:flex bg-none border-none cursor-pointer text-text p-1.5 rounded-md"
            aria-label="Open menu"
          >
            <Menu size={20} />
          </button>
        )}
        <h1 className="m-0 text-md font-semibold text-text tracking-tight">
          {title}
        </h1>
      </div>

      <div className="flex items-center gap-4">
        {syncState === "error" ? (
          <div className="flex items-center gap-1.5 text-xs text-error pl-2.5 pr-1 py-1 rounded-full bg-error/10 font-medium max-w-[360px]">
            <span className="w-1.5 h-1.5 rounded-full inline-block flex-shrink-0 bg-error animate-pulse" />
            <span className="truncate" title={errorMsg}>{errorMsg}</span>
            <button
              onClick={handleRetry}
              disabled={retrying}
              title="Re-queue failed changes and sync now"
              className="ml-1 flex items-center gap-1 flex-shrink-0 rounded-full bg-error/15 hover:bg-error/25 px-2 py-0.5 font-semibold disabled:opacity-60 transition-colors"
            >
              <RefreshCw size={10} className={retrying ? "animate-spin" : ""} />
              {retrying ? "Retrying" : "Retry"}
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-1.5 text-xs text-muted px-2.5 py-1 rounded-full bg-black/3">
            <span className={cn("w-1.5 h-1.5 rounded-full inline-block flex-shrink-0", dotColors[syncState])} />
            {syncState === "syncing" ? "Syncing..." : (syncState === "synced" ? "Synced" : syncState)}
          </div>
        )}
        
        {isAuthEnabled() && (
          <button 
            onClick={handleLogout}
            className="flex items-center justify-center w-7 h-7 rounded-full bg-error/10 text-error hover:bg-error/20 transition-colors"
            title="Sign Out"
          >
            <LogOut size={12} strokeWidth={2.5} />
          </button>
        )}

        {/* Avatar */}
        <div
          className="w-[30px] h-[30px] rounded-full bg-accent text-white flex items-center justify-center text-xs font-bold tracking-wider"
          title={`Build ${BUILD_ID}`}
        >
          A
        </div>
      </div>
    </header>
  )
}