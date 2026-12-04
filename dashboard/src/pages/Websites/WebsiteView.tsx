import { useEffect, useRef, useState } from "react";
import { ExportOutlined } from "@ant-design/icons";
import { Alert, Button, Space, Spin, Tooltip, Typography } from "antd";
import { Info, Maximize2, Minimize2, RefreshCw } from "lucide-react";
import { useParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import {
  websiteApi,
  WEBSITES_CHANGED,
  type WebsiteLink,
} from "../../api/modules/websites";
import styles from "./websites.module.less";
import { externalWebsiteTarget } from "./target";
import { useWebsiteSso } from "./useWebsiteSso";

export default function WebsiteView() {
  const { websiteId = "" } = useParams();
  const userId = useCurrentUser()?.id;
  const { t } = useTranslation();
  const [state, setState] = useState<{
    key: string;
    site?: WebsiteLink;
  }>();
  const [reloadKey, setReloadKey] = useState(0);
  const [frameLoading, setFrameLoading] = useState(true);
  const [immersive, setImmersive] = useState(false);
  const key = `${userId}:${websiteId}`;
  const frameRef = useRef<HTMLIFrameElement>(null);
  const sso = useWebsiteSso(
    state?.key === key ? state.site : undefined,
    frameRef,
    key,
  );
  const activeUrl = state?.key === key ? state.site?.url : undefined;
  useEffect(() => {
    setImmersive(false);
    setReloadKey(0);
  }, [key]);
  useEffect(() => {
    if (!activeUrl) return;
    setFrameLoading(true);
    const fallback = window.setTimeout(() => setFrameLoading(false), 10_000);
    return () => window.clearTimeout(fallback);
  }, [activeUrl, reloadKey]);
  useEffect(() => {
    let alive = true;
    let sequence = 0;
    const refresh = async () => {
      const current = ++sequence;
      try {
        const site = await websiteApi.get(websiteId);
        if (alive && current === sequence) setState({ key, site });
      } catch {
        if (alive && current === sequence) setState({ key });
      }
    };
    void refresh();
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "hidden") void refresh();
    }, 30_000);
    window.addEventListener("focus", refresh);
    window.addEventListener(WEBSITES_CHANGED, refresh);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener(WEBSITES_CHANGED, refresh);
    };
  }, [websiteId, key]);
  if (state?.key !== key)
    return (
      <div className={styles.center}>
        <Spin />
      </div>
    );
  const target =
    state.site && externalWebsiteTarget(state.site.url, window.location.origin);
  if (!state.site || !target)
    return (
      <div className={styles.center}>
        <Alert type="error" message={t("websites.unavailable")} />
      </div>
    );
  const site = state.site;
  const mixedContent =
    window.location.protocol === "https:" && target.protocol === "http:";
  const isEmbed = site.open_mode !== "new_tab";
  return (
    <div className={styles.viewer}>
      {!immersive && (
        <div className={styles.toolbar}>
          <div className={styles.toolbarTitle}>
            <Typography.Text strong ellipsis>
              {site.name}
            </Typography.Text>
            {isEmbed && !mixedContent && (
              <Tooltip title={t("websites.embedHint")} placement="bottomLeft">
                <span
                  className={styles.hintIcon}
                  aria-label={t("websites.embedHint")}
                >
                  <Info size={14} />
                </span>
              </Tooltip>
            )}
          </div>
          <Space size={6}>
            {isEmbed && (
              <>
                <Tooltip title={t("websites.refresh")}>
                  <Button
                    size="small"
                    icon={<RefreshCw size={13} />}
                    aria-label={t("websites.refresh")}
                    onClick={() => setReloadKey((n) => n + 1)}
                  />
                </Tooltip>
                <Tooltip title={t("websites.fullscreen")}>
                  <Button
                    size="small"
                    icon={<Maximize2 size={13} />}
                    aria-label={t("websites.fullscreen")}
                    onClick={() => setImmersive(true)}
                  />
                </Tooltip>
              </>
            )}
            {site.auth_mode === "octop" ? (
              <Button
                size="small"
                icon={<ExportOutlined />}
                aria-label={t("websites.openNew")}
                onClick={sso.openNew}
              >
                {t("websites.openNew")}
              </Button>
            ) : (
              <Button
                size="small"
                href={site.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                {t("websites.openNew")}
              </Button>
            )}
          </Space>
        </div>
      )}
      {sso.failed && (
        <Alert
          type="error"
          message={t("websites.ssoFailed")}
          action={<Button onClick={sso.retry}>{t("websites.retry")}</Button>}
        />
      )}
      {!isEmbed ? (
        <div className={styles.center}>
          <Alert type="info" message={t("websites.newTabHint")} />
        </div>
      ) : (
        <>
          {mixedContent && (
            <div className={styles.hint}>{t("websites.mixedContent")}</div>
          )}
          <div className={styles.frameWrap}>
            {immersive && (
              <div className={styles.floatingControls}>
                <Tooltip title={t("websites.refresh")} placement="bottom">
                  <Button
                    size="small"
                    icon={<RefreshCw size={13} />}
                    aria-label={t("websites.refresh")}
                    onClick={() => setReloadKey((n) => n + 1)}
                  />
                </Tooltip>
                <Tooltip
                  title={t("websites.exitFullscreen")}
                  placement="bottom"
                >
                  <Button
                    size="small"
                    icon={<Minimize2 size={13} />}
                    aria-label={t("websites.exitFullscreen")}
                    onClick={() => setImmersive(false)}
                  >
                    {t("websites.exitFullscreen")}
                  </Button>
                </Tooltip>
              </div>
            )}
            {frameLoading && (
              <div className={styles.frameLoading}>
                <Spin tip={t("websites.loading")}>
                  <div className={styles.frameLoadingAnchor} />
                </Spin>
              </div>
            )}
            <iframe
              ref={frameRef}
              onLoad={() => {
                setFrameLoading(false);
                sso.hello();
              }}
              key={`${site.url}:${reloadKey}`}
              src={site.url}
              title={site.name}
              referrerPolicy="no-referrer"
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals"
            />
          </div>
        </>
      )}
    </div>
  );
}
