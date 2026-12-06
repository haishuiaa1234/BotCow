import { useTranslation } from "react-i18next";
import { useServerBrand } from "../../hooks/useServerBrand";
import { publicUrl } from "../../utils/publicUrl";
import styles from "./index.module.less";

interface BrandProps {
  variant?: "navigation" | "auth" | "compact";
}

export default function Brand({ variant = "navigation" }: BrandProps) {
  const { t } = useTranslation();
  const compact = variant === "compact";
  const brand = useServerBrand();
  const logoSrc =
    brand === "aurora"
      ? "/logo_mark.svg"
      : compact
      ? "/pwa-192.png"
      : "/logo_mark.svg";

  return (
    <div className={`${styles.brand} ${styles[variant]}`}>
      <img
        src={publicUrl(logoSrc)}
        alt={t(
          brand === "aurora" || compact ? "app.name" : "app.companyName",
        )}
        className={styles.logo}
        draggable={false}
      />
      {!compact && <span className={styles.name}>{t("app.name")}</span>}
    </div>
  );
}
