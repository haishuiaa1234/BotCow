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

  it.each([
    ["default", "/geneseeq-logo.png"],
    ["dinfectome", "/dinfectome-logo.webp"],
  ])(
    "shows the workspace name while loading with the %s brand",
    (brand, logo) => {
      branding.brand = brand;
      const { rerender } = render(<BrandLoading viewport label="正在加载…" />);
      expect(screen.getByRole("status")).toHaveTextContent(
        "workspace正在加载…",
      );
      expect(screen.getByRole("img")).toHaveAttribute("src", logo);

      rerender(<BrandLoading label="正在切换页面…" />);
      expect(screen.getByRole("status")).toHaveTextContent(
        "workspace正在切换页面…",
      );
      expect(screen.getByRole("img")).toHaveAttribute("src", logo);
    },
  );
});
