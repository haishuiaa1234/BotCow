import { useEffect, useState } from "react";
import { Alert, Button, Collapse, Segmented, Typography } from "antd";
import { Download } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  codexConnectCommand,
  codexEnrollmentCommand,
  codexHubApi,
  codexOneLiner,
  codexWindowsInstaller,
  codexWindowsSetupText,
  detectCodexOs,
  type CodexEnrollment,
  type CodexEnrollmentState,
  type CodexOs,
} from "../../api/modules/codexHub";
import { copyText } from "../../utils/copyText";
import { saveBlobAsFile } from "../../utils/saveBlobAsFile";
import styles from "./index.module.less";

const { Paragraph, Text } = Typography;

function InstallerDownload({
  credential,
  enrollment = false,
}: {
  credential: string;
  enrollment?: boolean;
}) {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<
    "copyFailed" | "downloadFailed" | null
  >(null);

  async function download() {
    setLoading(true);
    setFailure(null);
    try {
      if (!(await copyText(codexWindowsSetupText(credential)))) {
        setFailure("copyFailed");
        return;
      }
      await saveBlobAsFile(
        await codexWindowsInstaller(),
        "workspace-codex-setup.exe",
      );
    } catch {
      setFailure("downloadFailed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <Button
        type="primary"
        size={enrollment ? "middle" : "large"}
        block
        icon={<Download size={16} />}
        loading={loading}
        onClick={() => void download()}
      >
        {t("codexHub.connect.downloadWorkspace")}
      </Button>
      {failure && (
        <Alert type="error" message={t(`codexHub.connect.${failure}`)} />
      )}
      <Text type="secondary">{t("codexHub.connect.runWorkspace")}</Text>
    </>
  );
}

export function EnrollmentGuide({
  enrollment,
  onOnline,
  onRefresh,
  refreshing,
}: {
  enrollment: CodexEnrollment;
  onOnline: () => void;
  onRefresh: () => void;
  refreshing: boolean;
}) {
  const { t } = useTranslation();
  const [os, setOs] = useState<CodexOs>(detectCodexOs);
  const [state, setState] = useState<CodexEnrollmentState>("pending");
  const [unreachable, setUnreachable] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const status = await codexHubApi.enrollmentStatus(
          enrollment,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setUnreachable(false);
        setState(status.state);
        if (status.state === "online") {
          onOnline();
          return;
        }
        if (status.state === "expired") return;
      } catch {
        if (controller.signal.aborted) return;
        if (Date.now() >= enrollment.expires_at * 1000) {
          setState("expired");
          return;
        }
        setUnreachable(true);
      }
      timer = setTimeout(() => void poll(), 2500);
    }
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [enrollment, onOnline]);

  return (
    <div className={styles.connectGuide}>
      <Alert
        showIcon
        type={
          state === "online"
            ? "success"
            : state === "expired" || unreachable
            ? "warning"
            : "info"
        }
        message={t(
          unreachable && state !== "expired"
            ? "codexHub.connect.statusUnavailable"
            : `codexHub.connect.status.${state}`,
        )}
      />
      {state === "pending" && (
        <>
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
            <InstallerDownload credential={enrollment.code} enrollment />
          ) : (
            <Command text={codexEnrollmentCommand(enrollment.code)} />
          )}
          <Text type="secondary">
            {t("codexHub.connect.authorizeWorkspace")}
          </Text>
        </>
      )}
      {state !== "online" && (
        <Button loading={refreshing} onClick={onRefresh}>
          {t("codexHub.connect.refreshEnrollment")}
        </Button>
      )}
    </div>
  );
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
          <InstallerDownload credential={token} />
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
      {os !== "windows" && (
        <Text type="secondary">
          {t("codexHub.connect.keepOpen", { path: "~/.octop-codex/stop.sh" })}
        </Text>
      )}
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
