import BrandLoading from "../BrandLoading";
import styles from "./PageLoading.module.less";

/** Suspense fallback for lazy route chunks: the shared loading indicator. */
export default function PageLoading() {
  return (
    <div className={styles.host}>
      <BrandLoading />
    </div>
  );
}
