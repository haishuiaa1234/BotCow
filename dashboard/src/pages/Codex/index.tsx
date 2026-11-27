import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Button,
  Drawer,
  Dropdown,
  Empty,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import { Monitor, MoreHorizontal, Plus, Users, Zap } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import {
  codexHubApi,
  detectCodexOs,
  supportsCodexEnrollment,
  type CodexEnrollment,
  type CodexMember,
  type CodexMemberCandidate,
  type CodexNode,
  type CodexTeam,
  type CodexTeamRole,
} from "../../api/modules/codexHub";
import { EmptyState } from "../../components/EmptyState";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import PageShell from "../../layouts/PageShell";
import { apiErrorMessage } from "../../utils/apiError";
import { formatServerDateTime } from "../../utils/formatMessageTime";
import { message } from "@/utils/antdMessage";
import ResponsibleModal from "../../components/ResponsibleModal";
import ConnectGuide, { EnrollmentGuide } from "./ConnectGuide";
import { ShareBadge } from "./MachineSwitcher";
import { codexChatPath } from "./codexChat";
import { useAllCodexNodes } from "./useAllCodexNodes";
import styles from "./index.module.less";

const { Paragraph, Text } = Typography;
const TEAM_KEY = "octop.codexHub.team";

function readPref(): string | null {
  try {
    return localStorage.getItem(TEAM_KEY);
  } catch {
    return null;
  }
}

function writePref(value: string): void {
  try {
    localStorage.setItem(TEAM_KEY, value);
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
  const [teamId, setTeamId] = useState<string | null>(readPref());
  const [teamModal, setTeamModal] = useState<"create" | "edit" | null>(null);
  const [nodeModal, setNodeModal] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [enrollment, setEnrollment] = useState<CodexEnrollment | null>(null);
  const [enrollmentOpen, setEnrollmentOpen] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [renaming, setRenaming] = useState<CodexNode | null>(null);
  const [assigning, setAssigning] = useState<CodexNode | null>(null);
  const me = useCurrentUser();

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

  const canConnect = !!team && team.my_role !== "viewer";
  const canEnroll = supportsCodexEnrollment();
  const onEnrollmentOnline = useCallback(() => void reload(), [reload]);
  const refreshEnrollment = async (nodeId: string) => {
    setConnecting(true);
    try {
      setEnrollment(await codexHubApi.refreshEnrollment(nodeId));
      setEnrollmentOpen(true);
    } catch (err) {
      fail(err);
    } finally {
      setConnecting(false);
    }
  };
  const connectThisMachine = async () => {
    if (!teamId) return;
    if (
      enrollment &&
      nodes.some(
        (n) =>
          n.node_id === enrollment.node_id &&
          n.team_id === teamId &&
          !n.last_seen_at,
      )
    ) {
      setEnrollmentOpen(true);
      return;
    }
    const os = detectCodexOs();
    const osName =
      os === "windows" ? "Windows" : os === "mac" ? "Mac" : "Linux";
    const who = me?.display_name || me?.username || "";
    setConnecting(true);
    try {
      const body = {
        name: uniqueNodeName(
          who ? `${who} · ${osName}` : osName,
          nodes.filter((n) => n.team_id === teamId).map((n) => n.name),
        ),
        shared: !canEnroll,
      };
      if (canEnroll) {
        setEnrollment(await codexHubApi.createEnrollment(teamId, body));
        setEnrollmentOpen(true);
      } else {
        setIssuedToken((await codexHubApi.createNode(teamId, body)).token);
      }
      void reload();
    } catch (err) {
      fail(err);
    } finally {
      setConnecting(false);
    }
  };

  const canManage = (n: CodexNode) =>
    n.owner_user_id === me?.id ||
    isManager(teams.find((x) => x.team_id === n.team_id)?.my_role);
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
      { key: "responsible", label: t("responsible.menu") },
      { key: "token", label: t("codexHub.node.rotateToken") },
      { key: "delete", danger: true, label: t("codexHub.node.delete") },
    ],
    onClick: ({ key }: { key: string }) => {
      if (key === "resume") {
        void refreshEnrollment(n.node_id);
      } else if (key === "rename") {
        setRenaming(n);
      } else if (key === "responsible") {
        setAssigning(n);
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
        <Tooltip title={t("codexHub.connect.quickHint")}>
          <Button
            type="primary"
            icon={<Zap size={14} />}
            loading={connecting}
            onClick={() => void connectThisMachine()}
          >
            {t("codexHub.connect.quick")}
          </Button>
        </Tooltip>
      )}
      {canConnect && (
        <Button icon={<Plus size={14} />} onClick={() => setNodeModal(true)}>
          {t("codexHub.node.add")}
        </Button>
      )}
      <Button onClick={() => setTeamModal("create")}>
        {t("codexHub.team.create")}
      </Button>
    </Space>
  );

  const body =
    !loading && teams.length === 0 ? (
      <EmptyState
        title={t("codexHub.team.emptyTitle")}
        description={t("codexHub.team.emptyHint")}
        actionLabel={t("codexHub.team.create")}
        onAction={() => setTeamModal("create")}
      />
    ) : (
      <Space direction="vertical" style={{ width: "100%" }}>
        <Text type="secondary">
          {t("codexHub.machineStatus.summary", { online, total: nodes.length })}
        </Text>
        <Table<CodexNode>
          rowKey="node_id"
          size="middle"
          loading={loading}
          dataSource={nodes}
          scroll={{ x: 900 }}
          pagination={{ pageSize: 20, hideOnSinglePage: true }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={t("codexHub.node.empty")}
              />
            ),
          }}
          columns={[
            {
              title: t("codexHub.node.title"),
              render: (_, n) => (
                <span className={styles.statusName}>
                  <Monitor size={14} />
                  <Text strong>{n.name}</Text>
                  <ShareBadge shared={n.shared} />
                </span>
              ),
            },
            {
              title: t("codexHub.machineStatus.state"),
              render: (_, n) => (
                <Tag color={n.online ? "success" : "default"}>
                  {t(
                    n.online
                      ? "codexHub.machineStatus.online"
                      : "codexHub.machineStatus.offline",
                  )}
                </Tag>
              ),
            },
            {
              title: t("codexHub.machineStatus.team"),
              render: (_, n) => teamNames.get(n.team_id) ?? "-",
            },
            {
              title: t("codexHub.machineStatus.owner"),
              render: (_, n) => n.owner_username ?? "-",
            },
            {
              title: t("responsible.label"),
              render: (_, n) => n.responsible_name ?? "-",
            },
            {
              title: t("codexHub.machineStatus.host"),
              render: (_, n) =>
                [n.hostname, n.platform].filter(Boolean).join(" · ") || "-",
            },
            {
              title: t("codexHub.machineStatus.version"),
              render: (_, n) => n.codex_version ?? "-",
            },
            {
              title: t("codexHub.machineStatus.lastSeen"),
              render: (_, n) =>
                n.online
                  ? t("codexHub.machineStatus.now")
                  : n.last_seen_at
                  ? formatServerDateTime(n.last_seen_at, timeZone)
                  : "-",
            },
            {
              title: t("codexHub.machineStatus.viewers"),
              render: (_, n) => n.viewers.join(", ") || "-",
            },
            {
              title: t("taskCenter.actions"),
              render: (_, n) =>
                canManage(n) ? (
                  <Dropdown menu={nodeMenu(n)} trigger={["click"]}>
                    <Button
                      size="small"
                      type="text"
                      aria-label={t("common.more")}
                      icon={<MoreHorizontal size={14} />}
                    />
                  </Dropdown>
                ) : null,
            },
          ]}
        />
      </Space>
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
        onClose={() => setNodeModal(false)}
        onCreated={(token) => {
          setNodeModal(false);
          setIssuedToken(token);
          void reload();
        }}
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
            onOnline={onEnrollmentOnline}
            onRefresh={() => void refreshEnrollment(enrollment.node_id)}
            refreshing={connecting}
          />
        )}
      </Modal>
      <Modal
        open={issuedToken !== null}
        title={t("codexHub.node.tokenTitle")}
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
  onClose,
  onCreated,
  onError,
}: {
  open: boolean;
  teamId: string | null;
  onClose: () => void;
  onCreated: (token: string) => void;
  onError: (err: unknown) => void;
}) {
  const { t } = useTranslation();
  const [form] = Form.useForm<{ name: string; shared: boolean }>();
  const submit = async () => {
    if (!teamId) return;
    const values = await form.validateFields();
    try {
      const res = await codexHubApi.createNode(teamId, values);
      form.resetFields();
      onCreated(res.token);
    } catch (err) {
      onError(err);
    }
  };
  return (
    <Modal
      open={open}
      title={t("codexHub.node.add")}
      onCancel={onClose}
      onOk={() => void submit()}
    >
      <Form form={form} layout="vertical" initialValues={{ shared: true }}>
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
      </Form>
    </Modal>
  );
}

/** Appends " 2", " 3", … so quick-connected machines stay distinguishable. */
export function uniqueNodeName(base: string, taken: string[]): string {
  const used = new Set(taken);
  if (!used.has(base)) return base;
  let i = 2;
  while (used.has(`${base} ${i}`)) i += 1;
  return `${base} ${i}`;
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
