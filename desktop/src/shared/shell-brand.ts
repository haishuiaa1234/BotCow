export type ShellBrand = "default" | "aurora";

export function normalizeShellBrand(value: unknown): ShellBrand {
  return value === "aurora" ? "aurora" : "default";
}

export function shellBrandName(brand: ShellBrand): string {
  return brand === "aurora" ? "Aurora" : "workspace";
}
