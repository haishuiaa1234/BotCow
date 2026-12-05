import { useCallback, useState } from "react";
import { Button, Modal, Segmented } from "antd";
import { useTranslation } from "react-i18next";
import {
  codexHubApi,
  detectCodexOs,
  supportsCodexEnrollment,
  type CodexEnrollment,
  type CodexNode,
} from "../../api/modules/codexHub";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { message } from "../../utils/antdMessage";
import { apiErrorMessage } from "../../utils/apiError";
import ConnectGuide, {
  EnrollmentGuide,
  InstallerDownload,
  type ConnectBotKind,
} from "./ConnectGuide";

export const CODEX_TEAM_KEY = "octop.codexHub.team";

export function readCodexTeamPreference(): string | null {
  try {
    return localStorage.getItem(CODEX_TEAM_KEY);
  } catch {
    return null;
  }
}

/** Appends " 2", " 3", ... so quick-connected machines stay distinguishable. */
export function uniqueNodeName(base: string, taken: string[]): string {
  const used = new Set(taken);
  if (!used.has(base)) return base;
  let i = 2;
  while (used.has(`${base} ${i}`)) i += 1;
  return `${base} ${i}`;
}

export function useCodexQuickConnect(reload: () => Promise<void>) {
  const { t } = useTranslation();
  const me = useCurrentUser();
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [enrollment, setEnrollment] = useState<CodexEnrollment | null>(null);
  const [enrollmentOpen, setEnrollmentOpen] = useState(false);
  const [windowsSetup, setWindowsSetup] = useState<
    | { teamId: string; name: string; shared: boolean }
    | { nodeId: string }
    | null
  >(null);
  const [windowsBotKind, setWindowsBotKind] = useState<ConnectBotKind>("codex");
  const [connecting, setConnecting] = useState(false);
  const isWindows = detectCodexOs() === "windows";
  const canEnroll = isWindows || supportsCodexEnrollment();
  const onOnline = useCallback(() => void reload(), [reload]);

  const run = async (action: () => Promise<void>) => {
    setConnecting(true);
    try {
      await action();
    } catch (err) {
      message.error(apiErrorMessage(err, t("codexHub.failed"), t));
    } finally {
      setConnecting(false);
    }
  };
  const openEnrollment = (next: CodexEnrollment) => {
    setEnrollment(next);
    setEnrollmentOpen(true);
  };
  const refreshEnrollment = (nodeId: string) => {
    if (isWindows) {
      setWindowsSetup({ nodeId });
      return;
    }
    return run(async () =>
      openEnrollment(await codexHubApi.refreshEnrollment(nodeId)),
    );
  };

  const connect = (
    teamId?: string,
    nodes: CodexNode[] = [],
    options?: { name?: string; shared?: boolean },
  ) =>
    run(async () => {
      if (!teamId) {
        const teams = (await codexHubApi.listTeams()).filter(
          (team) => team.my_role && team.my_role !== "viewer",
        );
        const preferred = readCodexTeamPreference();
        teamId =
          teams.find((team) => team.team_id === preferred)?.team_id ??
          teams[0]?.team_id;
        if (!teamId) {
          message.error(t("codexHub.connect.noEligibleTeam"));
          return;
        }
        nodes = await codexHubApi.listNodes(teamId);
      }
      const teamNodes = nodes.filter((node) => node.team_id === teamId);
      if (
        !options?.name &&
        enrollment &&
        teamNodes.some(
          (node) => node.node_id === enrollment.node_id && !node.last_seen_at,
        )
      ) {
        setEnrollmentOpen(true);
        return;
      }
      const os = detectCodexOs();
      const osName =
        os === "windows" ? "Windows" : os === "mac" ? "Mac" : "Linux";
      const who = me?.display_name || me?.username;
      const body = {
        name:
          options?.name?.trim() ||
          uniqueNodeName(
            who ? `${who} · ${osName}` : osName,
            teamNodes.map((node) => node.name),
          ),
        shared: options?.shared ?? !canEnroll,
      };
      if (isWindows) {
        setWindowsSetup({ teamId, name: body.name, shared: body.shared });
        return;
      }
      if (canEnroll) {
        openEnrollment(await codexHubApi.createEnrollment(teamId, body));
      } else {
        setIssuedToken((await codexHubApi.createNode(teamId, body)).token);
      }
      void reload();
    });

  const dialogs = (
    <>
      <Modal
        open={windowsSetup !== null}
        title={t("codexHub.connect.workspaceTitle")}
        width={600}
        onCancel={() => setWindowsSetup(null)}
        footer={null}
      >
        {windowsSetup && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <Segmented<ConnectBotKind>
              block
              value={windowsBotKind}
              onChange={setWindowsBotKind}
              options={[
                { value: "codex", label: "Codex Bot" },
                { value: "claude", label: "Claude Bot" },
                { value: "antigravity", label: "Antigravity Bot" },
              ]}
            />
            <InstallerDownload
              botKind={windowsBotKind}
              prepare={async () => {
                const issued =
                  "nodeId" in windowsSetup
                    ? await codexHubApi.refreshEnrollment(windowsSetup.nodeId)
                    : await codexHubApi.createEnrollment(windowsSetup.teamId, {
                        name: windowsSetup.name,
                        shared: windowsSetup.shared,
                      });
                return {
                  credential: issued.code,
                  enrollment_id: issued.enrollment_id,
                };
              }}
            />
          </div>
        )}
      </Modal>
      <Modal
        open={enrollmentOpen}
        title={t("codexHub.connect.workspaceTitle")}
        width={600}
        onCancel={() => setEnrollmentOpen(false)}
        footer={
          <Button onClick={() => setEnrollmentOpen(false)}>
            {t("codexHub.done")}
          </Button>
        }
      >
        {enrollmentOpen && enrollment && (
          <EnrollmentGuide
            key={enrollment.enrollment_id}
            enrollment={enrollment}
            onOnline={onOnline}
            onRefresh={() => void refreshEnrollment(enrollment.node_id)}
            refreshing={connecting}
          />
        )}
      </Modal>
      <Modal
        open={issuedToken !== null}
        title={t(
          isWindows
            ? "codexHub.connect.workspaceTitle"
            : "codexHub.node.tokenTitle",
        )}
        width={680}
        onCancel={() => setIssuedToken(null)}
        footer={
          <Button onClick={() => setIssuedToken(null)}>
            {t("codexHub.done")}
          </Button>
        }
      >
        {issuedToken && <ConnectGuide token={issuedToken} />}
      </Modal>
    </>
  );

  return {
    canEnroll,
    connect,
    connecting,
    dialogs,
    refreshEnrollment,
    setIssuedToken,
  };
}
