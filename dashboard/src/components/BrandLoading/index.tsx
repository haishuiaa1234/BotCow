import { useTranslation } from "react-i18next";

import { publicUrl } from "../../utils/publicUrl";
import OctopSpinner from "../OctopSpinner";
import styles from "./BrandLoading.module.less";

interface BrandLoadingProps {
  /** Status line beside the arc. Defaults to the shared loading label. */
  label?: string;
  /** Cover the viewport. Route fallbacks fill their parent instead. */
  viewport?: boolean;
}

/**
 * Full-page loading indicator shared by authentication and lazy routes.
 */
export default function BrandLoading({ label, viewport }: BrandLoadingProps) {
  const { t } = useTranslation();

  return (
    <div
      className={viewport ? `${styles.host} ${styles.viewport}` : styles.host}
    >
      <div className={styles.stack}>
        <div className={styles.logo}>
          <img src={publicUrl("geneseeq-logo.png")} alt="" height={64} />
          <span>智能工作台</span>
        </div>
        <p className={styles.status} role="status" aria-live="polite">
          <OctopSpinner />
          <span>{label ?? t("common.loading")}</span>
        </p>
      </div>
    </div>
  );
}
