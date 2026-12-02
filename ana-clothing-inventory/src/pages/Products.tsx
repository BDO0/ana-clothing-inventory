// Products — garment catalog with expandable color/size stock matrices
import { useCallback, useEffect, useState } from "react"
import {
  Archive,
  ArrowCounterClockwise,
  CaretDown,
  CaretRight,
  PencilSimple,
  Plus,
} from "@phosphor-icons/react"
import { getAllProducts, getVariantsByProduct } from "../engine/queries"
import { getStock } from "../engine/stock-engine"
import {
  archiveProduct,
  createProduct,
  createVariant,
  editProduct,
  editVariant,
  restoreProduct,
} from "../engine/product-service"
import { db } from "../db/database"
import { onSyncPulled } from "../sync/sync-events"
import type { Product, Variant } from "../db/models"
import { Card as SurfaceCard } from "@/components/ui/card"
import Modal from "../ui/components/Modal"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

function useIsTwoColumn() {
  const [isTwoColumn, setIsTwoColumn] = useState(() => {
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      return window.matchMedia("(min-width: 1280px)").matches
    }
    return false
  })

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return
    const media = window.matchMedia("(min-width: 1280px)")
    const update = () => setIsTwoColumn(media.matches)

    if (media.addEventListener) {
      media.addEventListener("change", update)
      return () => media.removeEventListener("change", update)
    }
    // Safari < 14 only implements the deprecated add/removeListener pair.
    const legacy = media as MediaQueryList & {
      addListener?: (cb: () => void) => void
      removeListener?: (cb: () => void) => void
    }
    legacy.addListener?.(update)
    return () => legacy.removeListener?.(update)
  }, [])

  return isTwoColumn
}

type ProductVariantData = { variants: Variant[]; stocks: Record<string, number>; total: number }

const SIZE_ORDER: Record<string, number> = {
  XXS: 1,
  XS: 2,
  S: 3,
  M: 4,
  L: 5,
  XL: 6,
  XXL: 7,
  "2XL": 8,
  "3XL": 9,
  "4XL": 10,
}

function compareSizes(a: string, b: string): number {
  const aUpper = a.toUpperCase()
  const bUpper = b.toUpperCase()
  if (SIZE_ORDER[aUpper] && SIZE_ORDER[bUpper]) return SIZE_ORDER[aUpper] - SIZE_ORDER[bUpper]
  if (SIZE_ORDER[aUpper]) return -1
  if (SIZE_ORDER[bUpper]) return 1
  const numA = parseFloat(a)
  const numB = parseFloat(b)
  if (!isNaN(numA) && !isNaN(numB)) return numA - numB
  return a.localeCompare(b)
}

/** Pure read path — product list, alphabetised. */
async function fetchProducts(): Promise<Product[]> {
  const all = await getAllProducts()
  return [...all].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))
}

/** Pure read path — variant list and stock totals per product. */
async function fetchVariantData(products: Product[]): Promise<Record<string, ProductVariantData>> {
  const vData: Record<string, ProductVariantData> = {}
  await Promise.all(
    products.map(async (p) => {
      const variants = await getVariantsByProduct(p.id)
      const stocks: Record<string, number> = {}
      let total = 0
      for (const v of variants) {
        const s = await getStock(v.id)
        stocks[v.id] = s
        total += s
      }
      vData[p.id] = { variants, stocks, total }
    })
  )
  return vData
}

export default function Products() {
  const isTwoColumn = useIsTwoColumn()
  const [products, setProducts] = useState<Product[]>([])
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [vData, setVData] = useState<Record<string, ProductVariantData>>({})
  const [loading, setLoading] = useState(true)
  const [showProductModal, setShowProductModal] = useState(false)
  const [newProductName, setNewProductName] = useState("")
  const [productNameError, setProductNameError] = useState("")
  const [variantForm, setVariantForm] = useState<{
    productId: string
    size: string
    color: string
    sku: string
  } | null>(null)
  const [variantErrors, setVariantErrors] = useState<{ sku?: string }>({})
  const [editProductForm, setEditProductForm] = useState<{ id: string; name: string } | null>(null)
  const [editVariantForm, setEditVariantForm] = useState<{
    id: string
    productId: string
    size: string
    color: string
    sku: string
  } | null>(null)
  const [showArchived, setShowArchived] = useState(false)
  const [archiveTarget, setArchiveTarget] = useState<{
    id: string
    name: string
    totalUnits: number
  } | null>(null)

  const applyProducts = useCallback((rows: Product[]) => {
    setProducts(rows)
    setLoading(false)
  }, [])

  const loadProducts = useCallback(async () => {
    const rows = await fetchProducts()
    applyProducts(rows)
    setVData(await fetchVariantData(rows))
  }, [applyProducts])

  useEffect(() => {
    let cancelled = false
    void fetchProducts().then((rows) => {
      if (cancelled) return
      applyProducts(rows)
      return fetchVariantData(rows).then((data) => {
        if (!cancelled) setVData(data)
      })
    })
    const unsubscribe = onSyncPulled(loadProducts)
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [applyProducts, loadProducts])

  async function toggleExpand(id: string) {
    setExpanded((prev) => {
      const n = new Set(prev)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
    if (!vData[id]) {
      const variants = await getVariantsByProduct(id)
      const stocks: Record<string, number> = {}
      let total = 0
      for (const v of variants) {
        const s = await getStock(v.id)
        stocks[v.id] = s
        total += s
      }
      setVData((p) => ({ ...p, [id]: { variants, stocks, total } }))
    }
  }

  async function handleCreateProduct(e: React.FormEvent) {
    e.preventDefault()
    if (!newProductName.trim()) {
      setProductNameError("Product name is required")
      return
    }
    setProductNameError("")
    await createProduct({ name: newProductName.trim() })
    setNewProductName("")
    setShowProductModal(false)
    await loadProducts()
  }

  async function handleCreateVariant(e: React.FormEvent) {
    e.preventDefault()
    if (!variantForm) return
    const { productId, size, color, sku } = variantForm
    if (!sku.trim()) {
      setVariantErrors({ sku: "SKU is required" })
      return
    }

    const existing = await db.variants.where("sku").equals(sku.trim()).first()
    if (existing) {
      setVariantErrors({ sku: "SKU already in use — each variant needs a unique SKU" })
      return
    }

    setVariantErrors({})
    await createVariant({ product_id: productId, size, color, sku: sku.trim() })
    setVariantForm(null)
    const variants = await getVariantsByProduct(productId)
    const stocks: Record<string, number> = {}
    let total = 0
    for (const v of variants) {
      const s = await getStock(v.id)
      stocks[v.id] = s
      total += s
    }
    setVData((p) => ({ ...p, [productId]: { variants, stocks, total } }))
  }

  async function handleEditProduct(e: React.FormEvent) {
    e.preventDefault()
    if (!editProductForm || !editProductForm.name.trim()) return
    await editProduct(editProductForm.id, { name: editProductForm.name.trim() })
    setEditProductForm(null)
    await loadProducts()
  }

  async function reloadVariants(productId: string) {
    const variants = await getVariantsByProduct(productId)
    const stocks: Record<string, number> = {}
    let total = 0
    for (const v of variants) {
      const s = await getStock(v.id)
      stocks[v.id] = s
      total += s
    }
    setVData((p) => ({ ...p, [productId]: { variants, stocks, total } }))
  }

  async function handleEditVariant(e: React.FormEvent) {
    e.preventDefault()
    if (!editVariantForm) return
    if (!editVariantForm.sku.trim()) {
      setVariantErrors({ sku: "SKU is required" })
      return
    }

    const existing = await db.variants.where("sku").equals(editVariantForm.sku.trim()).first()
    if (existing && existing.id !== editVariantForm.id) {
      setVariantErrors({ sku: "SKU already in use by another variant" })
      return
    }

    setVariantErrors({})
    await editVariant(editVariantForm.id, {
      size: editVariantForm.size,
      color: editVariantForm.color,
      sku: editVariantForm.sku.trim(),
    })

    const productId = editVariantForm.productId
    setEditVariantForm(null)
    await reloadVariants(productId)
  }

  async function handleConfirmArchive() {
    if (!archiveTarget) return
    await archiveProduct(archiveTarget.id)
    setArchiveTarget(null)
    await loadProducts()
  }

  async function handleRestoreProduct(id: string) {
    const remainingArchived = products.filter((p) => !!p.archived_at && p.id !== id).length
    await restoreProduct(id)
    if (remainingArchived === 0) {
      setShowArchived(false)
    }
    await loadProducts()
  }

  if (loading) {
    return (
      <div className="space-y-8">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-2">
            <Skeleton className="h-8 w-36 rounded-lg" />
            <Skeleton className="h-4 w-48 rounded-md" />
          </div>
          <Skeleton className="h-9 w-32 rounded-md" />
        </div>
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-start">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-16 rounded-xl" />
          ))}
        </div>
      </div>
    )
  }

  const activeProducts = products.filter((p) => !p.archived_at)
  const archivedProducts = products.filter((p) => !!p.archived_at)
  const viewingArchived = showArchived && archivedProducts.length > 0
  const displayedProducts = viewingArchived ? archivedProducts : activeProducts

  const displayedEntries = displayedProducts
    .map((p) => vData[p.id])
    .filter((entry): entry is ProductVariantData => Boolean(entry))
  const hasVariantSummary =
    displayedProducts.length > 0 && displayedEntries.length === displayedProducts.length
  const totalVariants = displayedEntries.reduce((sum, entry) => sum + entry.variants.length, 0)
  const totalUnits = displayedEntries.reduce((sum, entry) => sum + entry.total, 0)

  function renderProductCard(p: Product) {
    const d = vData[p.id]
    const isExpanded = expanded.has(p.id)
    const visibleVariants = d ? d.variants : []
    const isLowStock = d ? d.total <= 5 : false
    const isArchived = Boolean(p.archived_at)

    return (
      <SurfaceCard key={p.id} className={cn("@container overflow-hidden", isArchived && "opacity-85")}>
        <div className="flex items-center justify-between gap-2.5 px-3.5 py-3 @[500px]:px-4">
          <button
            type="button"
            onClick={() => toggleExpand(p.id)}
            aria-expanded={isExpanded}
            className="flex flex-1 items-start @[500px]:items-center gap-2.5 min-w-0 py-1 px-1 -mx-1 rounded-md text-left transition-colors duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] hover:bg-text/[0.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <span className="text-muted shrink-0 mt-0.5 @[500px]:mt-0">
              {isExpanded ? (
                <CaretDown size={16} weight="regular" className="shrink-0" />
              ) : (
                <CaretRight size={16} weight="regular" className="shrink-0" />
              )}
            </span>

            <div className="flex flex-1 flex-col @[500px]:flex-row @[500px]:items-center @[500px]:justify-between gap-1 @[500px]:gap-4 min-w-0">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <span className="text-sm font-medium leading-snug text-text break-words">
                  {p.name}
                </span>
                {isArchived && (
                  <span className="inline-flex items-center rounded-md border border-border bg-bg px-1.5 py-0.5 text-[11px] font-medium text-muted shrink-0">
                    Phased out
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 @[500px]:gap-4 shrink-0 font-mono text-xs tabular-nums">
                <span className="text-muted">
                  {d
                    ? `${visibleVariants.length} ${visibleVariants.length === 1 ? "var" : "vars"}`
                    : "—"}
                </span>
                <span className="text-border @[500px]:hidden" aria-hidden="true">
                  ·
                </span>
                <span
                  className={cn(
                    "inline-flex items-center gap-1.5 @[500px]:min-w-[72px] @[500px]:justify-end font-medium",
                    !d ? "text-muted" : isLowStock ? "text-error" : "text-text"
                  )}
                >
                  {d && isLowStock && (
                    <span className="w-1.5 h-1.5 rounded-full bg-error shrink-0" aria-hidden="true" />
                  )}
                  {d ? `${d.total.toLocaleString()} ${d.total === 1 ? "unit" : "units"}` : "—"}
                </span>
              </div>
            </div>
          </button>

          <div className="flex items-center gap-1 pl-2 border-l border-border shrink-0">
            {isArchived ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={`Restore ${p.name}`}
                title="Restore product"
                className="h-8 px-2 text-xs text-muted hover:text-text gap-1.5"
                onClick={() => void handleRestoreProduct(p.id)}
              >
                <ArrowCounterClockwise size={18} weight="regular" className="shrink-0" />
                <span className="hidden sm:inline">Restore</span>
              </Button>
            ) : (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={`Edit ${p.name}`}
                  title="Edit product"
                  className="h-8 w-8 p-0 text-muted hover:text-text"
                  onClick={() => setEditProductForm({ id: p.id, name: p.name })}
                >
                  <PencilSimple size={18} weight="regular" className="shrink-0" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={`Phase out ${p.name}`}
                  title="Phase out product"
                  className="h-8 w-8 p-0 text-muted hover:text-error"
                  onClick={() =>
                    setArchiveTarget({ id: p.id, name: p.name, totalUnits: d?.total ?? 0 })
                  }
                >
                  <Archive size={18} weight="regular" className="shrink-0" />
                </Button>
              </>
            )}
          </div>
        </div>

        {isExpanded &&
          d &&
          (() => {
            const sizes = Array.from(
              new Set(visibleVariants.map((v) => (v.size || "N/A").trim()))
            ).sort(compareSizes)
            const colors = Array.from(
              new Set(visibleVariants.map((v) => (v.color || "N/A").trim()))
            ).sort((a, b) => a.localeCompare(b))

            return (
              <div className="border-t border-border bg-bg/45 p-4 space-y-3">
                {visibleVariants.length === 0 ? (
                  <p className="text-[13px] text-muted m-0">No variants yet</p>
                ) : (
                  <div className="overflow-x-auto rounded-lg border border-border bg-surface">
                    <table className="w-full text-left border-collapse min-w-max">
                      <thead>
                        <tr className="bg-bg/60">
                          <th className="px-3 py-2 border-b border-r border-border text-xs font-medium text-muted sticky left-0 z-10 bg-bg min-w-[104px]">
                            Color / Size
                          </th>
                          {sizes.map((size) => (
                            <th
                              key={size}
                              className="px-3 py-2 border-b border-border text-xs font-medium text-muted text-center min-w-[80px]"
                            >
                              {size}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {colors.map((color, idx) => (
                          <tr
                            key={color}
                            className={cn(
                              idx !== colors.length - 1 && "border-b border-border"
                            )}
                          >
                            <td className="px-3 py-2.5 text-[13px] font-medium text-text border-r border-border sticky left-0 bg-surface z-10">
                              {color}
                            </td>
                            {sizes.map((size) => {
                              const variantsInCell = visibleVariants.filter(
                                (v) =>
                                  (v.color || "N/A").trim() === color &&
                                  (v.size || "N/A").trim() === size
                              )
                              if (variantsInCell.length === 0) {
                                return (
                                  <td
                                    key={size}
                                    className="px-2 py-2.5 text-center text-muted/50 text-xs align-middle border-l border-border/50"
                                  >
                                    —
                                  </td>
                                )
                              }

                              return (
                                <td
                                  key={size}
                                  className="p-1.5 align-top border-l border-border/50"
                                >
                                  <div className="flex flex-col gap-1.5">
                                    {variantsInCell.map((variant) => {
                                      const stock = d.stocks[variant.id] ?? 0
                                      const low = stock <= 5
                                      if (isArchived) {
                                        return (
                                          <div
                                            key={variant.id}
                                            className="flex flex-col items-center justify-center rounded-md border border-transparent bg-bg/60 px-2 py-1.5 text-center"
                                          >
                                            <span
                                              className={cn(
                                                "font-mono text-[13px] font-medium leading-4 tabular-nums",
                                                low ? "text-error" : "text-text"
                                              )}
                                            >
                                              {stock.toLocaleString()}
                                            </span>
                                            <span
                                              className="font-mono text-[11px] leading-4 text-muted truncate max-w-[72px]"
                                              title={variant.sku}
                                            >
                                              {variant.sku || "No SKU"}
                                            </span>
                                          </div>
                                        )
                                      }
                                      return (
                                        <button
                                          key={variant.id}
                                          type="button"
                                          title={`Edit ${variant.sku || "variant"}`}
                                          onClick={() => {
                                            setVariantErrors({})
                                            setEditVariantForm({
                                              id: variant.id,
                                              productId: p.id,
                                              size: variant.size ?? "",
                                              color: variant.color ?? "",
                                              sku: variant.sku ?? "",
                                            })
                                          }}
                                          className="group relative flex flex-col items-center justify-center rounded-md border border-transparent bg-bg/60 px-2 py-1.5 text-center transition-[background-color,border-color] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] hover:border-border hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                                        >
                                          <span
                                            className={cn(
                                              "font-mono text-[13px] font-medium leading-4 tabular-nums",
                                              low ? "text-error" : "text-text"
                                            )}
                                          >
                                            {stock.toLocaleString()}
                                          </span>
                                          <span
                                            className="font-mono text-[11px] leading-4 text-muted truncate max-w-[72px]"
                                            title={variant.sku}
                                          >
                                            {variant.sku || "No SKU"}
                                          </span>
                                        </button>
                                      )
                                    })}
                                  </div>
                                </td>
                              )
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {!isArchived && (
                  <div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setVariantErrors({})
                        setVariantForm({ productId: p.id, size: "", color: "", sku: "" })
                      }}
                    >
                      <Plus size={16} weight="regular" className="shrink-0" />
                      Add variant
                    </Button>
                  </div>
                )}
              </div>
            )
          })()}
      </SurfaceCard>
    )
  }

  return (
    <div className="space-y-8">
      <header className="flex flex-wrap items-start justify-between gap-3 sm:gap-4">
        <div className="space-y-1 min-w-0">
          <h1 className="text-[28px] leading-[1.15] font-medium tracking-[-0.015em] text-text m-0">
            {viewingArchived ? "Phased-out Products" : "Products"}
          </h1>
          <p className="flex flex-wrap items-center gap-2 text-[13px] text-muted m-0">
            <span>
              {displayedProducts.length}{" "}
              {viewingArchived
                ? displayedProducts.length === 1
                  ? "phased-out product"
                  : "phased-out products"
                : displayedProducts.length === 1
                  ? "product"
                  : "products"}
            </span>
            {hasVariantSummary && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono text-xs tabular-nums">
                  {totalVariants.toLocaleString()}{" "}
                  {totalVariants === 1 ? "variant" : "variants"}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono text-xs tabular-nums">
                  {totalUnits.toLocaleString()} {totalUnits === 1 ? "unit" : "units"} on hand
                </span>
              </>
            )}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {archivedProducts.length > 0 && (
            <Button
              type="button"
              variant={viewingArchived ? "secondary" : "outline"}
              size="sm"
              className="h-9 shrink-0"
              onClick={() => setShowArchived((prev) => !prev)}
            >
              <Archive
                size={18}
                weight={viewingArchived ? "duotone" : "regular"}
                className="shrink-0"
              />
              <span>
                {viewingArchived
                  ? "Active"
                  : `Phased out (${archivedProducts.length})`}
              </span>
            </Button>
          )}

          {!viewingArchived && (
            <Button
              type="button"
              className="shrink-0"
              onClick={() => {
                setShowProductModal(true)
                setProductNameError("")
              }}
            >
              <Plus size={18} weight="regular" className="shrink-0" />
              <span className="sr-only md:not-sr-only">Add product</span>
            </Button>
          )}
        </div>
      </header>

      {displayedProducts.length === 0 && (
        <SurfaceCard className="p-10 text-center">
          <p className="text-[13px] text-muted m-0">
            {archivedProducts.length > 0 && !viewingArchived
              ? "All products are phased out — view Phased out above to restore one, or add a new product"
              : "No products yet — add your first product to start tracking stock"}
          </p>
        </SurfaceCard>
      )}

      {displayedProducts.length > 0 &&
        (isTwoColumn ? (
          <div className="grid grid-cols-2 gap-4 items-start">
            <div className="flex flex-col gap-4 min-w-0">
              {displayedProducts.filter((_, i) => i % 2 === 0).map(renderProductCard)}
            </div>
            <div className="flex flex-col gap-4 min-w-0">
              {displayedProducts.filter((_, i) => i % 2 !== 0).map(renderProductCard)}
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {displayedProducts.map(renderProductCard)}
          </div>
        ))}

      <Modal
        open={showProductModal}
        onClose={() => setShowProductModal(false)}
        title="Add product"
      >
        <form onSubmit={handleCreateProduct} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="new-product-name" className="text-[13px] font-medium text-text">
              Name
            </label>
            <Input
              id="new-product-name"
              placeholder="Product name"
              value={newProductName}
              onChange={(e) => {
                setNewProductName(e.target.value)
                if (productNameError) setProductNameError("")
              }}
              autoFocus
              maxLength={100}
              className={productNameError ? "border-error" : ""}
            />
            {productNameError && (
              <p className="text-xs text-error m-0">{productNameError}</p>
            )}
          </div>
          <div className="flex gap-2 justify-end pt-1">
            <Button type="button" variant="outline" onClick={() => setShowProductModal(false)}>
              Cancel
            </Button>
            <Button type="submit">Create</Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={!!variantForm}
        onClose={() => setVariantForm(null)}
        title="Add variant"
      >
        {variantForm && (
          <form onSubmit={handleCreateVariant} className="space-y-4">
            <div className="space-y-3">
              <div className="space-y-1.5">
                <label htmlFor="new-variant-size" className="text-[13px] font-medium text-text">
                  Size
                </label>
                <Input
                  id="new-variant-size"
                  placeholder="Size (e.g. M, 32, XL)"
                  value={variantForm.size}
                  onChange={(e) => setVariantForm({ ...variantForm, size: e.target.value })}
                  maxLength={50}
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="new-variant-color" className="text-[13px] font-medium text-text">
                  Color
                </label>
                <Input
                  id="new-variant-color"
                  placeholder="Color (e.g. Black, Navy)"
                  value={variantForm.color}
                  onChange={(e) => setVariantForm({ ...variantForm, color: e.target.value })}
                  maxLength={50}
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="new-variant-sku" className="text-[13px] font-medium text-text">
                  SKU
                </label>
                <Input
                  id="new-variant-sku"
                  placeholder="SKU"
                  value={variantForm.sku}
                  onChange={(e) => {
                    setVariantForm({ ...variantForm, sku: e.target.value })
                    if (variantErrors.sku) setVariantErrors({})
                  }}
                  maxLength={50}
                  className={cn("font-mono", variantErrors.sku && "border-error")}
                />
                {variantErrors.sku && (
                  <p className="text-xs text-error m-0">{variantErrors.sku}</p>
                )}
              </div>
            </div>
            <div className="flex gap-2 justify-end pt-1">
              <Button type="button" variant="outline" onClick={() => setVariantForm(null)}>
                Cancel
              </Button>
              <Button type="submit">Save</Button>
            </div>
          </form>
        )}
      </Modal>

      <Modal
        open={!!editProductForm}
        onClose={() => setEditProductForm(null)}
        title="Edit product"
      >
        {editProductForm && (
          <form onSubmit={handleEditProduct} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="edit-product-name" className="text-[13px] font-medium text-text">
                Name
              </label>
              <Input
                id="edit-product-name"
                placeholder="Product name"
                value={editProductForm.name}
                onChange={(e) => setEditProductForm({ ...editProductForm, name: e.target.value })}
                autoFocus
                maxLength={100}
              />
            </div>
            <div className="flex gap-2 justify-end pt-1">
              <Button type="button" variant="outline" onClick={() => setEditProductForm(null)}>
                Cancel
              </Button>
              <Button type="submit">Save changes</Button>
            </div>
          </form>
        )}
      </Modal>

      <Modal
        open={!!editVariantForm}
        onClose={() => setEditVariantForm(null)}
        title="Edit variant"
      >
        {editVariantForm && (
          <form onSubmit={handleEditVariant} className="space-y-4">
            <div className="space-y-3">
              <div className="space-y-1.5">
                <label htmlFor="edit-variant-size" className="text-[13px] font-medium text-text">
                  Size
                </label>
                <Input
                  id="edit-variant-size"
                  placeholder="Size (e.g. M, 32, XL)"
                  value={editVariantForm.size}
                  onChange={(e) =>
                    setEditVariantForm({ ...editVariantForm, size: e.target.value })
                  }
                  maxLength={50}
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="edit-variant-color" className="text-[13px] font-medium text-text">
                  Color
                </label>
                <Input
                  id="edit-variant-color"
                  placeholder="Color (e.g. Black, Navy)"
                  value={editVariantForm.color}
                  onChange={(e) =>
                    setEditVariantForm({ ...editVariantForm, color: e.target.value })
                  }
                  maxLength={50}
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="edit-variant-sku" className="text-[13px] font-medium text-text">
                  SKU
                </label>
                <Input
                  id="edit-variant-sku"
                  placeholder="SKU"
                  value={editVariantForm.sku}
                  onChange={(e) => {
                    setEditVariantForm({ ...editVariantForm, sku: e.target.value })
                    if (variantErrors.sku) setVariantErrors({})
                  }}
                  maxLength={50}
                  className={cn("font-mono", variantErrors.sku && "border-error")}
                />
                {variantErrors.sku && (
                  <p className="text-xs text-error m-0">{variantErrors.sku}</p>
                )}
              </div>
            </div>
            <div className="flex gap-2 justify-end pt-1">
              <Button type="button" variant="outline" onClick={() => setEditVariantForm(null)}>
                Cancel
              </Button>
              <Button type="submit">Save changes</Button>
            </div>
          </form>
        )}
      </Modal>

      <Modal
        open={!!archiveTarget}
        onClose={() => setArchiveTarget(null)}
        title="Phase out product"
      >
        {archiveTarget && (
          <div className="space-y-4">
            <p className="text-[13px] text-text leading-relaxed m-0">
              <span className="font-medium">{archiveTarget.name}</span> will be hidden from
              Products, Sales, Stock In, Returns, and Adjustments across all devices. All past
              sales, ledger, and analytics history will be kept, and you can restore it anytime.
            </p>
            {archiveTarget.totalUnits > 0 && (
              <p className="text-xs text-error bg-error/[0.06] border border-error/20 rounded-lg px-3 py-2 m-0">
                This product still has{" "}
                <span className="font-mono font-medium tabular-nums">
                  {archiveTarget.totalUnits.toLocaleString()}
                </span>{" "}
                {archiveTarget.totalUnits === 1 ? "unit" : "units"} on hand.
              </p>
            )}
            <div className="flex gap-2 justify-end pt-1">
              <Button type="button" variant="outline" onClick={() => setArchiveTarget(null)}>
                Cancel
              </Button>
              <Button type="button" variant="destructive" onClick={() => void handleConfirmArchive()}>
                Phase out
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
}
