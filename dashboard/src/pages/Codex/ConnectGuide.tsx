import { useEffect, useState } from "react";
import { Alert, Button, Collapse, Segmented, Typography } from "antd";
import { Download } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  antigravityConnectCommand,
  antigravityEnrollmentCommand,
  antigravityOneLiner,
  antigravityWindowsInstaller,
  claudeConnectCommand,
  claudeEnrollmentCommand,
  claudeOneLiner,
  claudeWindowsInstaller,
  codexConnectCommand,
  codexEnrollmentCommand,
  codexHubApi,
  codexOneLiner,
  codexWindowsInstaller,
  detectCodexOs,
  type CodexEnrollment,
  type CodexEnrollmentState,
  type CodexOs,
} from "../../api/modules/codexHub";
import { saveLocalBlobAsFile } from "../../utils/saveBlobAsFile";
import styles from "./index.module.less";

const { Paragraph, Text } = Typography;

export type ConnectBotKind = "codex" | "claude" | "antigravity";

export function InstallerDownload({
  prepare,
  botKind = "codex",
}: {
  prepare: Parameters<typeof codexWindowsInstaller>[0];
  botKind?: ConnectBotKind;
}) {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  async function download() {
    setLoading(true);
    setFailed(false);
    try {
      if (botKind === "antigravity") {
        saveLocalBlobAsFile(
          await antigravityWindowsInstaller(prepare),
          "workspace-antigravity-setup.zip",
        );
      } else if (botKind === "claude") {
        saveLocalBlobAsFile(
          await claudeWindowsInstaller(prepare),
          "workspace-claude-setup.zip",
        );
      } else {
        saveLocalBlobAsFile(
          await codexWindowsInstaller(prepare),
          "workspace-codex-setup.exe",
        );
      }
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className={styles.connectGuide}>
      <Button
        type="primary"
        size="large"
        block
        icon={<Download size={16} />}
        loading={loading}
        onClick={() => void download()}
      >
        {t(
          botKind === "antigravity"
            ? "codexHub.connect.downloadAntigravity"
            : botKind === "claude"
            ? "codexHub.connect.downloadClaude"
            : "codexHub.connect.downloadWorkspace",
        )}
      </Button>
      {failed && (
        <Alert type="error" message={t("codexHub.connect.downloadFailed")} />
      )}
      <Text type="secondary">{t("codexHub.connect.runWorkspace")}</Text>
    </div>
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
  const [botKind, setBotKind] = useState<ConnectBotKind>("codex");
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
      {os !== "windows" && (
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
      )}
      {(state === "pending" || os === "windows") && (
        <>
          <Segmented<ConnectBotKind>
            block
            value={botKind}
            onChange={setBotKind}
            options={[
              { value: "codex", label: "Codex Bot" },
              { value: "claude", label: "Claude Bot" },
              { value: "antigravity", label: "Antigravity Bot" },
            ]}
          />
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
            <InstallerDownload
              botKind={botKind}
              prepare={async () => {
                const current =
                  state === "pending" &&
                  Date.now() < enrollment.expires_at * 1000
                    ? enrollment
                    : await codexHubApi.refreshEnrollment(enrollment.node_id);
                return {
                  credential: current.code,
                  enrollment_id: current.enrollment_id,
                };
              }}
            />
          ) : (
            <Command
              text={
                botKind === "antigravity"
                  ? antigravityEnrollmentCommand(enrollment.code)
                  : botKind === "claude"
                  ? claudeEnrollmentCommand(enrollment.code)
                  : codexEnrollmentCommand(enrollment.code)
              }
            />
          )}
          {os !== "windows" && (
            <Text type="secondary">
              {t("codexHub.connect.authorizeWorkspace")}
            </Text>
          )}
        </>
      )}
      {os !== "windows" && state !== "online" && (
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
  const [botKind, setBotKind] = useState<ConnectBotKind>("codex");
  const [os, setOs] = useState<CodexOs>(detectCodexOs);

  return (
    <div className={styles.connectGuide}>
      <Segmented<ConnectBotKind>
        block
        value={botKind}
        onChange={setBotKind}
        options={[
          { value: "codex", label: "Codex Bot" },
          { value: "claude", label: "Claude Bot" },
          { value: "antigravity", label: "Antigravity Bot" },
        ]}
      />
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
        <InstallerDownload
          botKind={botKind}
          prepare={async () => ({ credential: token })}
        />
      ) : (
        <>
          <Alert type="warning" showIcon message={t("codexHub.connect.once")} />
          <Text>{t("codexHub.connect.pasteTerminal")}</Text>
          <Command
            text={
              botKind === "antigravity"
                ? antigravityOneLiner(os, token)
                : botKind === "claude"
                ? claudeOneLiner(os, token)
                : codexOneLiner(os, token)
            }
          />
          <Text type="secondary">
            {t(
              botKind === "antigravity"
                ? "codexHub.connect.antigravityHint"
                : botKind === "claude"
                ? "codexHub.connect.claudeHint"
                : "codexHub.connect.whatUnix",
            )}
          </Text>
          <Text type="secondary">
            {t("codexHub.connect.keepOpen", {
              path:
                botKind === "antigravity"
                  ? "~/.octop-antigravity/stop.sh"
                  : botKind === "claude"
                  ? "~/.octop-claude/stop.sh"
                  : "~/.octop-codex/stop.sh",
            })}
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
                    <Command
                      text={
                        botKind === "antigravity"
                          ? antigravityConnectCommand(token)
                          : botKind === "claude"
                          ? claudeConnectCommand(token)
                          : codexConnectCommand(token)
                      }
                    />
                    <Text type="secondary">
                      {t(
                        botKind === "antigravity"
                          ? "codexHub.connect.antigravityHint"
                          : botKind === "claude"
                          ? "codexHub.connect.claudeHint"
                          : "codexHub.connect.manualHint",
                      )}
                    </Text>
                  </>
                ),
              },
            ]}
          />
        </>
      )}
    </div>
  );
}
