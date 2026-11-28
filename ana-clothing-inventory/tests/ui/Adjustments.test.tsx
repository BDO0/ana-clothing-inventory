// UI tests — Adjustments page (regression: "Remove" silently wrote nothing and
// "Add" decreased stock because both sent a signed ADJUSTMENT)
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Adjustments from "../../src/pages/Adjustments";
import { createProduct, createVariant } from "../../src/engine/product-service";
import { stockIn } from "../../src/engine/inventory-service";
import { getStock } from "../../src/engine/stock-engine";
import { db } from "../../src/db/database";
import { resetDatabase } from "../utils/testHelpers";
import "@testing-library/jest-dom/vitest";

async function selectProductAndVariant(
  user: ReturnType<typeof userEvent.setup>,
  productId: string,
  variantId: string
) {
  await waitFor(() => {
    expect(screen.queryByText(/Premium Tee/i)).toBeInTheDocument();
  });

  await user.selectOptions(screen.getAllByRole("combobox")[0], productId);

  await waitFor(() => {
    expect(screen.getAllByRole("combobox").length).toBeGreaterThanOrEqual(2);
  });

  await user.selectOptions(screen.getAllByRole("combobox")[1], variantId);

  await waitFor(() => {
    expect(screen.getByText(/Current:/)).toBeInTheDocument();
  });
}

describe("Adjustments page", () => {
  let productId: string;
  let variantId: string;

  beforeEach(async () => {
    await resetDatabase();
    productId = await createProduct({ name: "Premium Tee" });
    variantId = await createVariant({
      product_id: productId,
      size: "L",
      color: "White",
      sku: "PT-WHT-L",
    });
    await stockIn(variantId, 10, "Opening stock");
  });

  it("should render the Adjustments heading", async () => {
    render(<Adjustments />);
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Adjustments" })).toBeInTheDocument();
    });
  });

  it("Add direction should INCREASE stock and record a STOCK_IN event", async () => {
    const user = userEvent.setup();
    render(<Adjustments />);
    await selectProductAndVariant(user, productId, variantId);

    await user.click(screen.getByRole("button", { name: /Add/i }));
    await user.type(screen.getByRole("spinbutton"), "3");
    await user.click(screen.getByRole("button", { name: /Confirm Adjustment/i }));

    await waitFor(async () => {
      expect(await getStock(variantId)).toBe(13);
    });

    const events = await db.inventory_events.where("variant_id").equals(variantId).toArray();
    const added = events.filter((e) => e.type === "STOCK_IN");
    expect(added).toHaveLength(2); // opening stock + this adjustment
    expect(added.map((e) => e.quantity).sort((a, b) => a - b)).toEqual([3, 10]);
    expect(events.some((e) => e.type === "ADJUSTMENT")).toBe(false);
  });

  it("Remove direction should DECREASE stock and record a positive ADJUSTMENT", async () => {
    const user = userEvent.setup();
    render(<Adjustments />);
    await selectProductAndVariant(user, productId, variantId);

    await user.click(screen.getByRole("button", { name: /Remove/i }));
    await user.type(screen.getByRole("spinbutton"), "3");
    await user.click(screen.getByRole("button", { name: /Confirm Adjustment/i }));

    await waitFor(async () => {
      expect(await getStock(variantId)).toBe(7);
    });

    const events = await db.inventory_events.where("variant_id").equals(variantId).toArray();
    const adjustments = events.filter((e) => e.type === "ADJUSTMENT");
    expect(adjustments).toHaveLength(1);
    // Magnitude only — never a signed quantity.
    expect(adjustments[0].quantity).toBe(3);

    // The queue must actually carry the write (it used to be rejected and
    // silently dropped, which froze stock on every device).
    const queued = (await db.sync_queue.toArray()).filter((q) => q.type === "EVENT");
    expect(queued.some((q) => (q.payload as { type?: string }).type === "ADJUSTMENT")).toBe(true);
  });
});
