// Adjustments — record inventory corrections (add or remove)
import { useEffect, useState } from "react"
import { SlidersHorizontal, Plus, Minus } from "lucide-react"
import { getSelectableProducts, getSelectableVariantsByProduct } from "../engine/queries"
import { getStock } from "../engine/stock-engine"
import { recordAdjustment, stockIn } from "../engine/inventory-service"
import { onSyncPulled } from "../sync/sync-events"
import type { Product, Variant } from "../db/models"
import Card from "../ui/components/Card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { colors } from "../ui/tokens"

type Direction = "add" | "remove"

export default function Adjustments() {
  const [products, setProducts] = useState<Product[]>([])
  const [variants, setVariants] = useState<Variant[]>([])
  const [pId, setPId] = useState("")
  const [vId, setVId] = useState("")
  const [qty, setQty] = useState("")
  const [direction, setDirection] = useState<Direction>("add")
  const [note, setNote] = useState("")
  const [ref, setRef] = useState("")
  const [currentStock, setCurrentStock] = useState<number | null>(null)
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null)
  const [loading, setLoading] = useState(true)
  const [errors, setErrors] = useState<{ qty?: string; variant?: string }>({})

  useEffect(() => { getSelectableProducts().then((all) => { setProducts(all); setLoading(false) }) }, [])
  // Re-load whenever the sync engine pulls remote changes
  useEffect(() => onSyncPulled(() => { getSelectableProducts().then((all) => { setProducts(all); setLoading(false) }) }), [])

  function onProductChange(id: string) {
    setPId(id); setVId(""); setCurrentStock(null); setErrors({})
    if (id) { getSelectableVariantsByProduct(id).then(setVariants) } else setVariants([])
  }

  function onVariantChange(id: string) {
    setVId(id); setErrors({})
    if (id) { getStock(id).then(setCurrentStock) } else setCurrentStock(null)
  }

  function validate(): boolean {
    const errs: { qty?: string; variant?: string } = {}
    if (!vId) errs.variant = "Please select a variant"
    const q = parseInt(qty, 10)
    if (!qty || isNaN(q) || q <= 0) errs.qty = "Quantity must be greater than 0"
    setErrors(errs)
    return Object.keys(errs).length === 0
  }

  async function handleSubmit() {
    setMessage(null)
    if (!validate()) return
    const q = parseInt(qty, 10)
    try {
      // Two event types, one direction each — `getStock()` ADDS STOCK_IN and
      // SUBTRACTS ADJUSTMENT. Sending a negative ADJUSTMENT for "remove" is
      // rejected by the validators (quantity must be > 0) and silently dropped.
      if (direction === "add") {
        await stockIn(vId, q, note || undefined, ref || undefined)
      } else {
        await recordAdjustment(vId, q, note || undefined, ref || undefined)
      }
      setMessage({
        type: "success",
        text: `✅ ${direction === "add" ? "+" : "−"}${q} units ${direction === "add" ? "added to" : "removed from"} stock.`,
      })
      const updated = await getStock(vId)
      setCurrentStock(updated)
      setQty(""); setNote(""); setRef(""); setPId(""); setVId(""); setVariants([]); setErrors({})
    } catch (err) {
      setMessage({ type: "error", text: `❌ ${err instanceof Error ? err.message : "Unknown error"}` })
    }
  }

  function onQtyChange(value: string) {
    setQty(value)
    if (errors.qty) setErrors((prev) => ({ ...prev, qty: undefined }))
  }

  const qNum = parseInt(qty, 10)
  const hasValidQty = qty && !isNaN(qNum) && qNum > 0
  const delta = direction === "add" ? qNum : -qNum
  const projected = currentStock !== null && hasValidQty ? currentStock + delta : null
  const wouldGoNegative = direction === "remove" && currentStock !== null && hasValidQty && qNum > currentStock

  if (loading) {
    return (
      <div>
        <Skeleton className="h-6 w-[20%] mb-1" />
        <Skeleton className="h-3 w-[40%]" />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-6">
          <Skeleton className="h-[320px] rounded-xxl" />
          <Skeleton className="h-[180px] rounded-xxl" />
        </div>
      </div>
    )
  }

  return (
    <div>
      <h2 className="text-xl font-semibold text-text tracking-tight m-0">Adjustments</h2>
      <p className="mt-1 text-[13px] text-muted mb-6">Record inventory corrections</p>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
        <Card className="!p-0">
          <div className="p-4 space-y-3">
            <div className="mb-3">
              <Label>Product</Label>
              <select value={pId} onChange={(e) => onProductChange(e.target.value)} className="flex h-9 w-full rounded-md border border-border bg-surface px-3 py-1 text-sm text-text shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent">
                <option value="">Select product</option>
                {products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>

            {pId && (
              <div className="mb-3">
                <Label>Variant</Label>
                <select value={vId} onChange={(e) => onVariantChange(e.target.value)} className={`flex h-9 w-full rounded-md border bg-surface px-3 py-1 text-sm text-text shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${errors.variant ? "border-error" : "border-border"}`}>
                  <option value="">Select variant</option>
                  {variants.map((v) => <option key={v.id} value={v.id}>{v.size ?? "N/A"} / {v.color ?? "N/A"} ({v.sku ?? "no SKU"})</option>)}
                </select>
                {errors.variant && <div className="text-xs text-error mt-1">{errors.variant}</div>}
                {currentStock !== null && <div className="text-xs text-muted mt-1">Current: <strong className="text-text">{currentStock}</strong> units</div>}
              </div>
            )}

            {vId && (
              <>
                <div className="mb-3">
                  <Label>Direction</Label>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setDirection("add")}
                      className={`flex-1 flex items-center justify-center gap-1.5 h-9 rounded-md text-sm font-medium transition-all ${
                        direction === "add"
                          ? "bg-success text-white shadow-sm border border-success"
                          : "border border-border bg-surface text-text hover:bg-black/[0.02]"
                      }`}
                    >
                      <Plus size={14} /> Add
                    </button>
                    <button
                      type="button"
                      onClick={() => setDirection("remove")}
                      className={`flex-1 flex items-center justify-center gap-1.5 h-9 rounded-md text-sm font-medium transition-all ${
                        direction === "remove"
                          ? "bg-error text-white shadow-sm border border-error"
                          : "border border-border bg-surface text-text hover:bg-black/[0.02]"
                      }`}
                    >
                      <Minus size={14} /> Remove
                    </button>
                  </div>
                </div>
                <div className="mb-3">
                  <Label>Quantity</Label>
                  <Input type="number" min="1" value={qty} onChange={(e) => onQtyChange(e.target.value)} className={errors.qty ? "border-error" : ""} />
                  {errors.qty && <div className="text-xs text-error mt-1">{errors.qty}</div>}
                </div>
                {wouldGoNegative && (
                  <div className="mb-3 p-2 rounded-md bg-error/10 text-error text-xs flex gap-1.5 items-start">
                    <span>Removing {qNum} will make stock negative. Adjustment will still be recorded.</span>
                  </div>
                )}
                <div className="mb-3">
                  <Label>Reference (optional)</Label>
                  <Input value={ref} onChange={(e) => setRef(e.target.value)} placeholder="ADJ-001" maxLength={100} />
                </div>
                <div className="mb-3">
                  <Label>Note (optional)</Label>
                  <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Cycle count correction" maxLength={500} />
                </div>
                <Button variant="outline" className="w-full border-accent text-accent hover:bg-accent/5" onClick={handleSubmit} disabled={!hasValidQty}>
                  <SlidersHorizontal size={14} /> Confirm Adjustment
                </Button>
              </>
            )}
          </div>
        </Card>

        <div>
          {vId && pId && currentStock !== null && projected !== null ? (
            <Card header="Preview">
              <div className="flex items-center gap-1.5 mb-2">
                <SlidersHorizontal size={18} color={colors.accent} />
                <span className="font-bold text-[15px]" style={{ color: direction === "add" ? colors.success : colors.error }}>
                  {direction === "add" ? "+" : ""}{delta} {direction === "add" ? "STOCK_IN" : "ADJUSTMENT"}
                </span>
              </div>
              <div className="text-[13px] text-muted mb-2">
                {products.find((p) => p.id === pId)?.name}
                &nbsp;— {variants.find((v) => v.id === vId)?.size ?? "N/A"} / {variants.find((v) => v.id === vId)?.color ?? "N/A"}
              </div>
              <div className="flex justify-between p-2 bg-bg rounded-sm text-[13px] border border-border">
                <span className="text-muted">{currentStock} →</span>
                <span className="font-bold" style={{ color: direction === "add" ? colors.success : colors.error }}>{projected} units</span>
              </div>
              {projected < 0 && <div className="text-[11px] text-muted mt-1.5">Negative stock allowed (event-driven system)</div>}
            </Card>
          ) : (
            <Card><div className="text-center py-3 text-muted text-[13px]">Select a product and variant</div></Card>
          )}
          {message && (
            <div className={`mt-3 px-3.5 py-2 rounded-md text-[13px] ${message.type === "success" ? "bg-success/10 text-success" : "bg-error/10 text-error"}`}>
              {message.text}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}