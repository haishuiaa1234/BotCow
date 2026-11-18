import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import zh from "../../locales/zh.json";
import BrandLoading from "../BrandLoading";
import Brand from ".";

const branding = vi.hoisted(() => ({ brand: "default" }));
vi.mock("../../hooks/useServerBrand", () => ({
  useServerBrand: () => branding.brand,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => {
      if (key === "common.loading") return zh.common.loading;
      const app = zh.app as Record<string, string>;
      return app[key.replace("app.", "")] ?? key;
    },
  }),
}));

describe("Brand", () => {
  beforeEach(() => {
    branding.brand = "default";
  });

  it.each(["navigation", "auth", "compact"] as const)(
    "uses the supplied artwork for dinfectome in %s",
    (variant) => {
      branding.brand = "dinfectome";
      render(<Brand variant={variant} />);
      expect(screen.getByRole("img")).toHaveAttribute(
        "src",
        "/dinfectome-logo.webp",
      );
      expect(screen.getByRole("img")).toHaveAttribute("alt", "workspace");
    },
  );

  it("shows the corporate logo and product name in navigation", () => {
    render(<Brand />);
    expect(screen.getByText("workspace")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "世和基因" })).toHaveAttribute(
      "src",
      "/geneseeq-logo.png",
    );
  });

  it("uses the same official artwork for authentication pages", () => {
    render(<Brand variant="auth" />);
    expect(screen.getByText("workspace")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "世和基因" })).toHaveAttribute(
      "src",
      "/geneseeq-logo.png",
    );
  });

  it("uses the corporate icon without overflowing collapsed navigation", () => {
    render(<Brand variant="compact" />);
    expect(screen.queryByText("workspace")).not.toBeInTheDocument();
    expect(screen.getByRole("img", { name: "workspace" })).toHaveAttribute(
      "src",
      "/geneseeq-icon-192.png",
    );
  });

  it.each(["default", "dinfectome"])(
    "shows the workbench logo during loading with the %s brand",
    (brand) => {
      branding.brand = brand;
      const { container, rerender } = render(<BrandLoading viewport />);
      expect(screen.getByRole("status").textContent).toBe(zh.common.loading);
      expect(screen.getByText("智能工作台")).toBeInTheDocument();
      expect(container.querySelector("img")).toHaveAttribute(
        "src",
        "/geneseeq-logo.png",
      );

      rerender(<BrandLoading label="正在切换页面…" />);
      expect(screen.getByRole("status")).toHaveTextContent(/^正在切换页面…$/);
      expect(screen.getByText("智能工作台")).toBeInTheDocument();
      expect(container.querySelector("img")).toHaveAttribute(
        "src",
        "/geneseeq-logo.png",
      );
    },
  );
});
