import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Button,
  Drawer,
  Dropdown,
  Empty,
  Form,
  Input,
  Modal,
  Segmented,
  Select,
  Space,
  Spin,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import {
  ChevronRight,
  MessageSquare,
  MoreHorizontal,
  Plus,
  Share2,
  Users,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import {
  codexHubApi,
  detectCodexOs,
  type CodexEnrollment,
  type CodexMember,
  type CodexMemberCandidate,
  type CodexNode,
  type CodexTeam,
  type CodexTeamRole,
} from "../../api/modules/codexHub";
import {
  BotKindBadge,
  BotKindIcon,
  botKindMeta,
  botKindSegmentOptions,
  resolveBotKind,
} from "../../components/BotKindIcon";
import { EmptyState } from "../../components/EmptyState";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import PageShell from "../../layouts/PageShell";
import { apiErrorMessage } from "../../utils/apiError";
import { formatServerDateTime } from "../../utils/formatMessageTime";
import { message } from "@/utils/antdMessage";
import {
  sessionSharingApi,
  type ShareRequest,
} from "../../api/modules/sessionSharing";
import ResponsibleModal from "../../components/ResponsibleModal";
import CodexChannelsPanel from "../Agent/Channels/CodexChannelsPanel";
import { ShareBadge } from "./MachineSwitcher";
import { MachineSessionPermissions } from "./SessionShareControls";
import ConnectGuide, {
  EnrollmentGuide,
  InstallerDownload,
  type ConnectBotKind,
} from "./ConnectGuide";
import { codexChatPath } from "./codexChat";
import { useAllCodexNodes } from "./useAllCodexNodes";
import {
  CODEX_TEAM_KEY,
  readCodexTeamPreference,
  uniqueNodeName,
  useCodexQuickConnect,
} from "./useCodexQuickConnect";
import styles from "./index.module.less";

export { uniqueNodeName } from "./useCodexQuickConnect";

const { Paragraph, Text } = Typography;

function writePref(value: string): void {
  try {
    localStorage.setItem(CODEX_TEAM_KEY, value);
  } catch {
    // per-viewer convenience only
  }
}

const isManager = (role: CodexTeamRole | null | undefined) =>
  role === "owner" || role === "admin";

export default function CodexHubPage({
  embedded = false,
  isVisible = true,
}: {
  /** Rendered as a workbench tab: no page shell, fills the panel. */
  embedded?: boolean;
  /** False while the workbench shows another tab (pauses machine polling). */
  isVisible?: boolean;
} = {}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const timeZone = useServerTimezone();
  const { teams, nodes, loading, reload } = useAllCodexNodes(isVisible);
  const [teamId, setTeamId] = useState(readCodexTeamPreference);
  const [ownerFilter, setOwnerFilter] = useState<"all" | "mine" | "others">(
    "all",
  );
  const [teamModal, setTeamModal] = useState<"create" | "edit" | null>(null);
  const [nodeModal, setNodeModal] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const [renaming, setRenaming] = useState<CodexNode | null>(null);
  const [assigning, setAssigning] = useState<CodexNode | null>(null);
  const [wecomNode, setWecomNode] = useState<CodexNode | null>(null);
  const [permissionsNode, setPermissionsNode] = useState<CodexNode | null>(
    null,
  );
  const [requestingNode, setRequestingNode] = useState<CodexNode | null>(null);
  const [requestReason, setRequestReason] = useState("");
  const [requestSubmitting, setRequestSubmitting] = useState(false);
  const [myPendingNodeIds, setMyPendingNodeIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [ownerPendingByNode, setOwnerPendingByNode] = useState<
    Map<string, number>
  >(() => new Map());
  const me = useCurrentUser();
  const {
    canEnroll,
    connecting,
    dialogs: connectDialogs,
    refreshEnrollment,
    setIssuedToken,
  } = useCodexQuickConnect(reload);

  const team = teams.find((x) => x.team_id === teamId) ?? null;
  const teamNames = new Map(teams.map((x) => [x.team_id, x.name]));
  const fail = useCallback(
    (err: unknown) =>
      message.error(apiErrorMessage(err, t("codexHub.failed"), t)),
    [t],
  );

  useEffect(() => {
    if (loading) return;
    setTeamId((cur) =>
      cur && teams.some((x) => x.team_id === cur)
        ? cur
        : teams[0]?.team_id ?? null,
    );
  }, [loading, teams]);

  useEffect(() => {
    if (teamId) writePref(teamId);
  }, [teamId]);

  // Conversations live in the 对话 page now. Old links (a requirement's
  // 需求原文, ?node=…&thread=…) open there.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const linkedNode = q.get("node");
    if (linkedNode)
      navigate(codexChatPath(linkedNode, q.get("thread") ?? undefined), {
        replace: true,
      });
  }, [navigate]);

  const reloadShareRequests = useCallback(async () => {
    try {
      const [mine, owned] = await Promise.all([
        sessionSharingApi.requests("mine").catch(() => [] as ShareRequest[]),
        sessionSharingApi.requests("owner").catch(() => [] as ShareRequest[]),
      ]);
      setMyPendingNodeIds(
        new Set(
          mine
            .filter(
              (r): r is ShareRequest & { resource_id: string } =>
                r.status === "pending" &&
                !r.session_id &&
                Boolean(r.resource_id),
            )
            .map((r) => r.resource_id),
        ),
      );
      const counts = new Map<string, number>();
      for (const r of owned) {
        if (r.status === "pending" && !r.session_id && r.resource_id) {
          counts.set(r.resource_id, (counts.get(r.resource_id) ?? 0) + 1);
        }
      }
      setOwnerPendingByNode(counts);
    } catch {
      // keep previous state on transient failure
    }
  }, []);

  useEffect(() => {
    if (!isVisible) return;
    void reloadShareRequests();
  }, [isVisible, nodes.length, reloadShareRequests]);

  const canConnect = !!team && team.my_role !== "viewer";

  const isResponsible = (n: CodexNode) =>
    n.mine === true ||
    (n.responsible_user_id != null
      ? n.responsible_user_id === me?.id
      : n.owner_user_id === me?.id);
  const canManage = (n: CodexNode) => isResponsible(n);
  const canUse = (n: CodexNode) =>
    isResponsible(n) || n.shared || n.access !== "none";
  const nodeMenu = (n: CodexNode) => ({
    items: [
      ...(canEnroll && n.can_resume_enrollment
        ? [{ key: "resume", label: t("codexHub.connect.resumeEnrollment") }]
        : []),
      { key: "rename", label: t("codexHub.node.rename") },
      {
        key: "share",
        label: n.shared
          ? t("codexHub.node.makePrivate")
          : t("codexHub.node.makeShared"),
      },
      { key: "permissions", label: t("sessionSharing.allSessions") },
      { key: "responsible", label: t("responsible.menu") },
      ...(n.kind !== "claude"
        ? [{ key: "wecom", label: t("channels.codex.wecom") }]
        : []),
      { key: "token", label: t("codexHub.node.rotateToken") },
      { key: "delete", danger: true, label: t("codexHub.node.delete") },
    ],
    onClick: ({ key }: { key: string }) => {
      if (key === "resume") {
        void refreshEnrollment(n.node_id);
      } else if (key === "rename") {
        setRenaming(n);
      } else if (key === "permissions") {
        setPermissionsNode(n);
      } else if (key === "responsible") {
        setAssigning(n);
      } else if (key === "wecom") {
        setWecomNode(n);
      } else if (key === "share") {
        void codexHubApi
          .updateNode(n.node_id, { name: n.name, shared: !n.shared })
          .then(() => reload(), fail);
      } else if (key === "token") {
        Modal.confirm({
          title: t("codexHub.node.rotateConfirm"),
          onOk: () =>
            codexHubApi.rotateNodeToken(n.node_id).then((res) => {
              setIssuedToken(res.token);
              void reload();
            }, fail),
        });
      } else if (key === "delete") {
        Modal.confirm({
          title: t("codexHub.node.deleteConfirm", { name: n.name }),
          okButtonProps: { danger: true },
          onOk: () =>
            codexHubApi.deleteNode(n.node_id).then(() => reload(), fail),
        });
      }
    },
  });

  const online = nodes.filter((n) => n.online).length;
  const actions = (
    <Space wrap>
      {teams.length > 0 && (
        <Select
          value={teamId ?? undefined}
          onChange={setTeamId}
          style={{ minWidth: 160 }}
          options={teams.map((x) => ({ value: x.team_id, label: x.name }))}
        />
      )}
      {team && (
        <Button icon={<Users size={14} />} onClick={() => setMembersOpen(true)}>
          {t("codexHub.team.members")}
        </Button>
      )}
      {canConnect && (
        <Button
          type="primary"
          icon={<Plus size={14} />}
          loading={connecting}
          onClick={() => setNodeModal(true)}
        >
          {t("codexHub.node.add")}
        </Button>
      )}
    </Space>
  );

  const isNodeMine = useCallback(
    (n: CodexNode): boolean =>
      typeof n.mine === "boolean"
        ? n.mine
        : me?.id != null &&
          (n.responsible_user_id ?? n.owner_user_id) === me.id,
    [me?.id],
  );

  const { mineCount, othersCount, filteredNodes } = useMemo(() => {
    let mine = 0;
    let others = 0;
    for (const n of nodes) {
      if (isNodeMine(n)) mine += 1;
      else others += 1;
    }
    const filtered =
      ownerFilter === "all"
        ? nodes
        : nodes.filter((n) =>
            ownerFilter === "mine" ? isNodeMine(n) : !isNodeMine(n),
          );
    return { mineCount: mine, othersCount: others, filteredNodes: filtered };
  }, [nodes, ownerFilter, isNodeMine]);

  const body =
    !loading && teams.length === 0 ? (
      <EmptyState
        title={t("codexHub.team.emptyTitle")}
        description={t("codexHub.team.emptyHint")}
        actionLabel={t("codexHub.team.create")}
        onAction={() => setTeamModal("create")}
      />
    ) : (
      <div>
        <div className={styles.botSummaryBar}>
          <Segmented
            size="small"
            value={ownerFilter}
            onChange={(val) => setOwnerFilter(val as "all" | "mine" | "others")}
            options={[
              {
                value: "all",
                label: `${t("codexHub.filter.all", "所有")} (${nodes.length})`,
              },
              {
                value: "mine",
                label: `${t("codexHub.filter.mine", "我负责")} (${mineCount})`,
              },
              {
                value: "others",
                label: `${t(
                  "codexHub.filter.others",
                  "其他人负责",
                )} (${othersCount})`,
              },
            ]}
          />
          <Text type="secondary">
            {t("codexHub.machineStatus.summary", {
              online,
              total: nodes.length,
            })}
          </Text>
        </div>
        {loading && nodes.length === 0 ? (
          <div className={styles.botEmptyWrap}>
            <Spin />
          </div>
        ) : filteredNodes.length === 0 ? (
          <div className={styles.botEmptyWrap}>
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={t("codexHub.node.empty")}
            />
          </div>
        ) : (
          <div className={styles.botCardGrid}>
            {filteredNodes.map((n) => {
              const botKind = resolveBotKind(n);
              const meta = botKindMeta(botKind);
              const accent = meta.accent;
              const isMine = isNodeMine(n);
              const stateStyle = n.online
                ? { color: "#52c41a", bg: "rgba(82,196,26,0.12)" }
                : { color: "#8c8c8c", bg: "rgba(140,140,140,0.10)" };
              const teamName = teamNames.get(n.team_id);
              const hostText =
                [n.hostname, n.platform].filter(Boolean).join(" · ") || "-";
              const lastSeenText = n.online
                ? t("codexHub.machineStatus.now")
                : n.last_seen_at
                ? formatServerDateTime(n.last_seen_at, timeZone)
                : "-";
              const responsibleText = t("chat.botOwner", {
                name: n.responsible_name || t("chat.botOwnerUnset"),
              });
              const runnerLabel = t(meta.labelKey);

              return (
                <div
                  key={n.node_id}
                  data-bot-card={n.node_id}
                  className={styles.botCard}
                  style={{ "--bot-accent": accent } as React.CSSProperties}
                >
                  <div
                    className={styles.botCardAccent}
                    style={{ background: meta.gradient }}
                  />

                  <div className={styles.botCardHeader}>
                    <Tooltip title={runnerLabel}>
                      <div
                        className={styles.botCardIcon}
                        style={{
                          color: accent,
                          background: meta.softBg,
                          border: `1px solid ${meta.border}`,
                        }}
                      >
                        <BotKindIcon
                          kind={botKind}
                          size={22}
                          alt={runnerLabel}
                        />
                      </div>
                    </Tooltip>

                    <div className={styles.botCardTitleBlock}>
                      <div className={styles.botCardNameRow}>
                        <div className={styles.botCardName} title={n.name}>
                          {n.name}
                        </div>
                        <ShareBadge shared={n.shared} />
                      </div>
                      <div className={styles.botCardMeta}>
                        <div
                          className={styles.botCardState}
                          style={{
                            color: stateStyle.color,
                            background: stateStyle.bg,
                          }}
                        >
                          <span
                            className={styles.botCardStateDot}
                            style={{ background: stateStyle.color }}
                          />
                          {t(
                            n.online
                              ? "codexHub.machineStatus.online"
                              : "codexHub.machineStatus.offline",
                          )}
                        </div>
                        <BotKindBadge
                          kind={botKind}
                          label={runnerLabel}
                          compact
                        />
                        <Tag
                          bordered={false}
                          color={isMine ? "blue" : "default"}
                          className={styles.botTeamTag}
                        >
                          {t(
                            isMine
                              ? "codexHub.machineStatus.mineBadge"
                              : "codexHub.machineStatus.othersBadge",
                          )}
                        </Tag>
                        {teamName && (
                          <Tag bordered={false} className={styles.botTeamTag}>
                            {teamName}
                          </Tag>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className={styles.botCardDetails}>
                    <div className={styles.botCardDetailItem}>
                      <span className={styles.botCardDetailLabel}>
                        {t("codexHub.machineStatus.owner")}:
                      </span>
                      <span
                        className={styles.botCardDetailValue}
                        title={n.owner_username ?? "-"}
                      >
                        {n.owner_username ?? "-"}
                      </span>
                    </div>
                    <div className={styles.botCardDetailItem}>
                      <span
                        className={styles.botCardDetailValue}
                        title={responsibleText}
                      >
                        {responsibleText}
                      </span>
                    </div>
                    <div className={styles.botCardDetailItem}>
                      <span className={styles.botCardDetailLabel}>
                        {t("codexHub.machineStatus.host")}:
                      </span>
                      <span
                        className={styles.botCardDetailValue}
                        title={hostText}
                      >
                        {hostText}
                      </span>
                    </div>
                    <div className={styles.botCardDetailItem}>
                      <span className={styles.botCardDetailLabel}>
                        {t("codexHub.machineStatus.version")}:
                      </span>
                      <span
                        className={styles.botCardDetailValue}
                        title={n.codex_version ?? "-"}
                      >
                        {n.codex_version ?? "-"}
                      </span>
                    </div>
                    <div className={styles.botCardDetailItem}>
                      <span className={styles.botCardDetailLabel}>
                        {t("codexHub.machineStatus.lastSeen")}:
                      </span>
                      <span
                        className={styles.botCardDetailValue}
                        title={lastSeenText}
                      >
                        {lastSeenText}
                      </span>
                    </div>
                    {n.viewers.length > 0 && (
                      <div
                        className={`${styles.botCardDetailItem} ${styles.botCardDetailFull}`}
                      >
                        <span className={styles.botCardDetailLabel}>
                          {t("codexHub.machineStatus.viewers")}:
                        </span>
                        <span
                          className={styles.botCardDetailValue}
                          title={n.viewers.join(", ")}
                        >
                          {n.viewers.join(", ")}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className={styles.botCardFooter}>
                    {canManage(n) && (
                      <Space size={6}>
                        <Dropdown menu={nodeMenu(n)} trigger={["click"]}>
                          <button
                            type="button"
                            className={styles.botCardActionBtn}
                            aria-label={t("common.more")}
                          >
                            <MoreHorizontal size={14} />
                          </button>
                        </Dropdown>
                        {(ownerPendingByNode.get(n.node_id) ?? 0) > 0 && (
                          <Button
                            size="small"
                            type="link"
                            onClick={() => setPermissionsNode(n)}
                          >
                            {t("codexHub.shareRequest.pendingBadge", {
                              count: ownerPendingByNode.get(n.node_id),
                            })}
                          </Button>
                        )}
                      </Space>
                    )}

                    {canUse(n) ? (
                      <button
                        type="button"
                        className={styles.botCardChatBtn}
                        style={{ color: accent, borderColor: `${accent}55` }}
                        onClick={() =>
                          navigate(
                            codexChatPath(n.node_id, undefined, undefined, {
                              newChat: true,
                            }),
                          )
                        }
                      >
                        <MessageSquare size={13} />
                        {t("codexHub.machineStatus.newChat")}
                        <ChevronRight size={13} />
                      </button>
                    ) : (
                      <button
                        type="button"
                        className={styles.botCardChatBtn}
                        disabled={myPendingNodeIds.has(n.node_id)}
                        onClick={() => {
                          setRequestingNode(n);
                          setRequestReason("");
                        }}
                      >
                        <Share2 size={13} />
                        {myPendingNodeIds.has(n.node_id)
                          ? t("codexHub.shareRequest.applied")
                          : t("codexHub.shareRequest.apply")}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );

  const dialogs = (
    <>
      <TeamModal
        mode={teamModal}
        team={team}
        onClose={() => setTeamModal(null)}
        onSaved={(saved) => {
          setTeamModal(null);
          setTeamId(saved.team_id);
          void reload();
        }}
        onError={fail}
      />
      <NodeModal
        open={nodeModal}
        teamId={teamId}
        defaultName={(() => {
          const os = detectCodexOs();
          const osName =
            os === "windows" ? "Windows" : os === "mac" ? "Mac" : "Linux";
          const who = me?.display_name || me?.username;
          const taken = nodes
            .filter((n) => n.team_id === teamId)
            .map((n) => n.name);
          return uniqueNodeName(who ? `${who} · ${osName}` : osName, taken);
        })()}
        canEnroll={canEnroll}
        onClose={() => setNodeModal(false)}
        onChanged={() => void reload()}
        onError={fail}
      />
      <RenameNodeModal
        node={renaming}
        onClose={() => setRenaming(null)}
        onSaved={() => {
          setRenaming(null);
          void reload();
        }}
        onError={fail}
      />
      {assigning && (
        <ResponsibleModal
          kind="codex"
          targetId={assigning.node_id}
          targetName={assigning.name}
          onClose={() => {
            setAssigning(null);
            void reload();
          }}
        />
      )}
      <Drawer
        open={wecomNode !== null}
        destroyOnHidden
        width={680}
        styles={{ wrapper: { maxWidth: "100vw" } }}
        title={
          wecomNode
            ? `${wecomNode.name} · ${t("channels.codex.wecom")}`
            : t("channels.codex.wecom")
        }
        onClose={() => setWecomNode(null)}
      >
        {wecomNode && <CodexChannelsPanel nodeId={wecomNode.node_id} />}
      </Drawer>
      {permissionsNode && (
        <MachineSessionPermissions
          node={permissionsNode}
          onClose={() => setPermissionsNode(null)}
          onUpdated={() => {
            void reload();
            void reloadShareRequests();
          }}
        />
      )}
      <Modal
        open={requestingNode !== null}
        title={
          requestingNode
            ? t("codexHub.shareRequest.modalTitle", {
                name: requestingNode.name,
              })
            : ""
        }
        confirmLoading={requestSubmitting}
        onCancel={() => setRequestingNode(null)}
        onOk={async () => {
          if (!requestingNode) return;
          setRequestSubmitting(true);
          try {
            await sessionSharingApi.requestMachine(
              requestingNode.node_id,
              requestReason.trim() || undefined,
            );
            message.success(t("codexHub.shareRequest.submitted"));
            setMyPendingNodeIds((prev) => {
              const next = new Set(prev);
              next.add(requestingNode.node_id);
              return next;
            });
            setRequestingNode(null);
            setRequestReason("");
          } catch (err) {
            fail(err);
          } finally {
            setRequestSubmitting(false);
          }
        }}
      >
        <Input.TextArea
          rows={3}
          value={requestReason}
          onChange={(e) => setRequestReason(e.target.value)}
          placeholder={t("codexHub.shareRequest.reasonPlaceholder")}
        />
      </Modal>
      {connectDialogs}
      {team && (
        <MembersDrawer
          open={membersOpen}
          team={team}
          onClose={() => setMembersOpen(false)}
          onEditTeam={() => setTeamModal("edit")}
          onLeft={() => {
            setMembersOpen(false);
            void reload();
          }}
          onError={fail}
        />
      )}
    </>
  );

  if (embedded) {
    return (
      <div className={styles.embedded}>
        <div className={styles.embeddedBar}>{actions}</div>
        <div className={styles.embeddedBody}>{body}</div>
        {dialogs}
      </div>
    );
  }

  return (
    <PageShell
      title={t("pageShell.codexHub.title")}
      subtitle={t("pageShell.codexHub.subtitle")}
      actions={actions}
    >
      {body}
      {dialogs}
    </PageShell>
  );
}

function TeamModal({
  mode,
  team,
  onClose,
  onSaved,
  onError,
}: {
  mode: "create" | "edit" | null;
  team: CodexTeam | null;
  onClose: () => void;
  onSaved: (team: CodexTeam) => void;
  onError: (err: unknown) => void;
}) {
  const { t } = useTranslation();
  const [form] = Form.useForm<{ name: string; description?: string }>();
  useEffect(() => {
    if (mode === "edit" && team) {
      form.setFieldsValue({
        name: team.name,
        description: team.description ?? "",
      });
    } else if (mode === "create") {
      form.resetFields();
    }
  }, [mode, team, form]);
  const submit = async () => {
    const values = await form.validateFields();
    try {
      const saved =
        mode === "edit" && team
          ? await codexHubApi.updateTeam(team.team_id, values)
          : await codexHubApi.createTeam(values);
      onSaved(saved);
    } catch (err) {
      onError(err);
    }
  };
  return (
    <Modal
      open={mode !== null}
      title={
        mode === "edit" ? t("codexHub.team.edit") : t("codexHub.team.create")
      }
      onCancel={onClose}
      onOk={() => void submit()}
      destroyOnClose
    >
      <Form form={form} layout="vertical">
        <Form.Item
          name="name"
          label={t("codexHub.team.name")}
          rules={[{ required: true, max: 64 }]}
        >
          <Input />
        </Form.Item>
        <Form.Item name="description" label={t("codexHub.team.description")}>
          <Input.TextArea autoSize={{ minRows: 2 }} maxLength={500} />
        </Form.Item>
      </Form>
    </Modal>
  );
}

function NodeModal({
  open,
  teamId,
  defaultName,
  canEnroll,
  onClose,
  onChanged,
  onError,
}: {
  open: boolean;
  teamId: string | null;
  defaultName: string;
  canEnroll: boolean;
  onClose: () => void;
  onChanged: () => void;
  onError: (err: unknown) => void;
}) {
  const { t } = useTranslation();
  const [form] = Form.useForm<{
    name: string;
    shared: boolean;
    mode: "quick" | "token";
  }>();
  const isWindows = detectCodexOs() === "windows";
  const [mode, setMode] = useState<"quick" | "token">(
    canEnroll ? "quick" : "token",
  );
  const [botKind, setBotKind] = useState<ConnectBotKind>("codex");
  const [submitting, setSubmitting] = useState(false);
  const [enrollment, setEnrollment] = useState<CodexEnrollment | null>(null);
  const [issuedToken, setIssuedToken] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setEnrollment(null);
      setIssuedToken(null);
      setSubmitting(false);
      return;
    }
    const nextMode = canEnroll ? "quick" : "token";
    setMode(nextMode);
    setEnrollment(null);
    setIssuedToken(null);
    form.setFieldsValue({
      name: defaultName,
      shared: false,
      mode: nextMode,
    });
  }, [open, defaultName, canEnroll, form]);

  const handleQuickEnroll = async () => {
    if (!teamId) return;
    const values = await form.validateFields();
    setSubmitting(true);
    try {
      const next = await codexHubApi.createEnrollment(teamId, {
        name: values.name.trim(),
        shared: Boolean(values.shared),
        ...(botKind !== "codex" ? { kind: botKind } : {}),
      });
      setEnrollment(next);
      onChanged();
    } catch (err) {
      onError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const handleRefreshEnroll = async () => {
    if (!enrollment) return;
    setSubmitting(true);
    try {
      setEnrollment(await codexHubApi.refreshEnrollment(enrollment.node_id));
    } catch (err) {
      onError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateToken = async () => {
    if (!teamId) return;
    const values = await form.validateFields();
    setSubmitting(true);
    try {
      const res = await codexHubApi.createNode(teamId, {
        name: values.name.trim(),
        shared: Boolean(values.shared),
        ...(botKind !== "codex" ? { kind: botKind } : {}),
      });
      setIssuedToken(res.token);
      onChanged();
    } catch (err) {
      onError(err);
    } finally {
      setSubmitting(false);
    }
  };

  const hasResult = enrollment !== null || issuedToken !== null;

  return (
    <Modal
      open={open}
      title={t("codexHub.node.add")}
      width={640}
      onCancel={onClose}
      footer={
        hasResult ? (
          <Button onClick={onClose}>{t("codexHub.done")}</Button>
        ) : null
      }
    >
      {enrollment ? (
        <EnrollmentGuide
          key={enrollment.enrollment_id}
          enrollment={enrollment}
          onOnline={onChanged}
          onRefresh={() => void handleRefreshEnroll()}
          refreshing={submitting}
        />
      ) : issuedToken ? (
        <ConnectGuide token={issuedToken} />
      ) : (
        <Form
          form={form}
          layout="vertical"
          initialValues={{
            name: defaultName,
            shared: false,
            mode: canEnroll ? "quick" : "token",
          }}
        >
          {canEnroll && (
            <Form.Item name="mode" label={t("codexHub.node.connectMode")}>
              <Segmented<"quick" | "token">
                block
                value={mode}
                onChange={(val) => {
                  setMode(val);
                  form.setFieldValue("mode", val);
                }}
                options={[
                  { value: "quick", label: t("codexHub.node.modeQuick") },
                  { value: "token", label: t("codexHub.node.modeToken") },
                ]}
              />
            </Form.Item>
          )}
          <Form.Item
            name="name"
            label={t("codexHub.node.name")}
            rules={[{ required: true, max: 64 }]}
          >
            <Input placeholder={t("codexHub.node.namePlaceholder")} />
          </Form.Item>
          <Form.Item
            name="shared"
            label={t("codexHub.node.shareLabel")}
            valuePropName="checked"
            extra={t("codexHub.node.shareHint")}
          >
            <Switch />
          </Form.Item>

          <div style={{ marginBottom: 14 }}>
            <Segmented<ConnectBotKind>
              block
              value={botKind}
              onChange={setBotKind}
              options={botKindSegmentOptions()}
            />
          </div>

          {mode === "quick" && canEnroll ? (
            isWindows ? (
              <div
                style={{ display: "flex", flexDirection: "column", gap: 12 }}
              >
                <InstallerDownload
                  botKind={botKind}
                  prepare={async () => {
                    if (!teamId) throw new Error("No team selected");
                    const values = await form.validateFields();
                    const issued = await codexHubApi.createEnrollment(teamId, {
                      name: values.name.trim(),
                      shared: Boolean(values.shared),
                      kind: botKind,
                    });
                    onChanged();
                    return {
                      credential: issued.code,
                      enrollment_id: issued.enrollment_id,
                    };
                  }}
                />
              </div>
            ) : (
              <Button
                type="primary"
                size="large"
                block
                loading={submitting}
                onClick={() => void handleQuickEnroll()}
              >
                {t("codexHub.node.startQuickConnect")}
              </Button>
            )
          ) : (
            <Button
              type="primary"
              size="large"
              block
              loading={submitting}
              onClick={() => void handleCreateToken()}
            >
              {t("codexHub.node.generateToken")}
            </Button>
          )}
        </Form>
      )}
    </Modal>
  );
}

function RenameNodeModal({
  node,
  onClose,
  onSaved,
  onError,
}: {
  node: CodexNode | null;
  onClose: () => void;
  onSaved: () => void;
  onError: (err: unknown) => void;
}) {
  const { t } = useTranslation();
  const [form] = Form.useForm<{ name: string }>();
  const submit = async () => {
    if (!node) return;
    const { name } = await form.validateFields();
    try {
      await codexHubApi.updateNode(node.node_id, {
        name: name.trim(),
        shared: node.shared,
      });
      onSaved();
    } catch (err) {
      onError(err);
    }
  };
  return (
    <Modal
      open={node !== null}
      title={t("codexHub.node.rename")}
      onCancel={onClose}
      onOk={() => void submit()}
      destroyOnHidden
    >
      <Form
        form={form}
        layout="vertical"
        initialValues={{ name: node?.name }}
        onFinish={() => void submit()}
      >
        <Form.Item
          name="name"
          label={t("codexHub.node.name")}
          extra={t("codexHub.node.renameHint")}
          rules={[{ required: true, whitespace: true, max: 64 }]}
        >
          <Input autoFocus placeholder={t("codexHub.node.namePlaceholder")} />
        </Form.Item>
      </Form>
    </Modal>
  );
}

function MembersDrawer({
  open,
  team,
  onClose,
  onEditTeam,
  onLeft,
  onError,
}: {
  open: boolean;
  team: CodexTeam;
  onClose: () => void;
  onEditTeam: () => void;
  onLeft: () => void;
  onError: (err: unknown) => void;
}) {
  const { t } = useTranslation();
  const myId = useCurrentUser()?.id;
  const [members, setMembers] = useState<CodexMember[]>([]);
  const [candidates, setCandidates] = useState<CodexMemberCandidate[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [role, setRole] = useState<CodexTeamRole>("member");
  const [adding, setAdding] = useState(false);
  const manager = isManager(team.my_role);

  const load = useCallback(async () => {
    try {
      setMembers(await codexHubApi.listMembers(team.team_id));
      if (manager) {
        setCandidates(await codexHubApi.listMemberCandidates(team.team_id));
      }
    } catch (err) {
      onError(err);
    }
  }, [team.team_id, manager, onError]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const roleOptions = useMemo(
    () =>
      (team.my_role === "owner"
        ? (["admin", "member", "viewer"] as const)
        : (["member", "viewer"] as const)
      ).map((r) => ({ value: r, label: t(`codexHub.role.${r}`) })),
    [team.my_role, t],
  );

  const add = async () => {
    if (picked.length === 0) return;
    setAdding(true);
    const failed: string[] = [];
    for (const username of picked) {
      try {
        await codexHubApi.addMember(team.team_id, { username, role });
      } catch (err) {
        failed.push(username);
        onError(err);
      }
    }
    setPicked(failed);
    setAdding(false);
    if (failed.length < picked.length) {
      message.success(
        t("codexHub.team.added", { count: picked.length - failed.length }),
      );
    }
    await load();
  };

  const candidateOptions = candidates.map((c) => ({
    value: c.username,
    label: (
      <span className={styles.candidate}>
        <span>{c.display_name || c.username}</span>
        {c.display_name && (
          <Text type="secondary" className={styles.candidateSub}>
            {c.username}
          </Text>
        )}
        {!c.has_access && (
          <Tooltip title={t("codexHub.team.noAccessHint")}>
            <Tag color="orange" className={styles.candidateTag}>
              {t("codexHub.team.noAccess")}
            </Tag>
          </Tooltip>
        )}
      </span>
    ),
    search: `${c.username} ${c.display_name ?? ""}`.toLowerCase(),
  }));

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width={560}
      title={team.name}
      extra={
        <Space>
          {manager && (
            <Button onClick={onEditTeam}>{t("codexHub.team.edit")}</Button>
          )}
          {team.my_role === "owner" && (
            <Button
              danger
              onClick={() =>
                Modal.confirm({
                  title: t("codexHub.team.deleteConfirm", { name: team.name }),
                  okButtonProps: { danger: true },
                  onOk: () =>
                    codexHubApi.deleteTeam(team.team_id).then(onLeft, onError),
                })
              }
            >
              {t("codexHub.team.delete")}
            </Button>
          )}
        </Space>
      }
    >
      <Paragraph type="secondary">{t("codexHub.team.rolesHint")}</Paragraph>
      {manager && (
        <div className={styles.addMember}>
          <Select
            mode="multiple"
            allowClear
            className={styles.memberPicker}
            value={picked}
            onChange={setPicked}
            options={candidateOptions}
            placeholder={t("codexHub.team.pickUsers")}
            notFoundContent={t("codexHub.team.noCandidates")}
            filterOption={(input, option) =>
              !!option?.search.includes(input.trim().toLowerCase())
            }
            maxTagCount="responsive"
          />
          <Space.Compact>
            <Select
              value={role}
              onChange={setRole}
              options={roleOptions}
              style={{ width: 110 }}
            />
            <Button
              type="primary"
              loading={adding}
              disabled={picked.length === 0}
              onClick={() => void add()}
            >
              {picked.length > 0
                ? t("codexHub.team.addPicked", { count: picked.length })
                : t("codexHub.team.addMember")}
            </Button>
          </Space.Compact>
        </div>
      )}
      <Table<CodexMember>
        rowKey="user_id"
        size="small"
        pagination={false}
        dataSource={members}
        columns={[
          {
            title: t("codexHub.team.user"),
            render: (_, m) => m.display_name || m.username,
          },
          {
            title: t("codexHub.team.role"),
            render: (_, m) =>
              manager &&
              m.role !== "owner" &&
              (team.my_role === "owner" || m.role !== "admin") ? (
                <Select
                  size="small"
                  value={m.role}
                  options={roleOptions}
                  style={{ width: 110 }}
                  onChange={(next) =>
                    void codexHubApi
                      .updateMember(team.team_id, m.user_id, next)
                      .then(load, onError)
                  }
                />
              ) : (
                <Tag>{t(`codexHub.role.${m.role}`)}</Tag>
              ),
          },
          {
            title: "",
            render: (_, m) =>
              m.role !== "owner" &&
              (manager || m.user_id === myId) && (
                <Button
                  size="small"
                  type="link"
                  danger
                  onClick={() =>
                    void codexHubApi
                      .removeMember(team.team_id, m.user_id)
                      .then(m.user_id === myId ? onLeft : load, onError)
                  }
                >
                  {m.user_id === myId
                    ? t("codexHub.team.leave")
                    : t("codexHub.team.remove")}
                </Button>
              ),
          },
        ]}
      />
    </Drawer>
  );
}
