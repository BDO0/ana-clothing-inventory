// UI tests — History page with React Testing Library
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import History from "../../src/pages/History";
import { createProduct } from "../../src/engine/product-service";
import { db } from "../../src/db/database";
import { resetDatabase } from "../utils/testHelpers";
import type { InventoryEvent } from "../../src/db/models";
import "@testing-library/jest-dom/vitest";

/** Reference text of the "Showing X of Y" line. */
function summaryText(): string {
  const node = screen.getByText(
    (_content, element) => element?.tagName === "P" && /\bShowing\b|\bLoading\b/.test(element.textContent ?? "")
  );
  return node.textContent ?? "";
}

function saleEvent(id: string, created_at: number, reference: string): InventoryEvent {
  return {
    id,
    variant_id: "v1",
    type: "SALE",
    quantity: 1,
    reference,
    created_at,
    synced: true,
  };
}

describe("History page", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("should render the History heading", async () => {
    render(<History />);

    await waitFor(() => {
      expect(screen.getByText("History")).toBeInTheDocument();
    });
  });

  it("should show filter selectors (product, variant, type)", async () => {
    await createProduct({ name: "Test Product" });

    render(<History />);

    await waitFor(() => {
      // Should have 3 select elements: Product, Variant, Type
      const selects = screen.getAllByRole("combobox");
      expect(selects.length).toBeGreaterThanOrEqual(3);
    });
  });

  it("should show placeholder text when nothing selected", async () => {
    render(<History />);

    await waitFor(() => {
      // History.tsx never renders "Select a product and variant" — its empty
      // state is this line. (This assertion could never pass; the file only
      // started running once the `@` alias was added to vitest.config.ts.)
      expect(screen.getByText(/No events match your criteria/i)).toBeInTheDocument();
    });
  });

  it("defaults to the current month and hides older events", async () => {
    const lastMonth = new Date();
    lastMonth.setMonth(lastMonth.getMonth() - 1);
    await db.inventory_events.bulkAdd([
      saleEvent("old", lastMonth.getTime(), "OLD-MONTH"),
      saleEvent("today", Date.now(), "TODAY-SALE"),
    ]);

    render(<History />);

    await waitFor(() => {
      expect(screen.getByText("TODAY-SALE")).toBeInTheDocument();
    });
    expect(screen.queryByText("OLD-MONTH")).not.toBeInTheDocument();
  });

  it("pages 50 rows at a time and reports the real total", async () => {
    const now = Date.now();
    const events: InventoryEvent[] = [];
    for (let i = 0; i < 60; i++) {
      events.push(saleEvent(`p${String(i).padStart(2, "0")}`, now - i * 1000, `REF-${i}`));
    }
    await db.inventory_events.bulkAdd(events);

    render(<History />);

    await waitFor(() => {
      expect(summaryText()).toContain("Showing 50 of 60");
    });

    await userEvent.click(screen.getByRole("button", { name: /Load more/i }));

    await waitFor(() => {
      expect(summaryText()).toContain("Showing 60 of 60");
    });
    expect(screen.queryByRole("button", { name: /Load more/i })).not.toBeInTheDocument();
  });
});