import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import ProductCard from "../ProductCard";
import type { Product } from "@/lib/api";

const product = {
  id: "p1",
  name: "Coffee",
  category: "Drinks",
  basePrice: 3.5,
  image: "https://example.test/coffee.png",
  variants: [{ id: "v1", stock: 0 }],
} as unknown as Product;

describe("ProductCard compact", () => {
  it("shows name, price and stock state without the image", () => {
    const { container } = render(<ProductCard product={product} compact />);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("Coffee")).toBeInTheDocument();
    expect(screen.getByText("Out of Stock")).toBeInTheDocument();
  });

  it("shows the image by default", () => {
    const { container } = render(<ProductCard product={product} />);
    expect(container.querySelector("img")).not.toBeNull();
  });
});
