import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Button,
  Drawer,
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
import { Monitor, Plus, Share2, Users, Zap } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  codexHubApi,
  detectCodexOs,
  type CodexMember,
  type CodexMemberCandidate,
  type CodexNode,
  type CodexTeam,
  type CodexTeamRole,
} from "../../api/modules/codexHub";
import { EmptyState } from "../../components/EmptyState";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import PageShell from "../../layouts/PageShell";
import { apiErrorMessage } from "../../utils/apiError";
import { message } from "@/utils/antdMessage";
import { discussionDock } from "../Messages/dockStore";
import ResponsibleModal from "../../components/ResponsibleModal";
import ConnectGuide from "./ConnectGuide";
import MachineSwitcher from "./MachineSwitcher";
import type { InitialThread } from "./NodeWorkspace";
import styles from "./index.module.less";

const NodeWorkspace = lazy(() => import("./NodeWorkspace"));
const SharedSessions = lazy(() => import("./SharedSessions"));
const { Paragraph, Text } = Typography;
const TEAM_KEY = "octop.codexHub.team";
const NODE_POLL_MS = 15000;
const EMPTY_NODES: CodexNode[] = [];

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

type View = "machines" | "shared";

/** A thread to open once its machine is selected (after a fork). */
interface PendingOpen {
  nodeId: string;
  thread: InitialThread;
}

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
  const [teams, setTeams] = useState<CodexTeam[]>([]);
  const [teamId, setTeamId] = useState<string | null>(readPref());
  const [nodeList, setNodeList] = useState<{
    teamId: string;
    nodes: CodexNode[];
  }>();
  const pendingNodeList = useRef<{ teamId: string } | null>(null);
  const [nodeId, setNodeId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [teamModal, setTeamModal] = useState<"create" | "edit" | null>(null);
  const [nodeModal, setNodeModal] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [renaming, setRenaming] = useState<CodexNode | null>(null);
  const [assigning, setAssigning] = useState<CodexNode | null>(null);
  const [view, setView] = useState<View>("machines");
  const [focusShare, setFocusShare] = useState<string | null>(null);
  const [pendingOpen, setPendingOpen] = useState<PendingOpen | null>(null);
  const me = useCurrentUser();

  const team = teams.find((x) => x.team_id === teamId) ?? null;
  const visibleTeamId = team?.team_id;
  const nodes =
    nodeList && nodeList.teamId === teamId ? nodeList.nodes : EMPTY_NODES;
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

  const loadNodes = useCallback(
    async (background = false) => {
      if (!teamId || (background && pendingNodeList.current?.teamId === teamId))
        return;
      const request = { teamId };
      pendingNodeList.current = request;
      try {
        const next = await codexHubApi.listNodes(teamId);
        if (pendingNodeList.current !== request) return;
        setNodeList((prev) =>
          prev?.teamId === teamId &&
          JSON.stringify(prev.nodes) === JSON.stringify(next)
            ? prev
            : { teamId, nodes: next },
        );
      } catch (err) {
        if (pendingNodeList.current === request && !background) fail(err);
      } finally {
        if (pendingNodeList.current === request) pendingNodeList.current = null;
      }
    },
    [teamId, fail],
  );

  useEffect(() => {
    void loadTeams();
  }, [loadTeams]);

  useEffect(() => {
    if (teamId) writePref(teamId);
    setNodeId(null);
  }, [teamId]);

  useEffect(() => {
    if (!isVisible || view !== "machines" || !visibleTeamId) return;
    void loadNodes();
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "hidden") void loadNodes(true);
    }, NODE_POLL_MS);
    return () => {
      window.clearInterval(timer);
      pendingNodeList.current = null;
    };
  }, [isVisible, view, visibleTeamId, loadNodes]);

  const canConnect = !!team && team.my_role !== "viewer";

  // A requirement's 需求原文 link: ?team=…&node=…&thread=… opens that thread.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const linkedNode = q.get("node");
    const linkedThread = q.get("thread");
    if (!linkedNode || !linkedThread) return;
    const linkedTeam = q.get("team");
    if (linkedTeam) setTeamId(linkedTeam);
    setPendingOpen({
      nodeId: linkedNode,
      thread: { id: linkedThread, name: null, cwd: null, existing: true },
    });
  }, []);

  useEffect(() => {
    if (pendingOpen && nodes.some((n) => n.node_id === pendingOpen.nodeId)) {
      setNodeId(pendingOpen.nodeId);
      return;
    }
    if (nodeId && nodes.some((n) => n.node_id === nodeId)) return;
    const usable = nodes.filter((n) => n.access !== "none");
    const pick = usable.find((n) => n.online) ?? usable[0];
    if (pick) setNodeId(pick.node_id);
  }, [nodes, nodeId, pendingOpen]);

  const selectNode = (next: string) => {
    if (discussionDock.get()?.target.kind === "codex") discussionDock.close();
    setPendingOpen(null);
    setNodeId(next);
  };
  const connectThisMachine = async () => {
    if (!teamId) return;
    const os = detectCodexOs();
    const osName =
      os === "windows" ? "Windows" : os === "mac" ? "Mac" : "Linux";
    const who = me?.display_name || me?.username || "";
    setConnecting(true);
    try {
      const res = await codexHubApi.createNode(teamId, {
        name: uniqueNodeName(
          who ? `${who} · ${osName}` : osName,
          nodes.map((n) => n.name),
        ),
        shared: true,
      });
      setIssuedToken(res.token);
      setNodeId(res.node.node_id);
      void loadNodes();
    } catch (err) {
      fail(err);
    } finally {
      setConnecting(false);
    }
  };

  const nodeMenu = (n: CodexNode) => ({
    items: [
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
    onClick: ({
      key,
      domEvent,
    }: {
      key: string;
      domEvent: { stopPropagation: () => void };
    }) => {
      domEvent.stopPropagation();
      if (key === "rename") {
        setRenaming(n);
      } else if (key === "responsible") {
        setAssigning(n);
      } else if (key === "share") {
        void codexHubApi
          .updateNode(n.node_id, { name: n.name, shared: !n.shared })
          .then(() => loadNodes(), fail);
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
          onOk: () =>
            codexHubApi.deleteNode(n.node_id).then(() => loadNodes(), fail),
        });
      }
    },
  });

  const viewSwitch = (
    <Segmented<View>
      value={view}
      onChange={setView}
      options={[
        {
          value: "machines",
          label: (
            <span className={styles.tabLabel}>
              <Monitor size={14} />
              <span>{t("codexHub.view.machines")}</span>
            </span>
          ),
        },
        {
          value: "shared",
          label: (
            <span className={styles.tabLabel}>
              <Share2 size={14} />
              <span>{t("codexHub.view.shared")}</span>
            </span>
          ),
        },
      ]}
    />
  );

  const actions = (
    <Space wrap>
      {viewSwitch}
      {view === "machines" && teams.length > 0 && (
        <Select
          value={teamId ?? undefined}
          onChange={setTeamId}
          style={{ minWidth: 160 }}
          options={teams.map((x) => ({ value: x.team_id, label: x.name }))}
        />
      )}
      {view === "machines" && team && (
        <Button icon={<Users size={14} />} onClick={() => setMembersOpen(true)}>
          {t("codexHub.team.members")}
        </Button>
      )}
      {view === "machines" && team && team.my_role !== "viewer" && (
        <Button icon={<Plus size={14} />} onClick={() => setNodeModal(true)}>
          {t("codexHub.node.add")}
        </Button>
      )}
      {view === "machines" && (
        <Button onClick={() => setTeamModal("create")}>
          {t("codexHub.team.create")}
        </Button>
      )}
    </Space>
  );

  const switcher = (
    <MachineSwitcher
      nodes={nodes}
      nodeId={nodeId}
      onSelect={selectNode}
      menuFor={(n) =>
        n.owner_user_id === me?.id || isManager(team?.my_role)
          ? nodeMenu(n)
          : null
      }
      canConnect={canConnect}
      connecting={connecting}
      onConnect={() => void connectThisMachine()}
    />
  );

  const content =
    !loading && teams.length === 0 ? (
      <EmptyState
        title={t("codexHub.team.emptyTitle")}
        description={t("codexHub.team.emptyHint")}
        actionLabel={t("codexHub.team.create")}
        onAction={() => setTeamModal("create")}
      />
    ) : node ? (
      <NodeWorkspace
        key={node.node_id}
        node={node}
        isVisible={isVisible && view === "machines"}
        sidebarTop={switcher}
        initialThread={
          pendingOpen?.nodeId === node.node_id ? pendingOpen.thread : null
        }
        onViewShare={(shareId) => {
          setFocusShare(shareId);
          setView("shared");
        }}
      />
    ) : (
      <div className={styles.app}>
        <aside className={styles.sidebar}>{switcher}</aside>
        <main className={styles.appMain}>
          <div className={styles.workspaceEmpty}>
            <Empty
              description={
                nodes.length === 0
                  ? t("codexHub.node.empty")
                  : t("codexHub.node.pick")
              }
            >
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
            </Empty>
          </div>
        </main>
      </div>
    );

  const body = (
    <>
      <div
        className={view === "machines" ? styles.viewPane : styles.paneHidden}
      >
        <Suspense fallback={<Spin />}>{content}</Suspense>
      </div>
      {view === "shared" && (
        <div className={styles.viewPane}>
          <Suspense fallback={<Spin />}>
            <SharedSessions
              teams={teams}
              focusShareId={focusShare}
              onForked={(result) => {
                setPendingOpen({
                  nodeId: result.node_id,
                  thread: {
                    id: result.thread_id,
                    name: result.name,
                    cwd: result.cwd,
                  },
                });
                if (result.team_id !== teamId) setTeamId(result.team_id);
                setFocusShare(null);
                setView("machines");
              }}
            />
          </Suspense>
        </div>
      )}
    </>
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
      <RenameNodeModal
        node={renaming}
        onClose={() => setRenaming(null)}
        onSaved={() => {
          setRenaming(null);
          void loadNodes();
        }}
        onError={fail}
      />
      {assigning && (
        <ResponsibleModal
          kind="codex"
          targetId={assigning.node_id}
          targetName={assigning.name}
          onClose={() => setAssigning(null)}
        />
      )}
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
