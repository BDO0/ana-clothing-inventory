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
});
