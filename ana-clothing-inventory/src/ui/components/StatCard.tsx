// StatCard — compact KPI metric card with tabular figures and optional interactive lens mode
import type { Icon as PhosphorIcon } from "@phosphor-icons/react"
import { cn } from "@/lib/utils"

interface StatCardProps {
  label: string
  value: string | number
  accent?: "accent" | "success" | "error" | "warning" | "muted"
  warn?: boolean
  icon?: PhosphorIcon
  description?: string
  className?: string
  /** When present the card becomes a button (e.g. a filter lens on the Ledger). */
  onClick?: () => void
  /** Renders the card as the active lens (ignored without `onClick`). */
  active?: boolean
  /** Tooltip explaining what clicking does. */
  hint?: string
}

const warnDotClass: Record<NonNullable<StatCardProps["accent"]>, string> = {
  accent: "bg-accent",
  success: "bg-success",
  error: "bg-error",
  warning: "bg-warning",
  muted: "bg-muted",
}

export default function StatCard({
  label,
  value,
  accent = "accent",
  warn = false,
  icon: Icon,
  description,
  className,
  onClick,
  active = false,
  hint,
}: StatCardProps) {
  const formattedValue = typeof value === "number" ? value.toLocaleString() : value
  const valueTone = warn
    ? accent === "warning"
      ? "text-warning"
      : "text-error"
    : "text-text"

  const content = (
    <div className="flex flex-col justify-between gap-3 h-full">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {warn && (
            <span
              className={cn(
                "w-1.5 h-1.5 rounded-full shrink-0",
                warnDotClass[accent === "warning" ? "warning" : "error"]
              )}
              aria-hidden="true"
            />
          )}
          <span className="text-[13px] leading-5 font-normal text-muted truncate">
            {label}
          </span>
        </div>
        {Icon && (
          <Icon
            size={18}
            weight={active ? "duotone" : "regular"}
            className={cn("shrink-0", active ? "text-accent" : "text-muted")}
          />
        )}
      </div>

      <div className="space-y-1.5">
        <div
          className={cn(
            "text-[28px] leading-none font-medium tabular-nums tracking-[-0.015em]",
            valueTone
          )}
        >
          {formattedValue}
        </div>
        {description && (
          <div className="text-xs leading-4 text-muted truncate">
            {description}
          </div>
        )}
      </div>
    </div>
  )

  const shell = cn(
    "bg-surface border border-border rounded-xl p-5 shadow-[0_1px_2px_rgba(0,0,0,0.04)]",
    active && "border-accent ring-1 ring-accent/25",
    className
  )

  // Interactive variant (the Ledger's filter lenses). Cards without `onClick`
  // render as a static div with no hover lift.
  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-pressed={active}
        title={hint}
        className={cn(
          shell,
          "w-full cursor-pointer text-left transition-[border-color,background-color,transform] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] hover:border-text/20 active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        )}
      >
        {content}
      </button>
    )
  }

  return <div className={shell}>{content}</div>
}
