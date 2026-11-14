import { useState } from "react";
import { Alert, Button, Collapse, Segmented, Typography } from "antd";
import { Download } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  codexConnectCommand,
  codexOneLiner,
  codexWindowsLauncher,
  detectCodexOs,
  type CodexOs,
} from "../../api/modules/codexHub";
import styles from "./index.module.less";

const { Paragraph, Text } = Typography;

function downloadLauncher(token: string): void {
  const blob = new Blob([codexWindowsLauncher(token)], {
    type: "application/octet-stream",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "octop-codex-connect.cmd";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Command({ text }: { text: string }) {
  return (
    <Paragraph copyable={{ text }} className={styles.commandBox}>
      <code className={styles.commandLine}>{text}</code>
    </Paragraph>
  );
}

/** Per-OS one-click instructions shown right after a machine token is issued. */
export default function ConnectGuide({ token }: { token: string }) {
  const { t } = useTranslation();
  const [os, setOs] = useState<CodexOs>(detectCodexOs);
  const relaunch =
    os === "windows"
      ? "%USERPROFILE%\\.octop-codex\\connect.cmd"
      : "~/.octop-codex/connect.sh";

  return (
    <div className={styles.connectGuide}>
      <Alert type="warning" showIcon message={t("codexHub.connect.once")} />
      <Segmented<CodexOs>
        block
        value={os}
        onChange={setOs}
        options={[
          { value: "windows", label: "Windows" },
          { value: "mac", label: "macOS" },
          { value: "linux", label: "Linux" },
        ]}
      />
      {os === "windows" ? (
        <>
          <Button
            type="primary"
            size="large"
            block
            icon={<Download size={16} />}
            onClick={() => downloadLauncher(token)}
          >
            {t("codexHub.connect.download")}
          </Button>
          <Text type="secondary">{t("codexHub.connect.downloadHint")}</Text>
          <Text>{t("codexHub.connect.orPowershell")}</Text>
        </>
      ) : (
        <Text>{t("codexHub.connect.pasteTerminal")}</Text>
      )}
      <Command text={codexOneLiner(os, token)} />
      <Text type="secondary">
        {t(
          os === "windows"
            ? "codexHub.connect.whatWindows"
            : "codexHub.connect.whatUnix",
        )}
      </Text>
      <Text type="secondary">
        {t("codexHub.connect.keepOpen", { path: relaunch })}
      </Text>
      <Collapse
        ghost
        size="small"
        items={[
          {
            key: "cli",
            label: t("codexHub.connect.manual"),
            children: (
              <>
                <Command text={codexConnectCommand(token)} />
                <Text type="secondary">{t("codexHub.connect.manualHint")}</Text>
              </>
            ),
          },
        ]}
      />
    </div>
  );
}
