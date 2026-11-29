// Card — now using shadcn Card wrapper for backward compatibility
// New code can import directly from @/components/ui/card
import type { ReactNode } from "react"
import { Card as ShadcnCard, CardContent } from "@/components/ui/card"
import { cn } from "@/lib/utils"

interface CardProps {
  children: ReactNode
  header?: string
  meta?: ReactNode
  className?: string
  style?: React.CSSProperties
}

export default function Card({ children, header, meta, className, style }: CardProps) {
  return (
    <ShadcnCard className={cn(className)} style={style}>
      {header && (
        <div className="flex items-center justify-between gap-3 px-6 pt-5 pb-0">
          <h3 className="text-sm font-medium text-text tracking-normal m-0">
            {header}
          </h3>
          {meta !== undefined && (
            <div className="text-xs font-mono text-muted tabular-nums">
              {meta}
            </div>
          )}
        </div>
      )}
      <CardContent className={header ? "pt-4 pb-6 px-6" : "p-6"}>
        {children}
      </CardContent>
    </ShadcnCard>
  )
}