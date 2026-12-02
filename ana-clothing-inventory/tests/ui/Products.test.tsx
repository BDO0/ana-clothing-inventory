// UI tests — Products page with React Testing Library
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import Products from "../../src/pages/Products";
import { createProduct, createVariant } from "../../src/engine/product-service";
import { resetDatabase } from "../utils/testHelpers";
import "@testing-library/jest-dom/vitest";

function mockMatchMedia(viewportWidth: number) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => {
    const match = query.match(/min-width:\s*(\d+)px/);
    const minWidth = match ? Number(match[1]) : 0;
    return {
      matches: viewportWidth >= minWidth,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    };
  });
}

describe("Products page", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  it("should render the Products heading", async () => {
    render(<Products />);

    await waitFor(() => {
      expect(screen.getByText("Products")).toBeInTheDocument();
    });
  });

  it("should show empty state when no products exist", async () => {
    render(<Products />);

    await waitFor(() => {
      expect(screen.getByText(/No products yet/)).toBeInTheDocument();
    });
  });

  it("should list products after creation", async () => {
    await createProduct({ name: "Test Hoodie" });
    await createProduct({ name: "Test Jeans" });

    render(<Products />);

    await waitFor(() => {
      expect(screen.getByText("Test Hoodie")).toBeInTheDocument();
      expect(screen.getByText("Test Jeans")).toBeInTheDocument();
    });

    // Should show count: "2 products"
    expect(screen.getByText("2 products")).toBeInTheDocument();
  });

  it("should open and close the Add Product modal", async () => {
    const user = userEvent.setup();
    render(<Products />);

    await waitFor(() => {
      expect(screen.getByText("Products")).toBeInTheDocument();
    });

    // Click Add Product button (it shows "Add Product" text)
    const addButton = screen.getByRole("button", { name: /add product/i });
    await user.click(addButton);

    // Modal should be open
    await waitFor(() => {
      expect(screen.getByPlaceholderText("Product name")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Create" })).toBeInTheDocument();
    });

    // Click Cancel
    const cancelButton = screen.getByRole("button", { name: "Cancel" });
    await user.click(cancelButton);

    // Modal should close
    await waitFor(() => {
      expect(screen.queryByPlaceholderText("Product name")).not.toBeInTheDocument();
    });
  });

  it("should create a product via the modal form", async () => {
    const user = userEvent.setup();
    render(<Products />);

    await waitFor(() => {
      expect(screen.getByText("Products")).toBeInTheDocument();
    });

    // Open modal
    await user.click(screen.getByRole("button", { name: /add product/i }));

    // Fill form
    const input = screen.getByPlaceholderText("Product name");
    await user.type(input, "New Design Tee");

    // Click Create
    await user.click(screen.getByRole("button", { name: "Create" }));

    // Wait for modal to close and product to appear
    await waitFor(() => {
      expect(screen.getByText("New Design Tee")).toBeInTheDocument();
    });

    // Count should be updated
    expect(screen.getByText("1 product")).toBeInTheDocument();
  });

  it("keeps product names wrappable and omits vars/units badges from cards", async () => {
    mockMatchMedia(390);
    const longName = "Heavyweight Oversized Organic Cotton Pullover Hoodie";
    await createProduct({ name: longName });

    render(<Products />);

    const nameEl = await screen.findByText(longName);
    expect(nameEl).not.toHaveClass("truncate");
    expect(nameEl).toHaveClass("break-words");
    expect(screen.queryByText(/\bvars?\b/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/\bunits?\b/i)).not.toBeInTheDocument();
  });

  it("uses 2 independent columns on phones and tablets, and 3 columns on desktop (1280px+)", async () => {
    await createProduct({ name: "Alpha Jacket" });
    await createProduct({ name: "Beta Shirt" });
    await createProduct({ name: "Gamma Pants" });

    mockMatchMedia(390);
    const { container: phone, unmount: unmountPhone } = render(<Products />);
    await screen.findByText("Alpha Jacket");
    expect(phone.querySelector(".grid-cols-2")).not.toBeNull();
    // Each column is its own flex stack so expanding one card never stretches the opposite column
    expect(phone.querySelectorAll(".grid-cols-2 > .flex-col")).toHaveLength(2);
    unmountPhone();

    mockMatchMedia(768);
    const { container: ipadPortrait, unmount: unmountPortrait } = render(<Products />);
    await screen.findByText("Alpha Jacket");
    expect(ipadPortrait.querySelector(".grid-cols-2")).not.toBeNull();
    unmountPortrait();

    mockMatchMedia(1280);
    const { container: desktop } = render(<Products />);
    await screen.findByText("Alpha Jacket");
    expect(desktop.querySelector(".grid-cols-3")).not.toBeNull();
    expect(desktop.querySelectorAll(".grid-cols-3 > .flex-col")).toHaveLength(3);
  });

  it("phases out a product into the Phased out view and restores it back to active", async () => {
    const user = userEvent.setup();
    await createProduct({ name: "Old Season Coat" });
    await createProduct({ name: "Active Tee" });

    render(<Products />);

    await screen.findByText("Old Season Coat");
    expect(screen.getByText("2 products")).toBeInTheDocument();

    // Open Phase out confirmation modal
    await user.click(screen.getByRole("button", { name: "Phase out Old Season Coat" }));
    expect(screen.getByText("Phase out product")).toBeInTheDocument();

    // Confirm phase out
    await user.click(screen.getByRole("button", { name: "Phase out" }));

    await waitFor(() => {
      expect(screen.queryByText("Old Season Coat")).not.toBeInTheDocument();
    });
    expect(screen.getByText("Active Tee")).toBeInTheDocument();
    expect(screen.getByText("1 product")).toBeInTheDocument();

    // Switch to Phased out view
    await user.click(screen.getByRole("button", { name: /Phased out \(1\)/i }));
    expect(await screen.findByText("Old Season Coat")).toBeInTheDocument();
    expect(screen.getByText("Phased out")).toBeInTheDocument();

    // Restore product
    await user.click(screen.getByRole("button", { name: "Restore Old Season Coat" }));

    await waitFor(() => {
      expect(screen.getByText("2 products")).toBeInTheDocument();
    });
    expect(screen.getByText("Old Season Coat")).toBeInTheDocument();
    expect(screen.getByText("Active Tee")).toBeInTheDocument();

    // Phasing out another product afterwards must stay on the active view (not jump to phased-out)
    await user.click(screen.getByRole("button", { name: "Phase out Active Tee" }));
    await user.click(screen.getByRole("button", { name: "Phase out" }));

    await waitFor(() => {
      expect(screen.getByText("1 product")).toBeInTheDocument();
    });
    expect(screen.getByText("Old Season Coat")).toBeInTheDocument();
    expect(screen.queryByText("Phased-out Products")).not.toBeInTheDocument();
  });

  it("renders stacked mobile color/size chips alongside the desktop matrix when expanded", async () => {
    const user = userEvent.setup();
    const productId = await createProduct({ name: "Classic Tee" });
    await createVariant({ product_id: productId, color: "Black", size: "M", sku: "CT-BLK-M" });
    await createVariant({ product_id: productId, color: "Black", size: "L", sku: "CT-BLK-L" });

    const { container } = render(<Products />);
    const expandBtn = await screen.findByRole("button", { name: "Classic Tee" });
    await user.click(expandBtn);

    await waitFor(() => {
      expect(container.querySelector(".sm\\:hidden")).not.toBeNull();
      expect(container.querySelector("table")).not.toBeNull();
    });
    expect(screen.getAllByText("Black").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("M").length).toBeGreaterThanOrEqual(2);
  });
});