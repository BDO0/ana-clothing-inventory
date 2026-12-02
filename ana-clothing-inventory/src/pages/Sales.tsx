// Sales — record outgoing garment sales with stock warnings and live ledger preview
import { useEffect, useState } from "react"
import { AlertCircle, AlertTriangle, Check, ScanLine, ShoppingCart } from "lucide-react"
import { getActiveProductsAlphabetical, getVariantsByProduct, getAllVariants } from "../engine/queries"
import { getStock } from "../engine/stock-engine"
import { recordSale } from "../engine/inventory-service"
import { onSyncPulled } from "../sync/sync-events"
import type { Product, Variant } from "../db/models"
import Card from "../ui/components/Card"
import BarcodeScanner from "../ui/components/BarcodeScanner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

const selectClassName =
  "flex h-9 w-full rounded-md border border-border bg-surface px-3 py-1 text-sm text-text shadow-[0_1px_2px_rgba(0,0,0,0.03)] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"

export default function Sales() {
  const [products, setProducts] = useState<Product[]>([])
  const [variants, setVariants] = useState<Variant[]>([])
  const [pId, setPId] = useState("")
  const [vId, setVId] = useState("")
  const [qty, setQty] = useState("")
  const [note, setNote] = useState("")
  const [overrideDate, setOverrideDate] = useState("")
  const [currentStock, setCurrentStock] = useState<number | null>(null)
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null)
  const [loading, setLoading] = useState(true)
  const [errors, setErrors] = useState<{ qty?: string; variant?: string }>({})
  const [showScanner, setShowScanner] = useState(false)
  const [allVariants, setAllVariants] = useState<Variant[]>([])

  useEffect(() => {
    getAllVariants().then(setAllVariants)
  }, [])

  useEffect(() => {
    getActiveProductsAlphabetical().then((all) => {
      setProducts(all)
      setLoading(false)
    })
  }, [])

  // Re-load product list whenever the sync engine pulls remote changes
  useEffect(
    () =>
      onSyncPulled(() => {
        getActiveProductsAlphabetical().then((all) => {
          setProducts(all)
          setLoading(false)
        })
        getAllVariants().then(setAllVariants)
      }),
    []
  )

  function onProductChange(id: string) {
    setPId(id)
    setVId("")
    setCurrentStock(null)
    setErrors({})
    if (id) {
      getVariantsByProduct(id).then(setVariants)
    } else {
      setVariants([])
    }
  }

  function onVariantChange(id: string) {
    setVId(id)
    setErrors({})
    if (id) {
      getStock(id).then(setCurrentStock)
    } else {
      setCurrentStock(null)
    }
  }

  function validate(): boolean {
    const errs: { qty?: string; variant?: string } = {}
    if (!vId) errs.variant = "Select a variant"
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
      let created_at: number | undefined = undefined
      if (overrideDate) {
        const d = new Date(overrideDate)
        if (!isNaN(d.getTime())) {
          created_at = d.getTime()
        }
      }
      await recordSale(vId, q, note || undefined, undefined, created_at)
      setMessage({
        type: "success",
        text: `Sale of ${q.toLocaleString()} ${q === 1 ? "unit" : "units"} recorded`,
      })
      const updated = await getStock(vId)
      setCurrentStock(updated)
      setQty("")
      setNote("")
      setOverrideDate("")
      setPId("")
      setVId("")
      setVariants([])
      setErrors({})
    } catch (err) {
      setMessage({
        type: "error",
        text: err instanceof Error ? err.message : "Failed to record sale",
      })
    }
  }

  function onQtyChange(value: string) {
    setQty(value)
    if (errors.qty) setErrors((prev) => ({ ...prev, qty: undefined }))
  }

  async function handleBarcodeScan(code: string) {
    setShowScanner(false)
    const matched = allVariants.find((v) => v.sku === code || v.barcode === code)
    if (!matched) {
      setMessage({ type: "error", text: `No variant found for barcode ${code}` })
      return
    }
    const activeProduct = products.find((p) => p.id === matched.product_id)
    if (!activeProduct) {
      setMessage({
        type: "error",
        text: `Barcode ${code} belongs to a phased-out product — restore it on Products to use it`,
      })
      return
    }
    const variantList = await getVariantsByProduct(matched.product_id)
    setVariants(variantList)
    setPId(matched.product_id)
    setVId(matched.id)
    setErrors({})
    const stock = await getStock(matched.id)
    setCurrentStock(stock)
  }

  const qNum = parseInt(qty, 10)
  const hasValidQty = Boolean(qty && !isNaN(qNum) && qNum > 0)
  const wouldGoNegative = currentStock !== null && hasValidQty && qNum > currentStock
  const projected = currentStock !== null && hasValidQty ? currentStock - qNum : null
  const isLowStock = currentStock !== null && currentStock <= 5
  const selectedProduct = products.find((p) => p.id === pId)
  const selectedVariant = variants.find((v) => v.id === vId)

  if (loading) {
    return (
      <div className="space-y-8">
        <div className="space-y-2">
          <Skeleton className="h-8 w-28 rounded-lg" />
          <Skeleton className="h-4 w-40 rounded-md" />
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <Skeleton className="lg:col-span-7 h-72 rounded-xl" />
          <Skeleton className="lg:col-span-5 h-44 rounded-xl" />
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-8">
      <header className="space-y-1">
        <h1 className="text-[28px] leading-[1.15] font-medium tracking-[-0.015em] text-text m-0">
          Sales
        </h1>
        <p className="text-[13px] text-muted m-0">Record a sale</p>
      </header>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <Card className="lg:col-span-7">
          <div className="space-y-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="sales-product" className="text-[13px] font-medium text-text">
                  Product
                </Label>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs text-muted hover:text-text gap-1.5"
                  onClick={() => setShowScanner(true)}
                >
                  <ScanLine size={14} strokeWidth={1.5} />
                  Scan SKU
                </Button>
              </div>
              <select
                id="sales-product"
                value={pId}
                onChange={(e) => onProductChange(e.target.value)}
                className={selectClassName}
              >
                <option value="">Select product</option>
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            {pId && (
              <div className="space-y-1.5">
                <Label htmlFor="sales-variant" className="text-[13px] font-medium text-text">
                  Variant
                </Label>
                <select
                  id="sales-variant"
                  value={vId}
                  onChange={(e) => onVariantChange(e.target.value)}
                  className={cn(selectClassName, errors.variant && "border-error")}
                >
                  <option value="">Select variant</option>
                  {variants.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.size ?? "N/A"} / {v.color ?? "N/A"} ({v.sku ?? "No SKU"})
                    </option>
                  ))}
                </select>
                {errors.variant && (
                  <p className="text-xs text-error m-0">{errors.variant}</p>
                )}
                {currentStock !== null && (
                  <p className="flex items-center gap-2 text-xs text-muted m-0">
                    <span>
                      Current:{" "}
                      <span
                        className={cn(
                          "font-mono font-medium tabular-nums",
                          isLowStock ? "text-error" : "text-text"
                        )}
                      >
                        {currentStock.toLocaleString()}
                      </span>{" "}
                      {currentStock === 1 ? "unit" : "units"}
                    </span>
                    {isLowStock && (
                      <span className="inline-flex items-center gap-1.5 text-error">
                        <span className="w-1.5 h-1.5 rounded-full bg-error shrink-0" />
                        Low stock
                      </span>
                    )}
                  </p>
                )}
              </div>
            )}

            {vId && (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="sales-qty" className="text-[13px] font-medium text-text">
                    Quantity
                  </Label>
                  <Input
                    id="sales-qty"
                    type="number"
                    min="1"
                    value={qty}
                    onChange={(e) => onQtyChange(e.target.value)}
                    placeholder="0"
                    className={cn("font-mono tabular-nums", errors.qty && "border-error")}
                  />
                  {errors.qty && <p className="text-xs text-error m-0">{errors.qty}</p>}
                </div>

                {wouldGoNegative && (
                  <div className="flex items-start gap-2.5 px-3 py-2.5 rounded-lg border border-error/25 bg-error/[0.06] text-error text-xs">
                    <AlertTriangle size={15} strokeWidth={1.5} className="shrink-0 mt-0.5" />
                    <span>
                      Selling {qNum.toLocaleString()} exceeds current stock (
                      {currentStock.toLocaleString()}) — stock will go negative when recorded
                    </span>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="sales-note" className="text-[13px] font-medium text-text">
                      Note (optional)
                    </Label>
                    <Input
                      id="sales-note"
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      placeholder="Walk-in sale"
                      maxLength={500}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="sales-date" className="text-[13px] font-medium text-text">
                      Backdate (optional)
                    </Label>
                    <Input
                      id="sales-date"
                      type="date"
                      value={overrideDate}
                      onChange={(e) => setOverrideDate(e.target.value)}
                      className="font-mono text-sm"
                      max={new Date().toISOString().split("T")[0]}
                    />
                    <p className="text-xs text-muted m-0">
                      Leave empty to record as today
                    </p>
                  </div>
                </div>

                <div className="pt-2">
                  <Button
                    type="button"
                    variant={wouldGoNegative ? "destructive" : "default"}
                    className="w-full"
                    onClick={handleSubmit}
                    disabled={!hasValidQty}
                  >
                    <ShoppingCart size={16} strokeWidth={1.5} />
                    {wouldGoNegative ? "Record sale (overstock)" : "Confirm Sale"}
                  </Button>
                </div>
              </>
            )}
          </div>
        </Card>

        <div className="lg:col-span-5 space-y-4">
          {vId && pId && currentStock !== null && projected !== null ? (
            <Card header="Preview" meta="Sale">
              <div className="space-y-4">
                <div className="flex items-baseline gap-2">
                  <span className="text-[28px] leading-none font-medium tabular-nums tracking-[-0.015em] text-error">
                    -{qNum.toLocaleString()}
                  </span>
                  <span className="text-[13px] text-muted">
                    {qNum === 1 ? "unit sold" : "units sold"}
                  </span>
                </div>

                <div className="space-y-0.5">
                  <div className="text-sm font-medium text-text">
                    {selectedProduct?.name}
                  </div>
                  <div className="text-xs text-muted">
                    {selectedVariant?.size ?? "N/A"} / {selectedVariant?.color ?? "N/A"}
                    {selectedVariant?.sku && (
                      <>
                        {" · "}
                        <span className="font-mono">{selectedVariant.sku}</span>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between px-3 py-2.5 bg-bg rounded-lg border border-border text-[13px]">
                  <span className="font-mono text-muted tabular-nums">
                    {currentStock.toLocaleString()} →
                  </span>
                  <span
                    className={cn(
                      "font-mono font-medium tabular-nums",
                      projected <= 5 ? "text-error" : "text-text"
                    )}
                  >
                    {projected.toLocaleString()} {Math.abs(projected) === 1 ? "unit" : "units"}
                  </span>
                </div>

                {projected < 0 && (
                  <p className="text-xs text-muted m-0">
                    Stock will go negative after this sale
                  </p>
                )}
              </div>
            </Card>
          ) : (
            <Card>
              <div className="py-6 text-center text-[13px] text-muted">
                Select a product and variant
              </div>
            </Card>
          )}

          {message && (
            <div
              role="status"
              className={cn(
                "flex items-center gap-2.5 px-4 py-3 rounded-xl border text-[13px]",
                message.type === "success"
                  ? "border-success/25 bg-success/[0.06] text-success"
                  : "border-error/25 bg-error/[0.06] text-error"
              )}
            >
              {message.type === "success" ? (
                <Check size={16} strokeWidth={1.5} className="shrink-0" />
              ) : (
                <AlertCircle size={16} strokeWidth={1.5} className="shrink-0" />
              )}
              <span>{message.text}</span>
            </div>
          )}
        </div>
      </div>

      {showScanner && (
        <BarcodeScanner
          onScan={handleBarcodeScan}
          onClose={() => setShowScanner(false)}
        />
      )}
    </div>
  )
}
