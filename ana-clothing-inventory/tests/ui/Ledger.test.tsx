// UI tests — the Ledger's reading rules.
// The screen has to answer "what sold" without hiding anything permanently:
// sellers first, idle rows behind one click, and the month total always visible.
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import Ledger from "../../src/pages/Ledger";
import { createProduct, createVariant } from "../../src/engine/product-service";
import { stockIn, recordSale } from "../../src/engine/inventory-service";
import { resetDatabase } from "../utils/testHelpers";
import "@testing-library/jest-dom/vitest";

function renderLedger() {
  return render(
    <MemoryRouter>
      <Ledger />
    </MemoryRouter>
  );
}

describe("Ledger page", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("shows the KPI strip and the month total", async () => {
    renderLedger();

    await waitFor(() => {
      expect(screen.getByText("Monthly Ledger")).toBeInTheDocument();
    });

    expect(screen.getByText("Units Sold")).toBeInTheDocument();
    expect(screen.getByText("Selling Items")).toBeInTheDocument();
    expect(screen.getByText("Days With Sales")).toBeInTheDocument();
    expect(screen.getByText("Top Seller")).toBeInTheDocument();
    expect(screen.getByText("Only selling items")).toBeInTheDocument();
  });

  it("lists only items that sold, and reveals the idle ones on request", async () => {
    const productId = await createProduct({ name: "Ana Hoodie" });
    const seller = await createVariant({ product_id: productId, size: "M", color: "Black", sku: "AH-M" });
    const idle = await createVariant({ product_id: productId, size: "L", color: "Black", sku: "AH-L" });

    await stockIn(seller, 10, "Opening");
    await stockIn(idle, 10, "Opening");
    await recordSale(seller, 2, "Walk-in");

    renderLedger();

    // The seller is on screen…
    await waitFor(() => {
      expect(screen.getByText("M / Black")).toBeInTheDocument();
    });
    // …the idle variant is not, but its count is advertised.
    expect(screen.queryByText("L / Black")).not.toBeInTheDocument();
    const reveal = await screen.findByRole("button", { name: /1 item with no sales this month/i });
    expect(reveal).toBeInTheDocument();

    await userEvent.click(reveal);

    await waitFor(() => {
      expect(screen.getByText("L / Black")).toBeInTheDocument();
    });
  });

  it("finds an idle item through search even while the toggle is on", async () => {
    const productId = await createProduct({ name: "Ana Tee" });
    const seller = await createVariant({ product_id: productId, size: "S", color: "White", sku: "AT-S" });
    const idle = await createVariant({ product_id: productId, size: "XL", color: "Red", sku: "AT-XL" });

    await stockIn(seller, 5, "Opening");
    await stockIn(idle, 5, "Opening");
    await recordSale(seller, 1, "Walk-in");

    renderLedger();

    await waitFor(() => {
      expect(screen.getByText("S / White")).toBeInTheDocument();
    });

    await userEvent.type(screen.getByLabelText("Search ledger rows"), "XL");

    await waitFor(() => {
      expect(screen.getByText("XL / Red")).toBeInTheDocument();
    });
  });

  it("shows an empty-month message with a jump when nothing sold", async () => {
    const productId = await createProduct({ name: "Quiet Product" });
    const variantId = await createVariant({ product_id: productId, size: "M", color: "Grey", sku: "QP-M" });
    await stockIn(variantId, 3, "Opening");

    renderLedger();

    await waitFor(() => {
      expect(screen.getByText(/No sales recorded in/i)).toBeInTheDocument();
    });
  });

  // ---------------------------------------------------------------
  // KPI cards as lenses — they narrow the matrix, they never change it
  // ---------------------------------------------------------------

  /** The KPI cards are buttons whose accessible name starts with the label. */
  const kpi = (label: string) =>
    screen.getByRole("button", { name: new RegExp(`^${label}`, "i") });

  it("the Selling Items card hides idle rows even with the toggle off", async () => {
    const productId = await createProduct({ name: "Lens Hoodie" });
    const seller = await createVariant({ product_id: productId, size: "M", color: "Black", sku: "LH-M" });
    const idle = await createVariant({ product_id: productId, size: "L", color: "Black", sku: "LH-L" });

    await stockIn(seller, 10, "Opening");
    await stockIn(idle, 10, "Opening");
    await recordSale(seller, 2, "Walk-in");

    renderLedger();

    await waitFor(() => {
      expect(screen.getByText("M / Black")).toBeInTheDocument();
    });

    // Turn the toggle off so the idle row is on screen to begin with.
    await userEvent.click(screen.getByRole("button", { name: "Only selling items" }));
    await waitFor(() => {
      expect(screen.getByText("L / Black")).toBeInTheDocument();
    });

    // The lens wins over the toggle: only sellers, and it says so.
    await userEvent.click(kpi("Selling Items"));
    await waitFor(() => {
      expect(screen.queryByText("L / Black")).not.toBeInTheDocument();
    });
    expect(screen.getByText("M / Black")).toBeInTheDocument();
    expect(kpi("Selling Items")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Only items that sold")).toBeInTheDocument();
    expect(screen.getByText("Subtotal")).toBeInTheDocument();
    expect(screen.queryByText("Daily Totals")).not.toBeInTheDocument();

    // Clicking the active card again clears the lens (the toggle stays off).
    await userEvent.click(kpi("Selling Items"));
    await waitFor(() => {
      expect(screen.getByText("L / Black")).toBeInTheDocument();
    });
    expect(kpi("Selling Items")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("Daily Totals")).toBeInTheDocument();
  });

  it("the Top Seller card isolates the winner's whole product group", async () => {
    const winner = await createProduct({ name: "Winner Tee" });
    const other = await createProduct({ name: "Other Tee" });
    const winnerSold = await createVariant({ product_id: winner, size: "M", color: "Red", sku: "WT-M" });
    const winnerIdle = await createVariant({ product_id: winner, size: "S", color: "Red", sku: "WT-S" });
    const otherSold = await createVariant({ product_id: other, size: "M", color: "Blue", sku: "OT-M" });

    for (const id of [winnerSold, winnerIdle, otherSold]) await stockIn(id, 20, "Opening");
    await recordSale(winnerSold, 5, "Walk-in");
    await recordSale(otherSold, 1, "Walk-in");

    renderLedger();

    await waitFor(() => {
      expect(screen.getByText("M / Red")).toBeInTheDocument();
    });
    expect(screen.getByText("M / Blue")).toBeInTheDocument();
    expect(screen.queryByText("S / Red")).not.toBeInTheDocument();

    await userEvent.click(kpi("Top Seller"));

    // The loser disappears…
    await waitFor(() => {
      expect(screen.queryByText("M / Blue")).not.toBeInTheDocument();
    });
    // …and the winner's siblings come along, even though they never sold.
    expect(screen.getByText("M / Red")).toBeInTheDocument();
    expect(screen.getByText("S / Red")).toBeInTheDocument();
    expect(screen.getByText("Top seller's product")).toBeInTheDocument();
  });

  it("the Days With Sales card drops the day columns that had no sales", async () => {
    const productId = await createProduct({ name: "Day Tee" });
    const variantId = await createVariant({ product_id: productId, size: "M", color: "Grey", sku: "DT-M" });
    await stockIn(variantId, 9, "Opening");
    await recordSale(variantId, 3, "Walk-in");

    const now = new Date();
    const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();

    renderLedger();

    await waitFor(() => {
      expect(screen.getByText("M / Grey")).toBeInTheDocument();
    });
    // Product Variant + Stock + every day + Total.
    expect(screen.getAllByRole("columnheader")).toHaveLength(daysInMonth + 3);

    await userEvent.click(kpi("Days With Sales"));

    // Only the day the sale happened on survives.
    await waitFor(() => {
      expect(screen.getAllByRole("columnheader")).toHaveLength(4);
    });
    expect(screen.getByText(new RegExp(`1 of ${daysInMonth} days`))).toBeInTheDocument();
    // The rows themselves are untouched — the lens only narrows the columns.
    expect(screen.getByText("M / Grey")).toBeInTheDocument();
  });
});
