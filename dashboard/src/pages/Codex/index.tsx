import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Button,
  Drawer,
  Dropdown,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from "antd";
import { MoreHorizontal, Plus, Users, Zap } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  codexHubApi,
  detectCodexOs,
  type CodexMember,
  type CodexNode,
  type CodexTeam,
  type CodexTeamRole,
} from "../../api/modules/codexHub";
import { EmptyState } from "../../components/EmptyState";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import PageShell from "../../layouts/PageShell";
import { apiErrorMessage } from "../../utils/apiError";
import { message } from "@/utils/antdMessage";
import ConnectGuide from "./ConnectGuide";
import NodeWorkspace from "./NodeWorkspace";
import styles from "./index.module.less";

const { Text, Paragraph } = Typography;
const TEAM_KEY = "octop.codexHub.team";
const NODE_POLL_MS = 15000;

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

export default function CodexHubPage() {
  const { t } = useTranslation();
  const [teams, setTeams] = useState<CodexTeam[]>([]);
  const [teamId, setTeamId] = useState<string | null>(readPref());
  const [nodes, setNodes] = useState<CodexNode[]>([]);
  const [nodeId, setNodeId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [teamModal, setTeamModal] = useState<"create" | "edit" | null>(null);
  const [nodeModal, setNodeModal] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const me = useCurrentUser();

  const team = teams.find((x) => x.team_id === teamId) ?? null;
  const node = nodes.find((x) => x.node_id === nodeId) ?? null;
  const fail = useCallback(
    (err: unknown) =>
      message.error(apiErrorMessage(err, t("codexHub.failed"), t)),
    [t],
  );

  const loadTeams = useCallback(async () => {
    try {
      const list = await codexHubApi.listTeams();
      setTeams(list);
      setTeamId((cur) =>
        cur && list.some((x) => x.team_id === cur)
          ? cur
          : list[0]?.team_id ?? null,
      );
    } catch (err) {
      fail(err);
    } finally {
      setLoading(false);
    }
  }, [fail]);

  const loadNodes = useCallback(async () => {
    if (!teamId) {
      setNodes([]);
      return;
    }
    try {
      setNodes(await codexHubApi.listNodes(teamId));
    } catch (err) {
      fail(err);
    }
  }, [teamId, fail]);

  useEffect(() => {
    void loadTeams();
  }, [loadTeams]);

  useEffect(() => {
    if (teamId) writePref(teamId);
    setNodeId(null);
    void loadNodes();
    const timer = setInterval(() => void loadNodes(), NODE_POLL_MS);
    return () => clearInterval(timer);
  }, [teamId, loadNodes]);

  const canConnect = !!team && team.my_role !== "viewer";
  const connectThisMachine = async () => {
    if (!teamId) return;
    const os = detectCodexOs();
    const osName =
      os === "windows" ? "Windows" : os === "mac" ? "Mac" : "Linux";
    const who = me?.display_name || me?.username || "";
    setConnecting(true);
    try {
      const res = await codexHubApi.createNode(teamId, {
        name: who ? `${who} · ${osName}` : osName,
        shared: true,
      });
      setIssuedToken(res.token);
      void loadNodes();
    } catch (err) {
      fail(err);
    } finally {
      setConnecting(false);
    }
  };

  const nodeMenu = (n: CodexNode) => ({
    items: [
      {
        key: "share",
        label: n.shared
          ? t("codexHub.node.makePrivate")
          : t("codexHub.node.makeShared"),
      },
      { key: "token", label: t("codexHub.node.rotateToken") },
      { key: "delete", danger: true, label: t("codexHub.node.delete") },
    ],
    onClick: ({
      key,
      domEvent,
    }: {
      key: string;
      domEvent: { stopPropagation: () => void };
    }) => {
      domEvent.stopPropagation();
      if (key === "share") {
        void codexHubApi
          .updateNode(n.node_id, { name: n.name, shared: !n.shared })
          .then(loadNodes, fail);
      } else if (key === "token") {
        Modal.confirm({
          title: t("codexHub.node.rotateConfirm"),
          onOk: () =>
            codexHubApi.rotateNodeToken(n.node_id).then((res) => {
              setIssuedToken(res.token);
              void loadNodes();
            }, fail),
        });
      } else if (key === "delete") {
        Modal.confirm({
          title: t("codexHub.node.deleteConfirm", { name: n.name }),
          okButtonProps: { danger: true },
          onOk: () => codexHubApi.deleteNode(n.node_id).then(loadNodes, fail),
        });
      }
    },
  });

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
      {team && team.my_role !== "viewer" && (
        <Button icon={<Plus size={14} />} onClick={() => setNodeModal(true)}>
          {t("codexHub.node.add")}
        </Button>
      )}
      <Button
        type={canConnect ? "default" : "primary"}
        onClick={() => setTeamModal("create")}
      >
        {t("codexHub.team.create")}
      </Button>
      {canConnect && (
        <Button
          type="primary"
          icon={<Zap size={14} />}
          loading={connecting}
          onClick={() => void connectThisMachine()}
        >
          {t("codexHub.connect.quick")}
        </Button>
      )}
    </Space>
  );

  return (
    <PageShell
      title={t("pageShell.codexHub.title")}
      subtitle={t("pageShell.codexHub.subtitle")}
      actions={actions}
    >
      {!loading && teams.length === 0 ? (
        <EmptyState
          title={t("codexHub.team.emptyTitle")}
          description={t("codexHub.team.emptyHint")}
          actionLabel={t("codexHub.team.create")}
          onAction={() => setTeamModal("create")}
        />
      ) : (
        <div className={styles.layout}>
          <div className={styles.nodeColumn}>
            <div className={styles.columnHead}>
              <Text strong>{t("codexHub.node.title")}</Text>
            </div>
            {nodes.length === 0 && (
              <Text type="secondary" className={styles.hint}>
                {t("codexHub.node.empty")}
              </Text>
            )}
            {nodes.map((n) => (
              <div
                key={n.node_id}
                className={
                  n.node_id === nodeId
                    ? `${styles.nodeCard} ${styles.nodeActive}`
                    : styles.nodeCard
                }
                onClick={() => n.access !== "none" && setNodeId(n.node_id)}
              >
                <div className={styles.nodeHead}>
                  <span
                    className={n.online ? styles.dotOnline : styles.dotOffline}
                  />
                  <Text strong ellipsis className={styles.nodeName}>
                    {n.name}
                  </Text>
                  {(n.access === "operate" || isManager(team?.my_role)) && (
                    <Dropdown menu={nodeMenu(n)} trigger={["click"]}>
                      <Button
                        size="small"
                        type="text"
                        icon={<MoreHorizontal size={14} />}
                        onClick={(e) => e.stopPropagation()}
                      />
                    </Dropdown>
                  )}
                </div>
                <Text type="secondary" className={styles.nodeMeta}>
                  {n.owner_username}
                  {n.hostname ? ` · ${n.hostname}` : ""}
                </Text>
                <Space size={4} wrap>
                  <Tag>
                    {n.shared
                      ? t("codexHub.node.shared")
                      : t("codexHub.node.private")}
                  </Tag>
                  {n.access !== "none" && (
                    <Tag>{t(`codexHub.access.${n.access}`)}</Tag>
                  )}
                  {n.codex_version && <Tag>{n.codex_version}</Tag>}
                </Space>
                {n.viewers.length > 0 && (
                  <Text type="secondary" className={styles.nodeMeta}>
                    {t("codexHub.node.viewers", {
                      names: n.viewers.join(", "),
                    })}
                  </Text>
                )}
              </div>
            ))}
          </div>
          <div className={styles.main}>
            {node ? (
              <NodeWorkspace key={node.node_id} node={node} />
            ) : (
              <div className={styles.workspaceEmpty}>
                <Text type="secondary">{t("codexHub.node.pick")}</Text>
              </div>
            )}
          </div>
        </div>
      )}

      <TeamModal
        mode={teamModal}
        team={team}
        onClose={() => setTeamModal(null)}
        onSaved={(saved) => {
          setTeamModal(null);
          setTeamId(saved.team_id);
          void loadTeams();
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
          void loadNodes();
        }}
        onError={fail}
      />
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
            void loadTeams();
          }}
          onError={fail}
        />
      )}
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
  const [username, setUsername] = useState("");
  const [role, setRole] = useState<CodexTeamRole>("member");
  const manager = isManager(team.my_role);

  const load = useCallback(async () => {
    try {
      setMembers(await codexHubApi.listMembers(team.team_id));
    } catch (err) {
      onError(err);
    }
  }, [team.team_id, onError]);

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
    if (!username.trim()) return;
    try {
      await codexHubApi.addMember(team.team_id, {
        username: username.trim(),
        role,
      });
      setUsername("");
      await load();
    } catch (err) {
      onError(err);
    }
  };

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
        <Space.Compact className={styles.addMember}>
          <Input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder={t("codexHub.team.usernamePlaceholder")}
            onPressEnter={() => void add()}
          />
          <Select
            value={role}
            onChange={setRole}
            options={roleOptions}
            style={{ width: 120 }}
          />
          <Button type="primary" onClick={() => void add()}>
            {t("codexHub.team.addMember")}
          </Button>
        </Space.Compact>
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
