// Stock In — record incoming garment stock with live ledger preview
import { useEffect, useState } from "react"
import { AlertCircle, Check, ScanLine } from "lucide-react"
import { getActiveProductsAlphabetical, getVariantsByProduct, getAllVariants } from "../engine/queries"
import { getStock } from "../engine/stock-engine"
import { stockIn } from "../engine/inventory-service"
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

export default function StockIn() {
  const [products, setProducts] = useState<Product[]>([])
  const [variants, setVariants] = useState<Variant[]>([])
  const [pId, setPId] = useState("")
  const [vId, setVId] = useState("")
  const [qty, setQty] = useState("")
  const [note, setNote] = useState("")
  const [ref, setRef] = useState("")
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
      await stockIn(vId, q, note || undefined, ref || undefined)
      setMessage({
        type: "success",
        text: `Stocked in ${q.toLocaleString()} ${q === 1 ? "unit" : "units"}`,
      })
      setQty("")
      setNote("")
      setRef("")
      setPId("")
      setVId("")
      setVariants([])
      setCurrentStock(null)
      setErrors({})
    } catch (err) {
      setMessage({
        type: "error",
        text: err instanceof Error ? err.message : "Failed to record stock in",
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
  const projected = currentStock !== null && hasValidQty ? currentStock + qNum : null
  const selectedProduct = products.find((p) => p.id === pId)
  const selectedVariant = variants.find((v) => v.id === vId)

  if (loading) {
    return (
      <div className="space-y-8">
        <div className="space-y-2">
          <Skeleton className="h-8 w-36 rounded-lg" />
          <Skeleton className="h-4 w-48 rounded-md" />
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
          Stock In
        </h1>
        <p className="text-[13px] text-muted m-0">Record incoming stock</p>
      </header>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <Card className="lg:col-span-7">
          <div className="space-y-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor="stock-in-product" className="text-[13px] font-medium text-text">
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
                id="stock-in-product"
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
                <Label htmlFor="stock-in-variant" className="text-[13px] font-medium text-text">
                  Variant
                </Label>
                <select
                  id="stock-in-variant"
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
                  <p className="text-xs text-muted m-0">
                    Current:{" "}
                    <span className="font-mono font-medium text-text tabular-nums">
                      {currentStock.toLocaleString()}
                    </span>{" "}
                    {currentStock === 1 ? "unit" : "units"}
                  </p>
                )}
              </div>
            )}

            {vId && (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="stock-in-qty" className="text-[13px] font-medium text-text">
                    Quantity
                  </Label>
                  <Input
                    id="stock-in-qty"
                    type="number"
                    min="1"
                    value={qty}
                    onChange={(e) => onQtyChange(e.target.value)}
                    placeholder="0"
                    className={cn("font-mono tabular-nums", errors.qty && "border-error")}
                  />
                  {errors.qty && <p className="text-xs text-error m-0">{errors.qty}</p>}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="stock-in-ref" className="text-[13px] font-medium text-text">
                      Reference (optional)
                    </Label>
                    <Input
                      id="stock-in-ref"
                      value={ref}
                      onChange={(e) => setRef(e.target.value)}
                      placeholder="PO-12345"
                      maxLength={100}
                      className="font-mono"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="stock-in-note" className="text-[13px] font-medium text-text">
                      Note (optional)
                    </Label>
                    <Input
                      id="stock-in-note"
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      placeholder="Restock batch"
                      maxLength={500}
                    />
                  </div>
                </div>

                <div className="pt-2">
                  <Button
                    type="button"
                    className="w-full"
                    onClick={handleSubmit}
                    disabled={!hasValidQty}
                  >
                    <Check size={16} strokeWidth={1.5} />
                    Confirm
                  </Button>
                </div>
              </>
            )}
          </div>
        </Card>

        <div className="lg:col-span-5 space-y-4">
          {vId && pId && currentStock !== null && projected !== null ? (
            <Card header="Preview" meta="Stock in">
              <div className="space-y-4">
                <div className="flex items-baseline gap-2">
                  <span className="text-[28px] leading-none font-medium tabular-nums tracking-[-0.015em] text-success">
                    +{qNum.toLocaleString()}
                  </span>
                  <span className="text-[13px] text-muted">
                    {qNum === 1 ? "unit incoming" : "units incoming"}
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
                  <span className="font-mono font-medium text-success tabular-nums">
                    {projected.toLocaleString()} {projected === 1 ? "unit" : "units"}
                  </span>
                </div>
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
