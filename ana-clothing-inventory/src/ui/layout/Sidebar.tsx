// Sidebar — grouped navigation on ANA's maroon surface with Phosphor icon hierarchy
import { NavLink } from "react-router-dom"
import { cn } from "@/lib/utils"
import {
  SquaresFour,
  CoatHanger,
  TrayArrowDown,
  ShoppingBag,
  ArrowUUpLeft,
  SlidersHorizontal,
  Notebook,
  ChartLineUp,
  FileText,
  ClockCounterClockwise,
  type Icon as PhosphorIcon,
} from "@phosphor-icons/react"

interface SidebarProps {
  open: boolean
  onClose: () => void
}

interface NavItem {
  to: string
  icon: PhosphorIcon
  label: string
}

const sections: { label: string; links: NavItem[] }[] = [
  {
    label: "Core",
    links: [
      { to: "/", icon: SquaresFour, label: "Dashboard" },
      { to: "/products", icon: CoatHanger, label: "Products" },
    ],
  },
  {
    label: "Transactions",
    links: [
      { to: "/stock-in", icon: TrayArrowDown, label: "Stock in" },
      { to: "/sales", icon: ShoppingBag, label: "Sales" },
      { to: "/returns", icon: ArrowUUpLeft, label: "Returns" },
      { to: "/adjustments", icon: SlidersHorizontal, label: "Adjustments" },
    ],
  },
  {
    label: "Analysis",
    links: [
      { to: "/ledger", icon: Notebook, label: "Ledger" },
      { to: "/analytics", icon: ChartLineUp, label: "Analytics" },
      { to: "/reports", icon: FileText, label: "Reports" },
      { to: "/history", icon: ClockCounterClockwise, label: "History" },
    ],
  },
]

export default function Sidebar({ open, onClose }: SidebarProps) {
  return (
    <>
      {/* Desktop sidebar */}
      <aside
        className={cn(
          "w-60 shrink-0 flex flex-col bg-sidebar-bg min-h-screen",
          "hidden md:flex"
        )}
      >
        <SidebarContent onClose={onClose} />
      </aside>

      {/* Mobile sidebar drawer */}
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-[100] w-60 shrink-0 flex flex-col bg-sidebar-bg transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]",
          "md:hidden",
          open ? "translate-x-0" : "-translate-x-full"
        )}
      >
        <SidebarContent onClose={onClose} />
      </aside>
    </>
  )
}

function SidebarContent({ onClose }: { onClose: () => void }) {
  return (
    <>
      {/* Brand */}
      <div className="w-full flex justify-center px-3 py-2">
        <img
          src="/sidebar-logo.png"
          alt="ANA Inventory"
          className="w-full h-auto object-cover"
        />
      </div>

      {/* Hairline divider */}
      <div className="mx-4 mb-2 h-px bg-white/10" />

      {/* Navigation */}
      <nav className="flex-1 px-4 py-2 space-y-6 overflow-y-auto">
        {sections.map((section) => (
          <div key={section.label} className="space-y-2">
            {/* Section label — 24px above (via space-y-6), 8px below */}
            <div className="px-3 text-xs font-normal text-[#FFFDF9]/55 select-none">
              {section.label}
            </div>

            {/* Section links — 36px rows, 4px gap */}
            <div className="space-y-1">
              {section.links.map(({ to, icon: Icon, label }) => (
                <NavLink
                  key={to}
                  to={to}
                  end={to === "/"}
                  onClick={onClose}
                  className={({ isActive }) =>
                    cn(
                      "flex items-center gap-3 h-9 px-3 text-sm rounded-lg select-none transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40",
                      isActive
                        ? "bg-surface text-accent font-medium"
                        : "text-[#FFFDF9]/75 font-normal hover:text-[#FFFDF9] hover:bg-white/[0.08]"
                    )
                  }
                >
                  {({ isActive }) => (
                    <>
                      <Icon
                        size={20}
                        weight={isActive ? "duotone" : "regular"}
                        className="shrink-0"
                      />
                      <span className="truncate">{label}</span>
                    </>
                  )}
                </NavLink>
              ))}
            </div>
          </div>
        ))}
      </nav>

      {/* Footer */}
      <div className="px-7 py-4 text-[#FFFDF9]/45 font-mono text-xs border-t border-white/10 select-none">
        Version 0.3.0
      </div>
    </>
  )
}
