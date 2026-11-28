// UI tests — StatCard is shared by Dashboard, Analytics, Reports and the
// Ledger. The Ledger turns it into a button (a matrix lens); everywhere else it
// must stay a plain, inert card.
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import StatCard from "../../src/ui/components/StatCard";
import "@testing-library/jest-dom/vitest";

describe("StatCard", () => {
  it("renders as a plain card when it is not clickable", () => {
    render(<StatCard label="Units Sold" value={42} description="November 2026" />);

    expect(screen.getByText("Units Sold")).toBeInTheDocument();
    expect(screen.getByText("42")).toBeInTheDocument();
    expect(screen.getByText("November 2026")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("becomes a pressed-aware button when given an onClick", async () => {
    const onClick = vi.fn();
    render(
      <StatCard label="Selling Items" value={3} onClick={onClick} active hint="Show only sellers" />
    );

    const card = screen.getByRole("button", { name: /Selling Items/ });
    expect(card).toHaveAttribute("aria-pressed", "true");
    expect(card).toHaveAttribute("title", "Show only sellers");
    expect(card).toHaveClass("cursor-pointer");

    await userEvent.click(card);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});