// Timeline — compact event ledger with semantic dots and tabular timestamps
import { cn } from "@/lib/utils"

export interface TimelineEvent {
  id: string
  type: string
  quantity: number
  label: string
  timestamp: number
  /** Optional drill-through (e.g. open this event's variant in History). */
  onSelect?: () => void
}

interface TimelineProps {
  events: TimelineEvent[]
  className?: string
}

const eventColors: Record<string, string> = {
  STOCK_IN: "bg-event-stock-in",
  SALE: "bg-event-sale",
  RETURN: "bg-event-return",
  ADJUSTMENT: "bg-event-adjustment",
}

const eventLabels: Record<string, string> = {
  STOCK_IN: "Stock in",
  SALE: "Sale",
  RETURN: "Return",
  ADJUSTMENT: "Adjustment",
}

function formatEventTime(timestamp: number): string {
  const date = new Date(timestamp)
  const monthDay = date.toLocaleDateString("en", { month: "short", day: "numeric" })
  const time = date.toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit", hour12: false })
  return `${monthDay}, ${time}`
}

export default function Timeline({ events, className }: TimelineProps) {
  if (events.length === 0) {
    return (
      <div className="text-center py-8 text-muted text-[13px]">
        No recent movements
      </div>
    )
  }

  return (
    <div className={cn("flex flex-col", className)}>
      {events.map((event, index) => {
        const clickable = typeof event.onSelect === "function"
        const isLast = index === events.length - 1
        return (
          <div
            key={event.id}
            onClick={event.onSelect}
            role={clickable ? "button" : undefined}
            tabIndex={clickable ? 0 : undefined}
            title={clickable ? "Open this movement in History" : undefined}
            onKeyDown={
              clickable
                ? (keyboardEvent) => {
                    if (keyboardEvent.key === "Enter" || keyboardEvent.key === " ") {
                      keyboardEvent.preventDefault()
                      event.onSelect?.()
                    }
                  }
                : undefined
            }
            className={cn(
              "flex gap-3 px-2 -mx-2 rounded-lg",
              clickable &&
                "cursor-pointer transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] hover:bg-text/[0.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            )}
          >
            {/* Status dot and connector column */}
            <div className="flex flex-col items-center pt-3 shrink-0 w-3">
              <div
                className={cn(
                  "w-2 h-2 rounded-full shrink-0",
                  eventColors[event.type] || "bg-muted/50"
                )}
              />
              {!isLast && <div className="w-px flex-1 bg-border mt-1.5 min-h-[20px]" />}
            </div>

            {/* Event details */}
            <div className={cn("flex-1 min-w-0 py-2", !isLast && "border-b border-border/60")}>
              <div className="flex items-baseline justify-between gap-2">
                <div className="flex items-baseline gap-2 min-w-0">
                  <span className="text-[13px] font-medium text-text">
                    {eventLabels[event.type] || event.type}
                  </span>
                  <span className="font-mono text-xs font-medium text-text tabular-nums">
                    ×{event.quantity.toLocaleString()}
                  </span>
                </div>
                <span className="font-mono text-[11px] text-muted tabular-nums shrink-0">
                  {formatEventTime(event.timestamp)}
                </span>
              </div>
              <div className="text-xs text-muted truncate mt-0.5">
                {event.label}
              </div>
            </div>
          </div>
        )
      })}
    </div>
  )
}
