import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Alert,
  Collapse,
  Drawer,
  Form,
  Input,
  InputNumber,
  Select,
  Spin,
  Switch,
} from "antd";
import { message } from "@/utils/antdMessage";

import { request } from "../../../api/request";
import {
  teamsApi,
  type AvailableBotNode,
  type TeamHostMode,
  type TeamOrchestrationMode,
  type TeamRecord,
  type TeamTemplateFile,
} from "../../../api/modules/teams";
import { octopAgentsApi } from "../../../api/modules/octopAgents";
import {
  avatarPickerStyles,
  expertPresetSrc,
  isUploadedAvatarUrl,
  ResourceAvatarPicker,
  splitExpertAvatarUrl,
  TEAM_AVATAR_PRESETS,
} from "../../../components/AvatarPicker";
import { TextAssistBar } from "../../../components/TextAssistBar";
import { ResourceVisibilityFormItem } from "../../../components/ResourceVisibilityFields";
import type { ResourceVisibilityMode } from "../../../api/modules/userGroups";
import type { OctopAgent } from "../../../context/AgentContext";
import { useAgentFormResources } from "../../../hooks/useAgentFormResources";
import { apiErrorMessage } from "../../../utils/apiError";
import {
  buildModelSelectOptions,
  defaultModelFromForm,
  defaultModelToForm,
  MODEL_AUTO_VALUE,
} from "../../../utils/modelOptions";
import { TEAM_AVATAR_URL, TEAM_ICON_NAME } from "../../../utils/teamAgent";
import ExpertAgentAvatar from "../../Chat/components/ExpertAgentAvatar";
import {
  buildBackendSpec,
  DEFAULT_BACKEND,
  ensureBubblewrapAfterProbe,
  ensureBwrapMessage,
  ensureBwrapToastKind,
  parseBackendSpec,
  probeRootDir,
  rootDirProbeMessage,
  createWorkspaceSelection,
  shouldProbeRootDir,
  shouldProbeWorkspaceDir,
  validatePathMappings,
  type PathMapping,
} from "./agentBackendForm";
import AgentBackendFields from "./AgentBackendFields";
import { metaForFile } from "./iconForName";
import TeamMemberPicker, {
  mergeTeamPickerBots,
  mergeTeamPickerExperts,
  selectedBotIds,
  selectedRosterIds,
  TeamBotPicker,
  type TeamBotOption,
  type TeamMemberOption,
} from "./TeamMemberPicker";
import styles from "../index.module.less";
import ShareTargetsField from "./ShareTargetsField";

interface TeamDrawerProps {
  open: boolean;
  mode: "create" | "edit";
  team?: OctopAgent | null;
  experts: OctopAgent[];
  onClose: () => void;
  onSaved: (team: TeamRecord) => void;
  /** Edit mode: sample icon / upload already persisted; refresh the team card. */
  onIconUrlChange?: (agentId: string, iconUrl: string) => void;
}

interface TeamFormValues {
  name: string;
  description?: string;
  default_model: string;
  welcome_message?: string;
  is_shared: boolean;
  shared_user_ids: number[];
  shared_role_ids: string[];
  member_ids: string[];
  bot_member_ids: string[];
  host_mode: TeamHostMode;
  host_ref_id?: string | null;
  host_instructions?: string;
  orchestration_mode: TeamOrchestrationMode;
  orca_default_worktree?: boolean;
  orca_max_retries?: number;
  orca_require_approval?: boolean;
  backend_choice: string;
  composite_default?: string;
  root_dir?: string;
  workspace_dir?: string;
  workspace_dir_auto?: string;
}

export default function TeamDrawer({
  open,
  mode,
  team,
  experts,
  onClose,
  onSaved,
  onIconUrlChange,
}: TeamDrawerProps) {
  const { t } = useTranslation();
  const [form] = Form.useForm<TeamFormValues>();
  const { models, modelsLoading, backends, backendsLoading } =
    useAgentFormResources(open);
  const [submitting, setSubmitting] = useState(false);
  const [visibility, setVisibility] = useState<ResourceVisibilityMode>("owner");
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [pathMappings, setPathMappings] = useState<PathMapping[]>([]);
  const [templateFiles, setTemplateFiles] = useState<TeamTemplateFile[]>([]);
  const [templateLoading, setTemplateLoading] = useState(false);
  const [availableBots, setAvailableBots] = useState<AvailableBotNode[]>([]);
  const [botsLoading, setBotsLoading] = useState(false);
  const [rosterExtras, setRosterExtras] = useState<TeamMemberOption[]>([]);
  const [botExtras, setBotExtras] = useState<TeamBotOption[]>([]);
  const [iconUrl, setIconUrl] = useState<string | null>(TEAM_AVATAR_URL);
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const iconTouchedRef = useRef(false);
  const pickerExperts = useMemo(
    () => mergeTeamPickerExperts(experts, rosterExtras),
    [experts, rosterExtras],
  );
  const pickerBots = useMemo(
    () => mergeTeamPickerBots(availableBots, botExtras),
    [availableBots, botExtras],
  );
  const backendChoice =
    Form.useWatch("backend_choice", form) ?? DEFAULT_BACKEND;
  const hostMode =
    (Form.useWatch("host_mode", form) as TeamHostMode | undefined) ??
    "dedicated";
  const orchestrationMode =
    (Form.useWatch("orchestration_mode", form) as
      | TeamOrchestrationMode
      | undefined) ?? "conversational";

  useEffect(() => {
    if (!open) {
      iconTouchedRef.current = false;
      setRosterExtras([]);
      setBotExtras([]);
      setPathMappings([]);
      return;
    }
    iconTouchedRef.current = false;
    if (mode === "edit" && team) {
      setVisibility(team.visibility ?? (team.is_shared ? "all" : "owner"));
      setGroupIds(team.group_ids ?? []);
      form.setFieldsValue({
        name: team.name,
        description: team.description ?? "",
        default_model: defaultModelToForm(team.default_model),
        welcome_message: team.welcome_message ?? "",
        is_shared: team.is_shared === true,
        shared_user_ids: team.shared_user_ids ?? [],
        shared_role_ids: team.shared_role_ids ?? [],
        member_ids: team.member_ids ?? [],
        bot_member_ids: [],
        host_mode: "dedicated",
        host_ref_id: null,
        host_instructions: "",
        orchestration_mode: "conversational",
        orca_default_worktree: true,
        orca_max_retries: 1,
        orca_require_approval: false,
        backend_choice: DEFAULT_BACKEND,
        composite_default: DEFAULT_BACKEND,
        root_dir: undefined,
        workspace_dir: "",
      });
      setPathMappings([]);
      setIconUrl(team.icon_url?.trim() || TEAM_AVATAR_URL);
      setAvatarFile(null);
      let cancelled = false;
      void request<{
        config?: { backend?: unknown; workspace_dir?: unknown };
      }>(`/agents/${team.agent_id}`)
        .then((detail) => {
          if (cancelled) return;
          const cfg = detail.config ?? {};
          const parsed = parseBackendSpec(cfg.backend);
          const workspace =
            typeof cfg.workspace_dir === "string" ? cfg.workspace_dir : "";
          setPathMappings(parsed.pathMappings);
          form.setFieldsValue({
            backend_choice: parsed.backendChoice,
            composite_default: parsed.compositeDefault,
            root_dir: parsed.rootDir,
            workspace_dir: workspace,
          });
        })
        .catch(() => {
          if (!cancelled) setPathMappings([]);
        });
      void teamsApi
        .get(team.agent_id)
        .then((record) => {
          if (cancelled) return;
          setVisibility(
            record.visibility ?? (record.is_shared ? "all" : "owner"),
          );
          setGroupIds(record.group_ids ?? []);
          form.setFieldsValue({
            name: record.name,
            description: record.description ?? "",
            default_model: defaultModelToForm(record.default_model),
            welcome_message: record.welcome_message ?? "",
            is_shared: record.is_shared,
            shared_user_ids: record.shared_user_ids ?? [],
            shared_role_ids: record.shared_role_ids ?? [],
            member_ids: record.members.map((member) => member.agent_id),
            bot_member_ids: record.bot_member_ids ?? [],
            host_mode: record.host_mode ?? "dedicated",
            host_ref_id: record.host_ref_id ?? null,
            host_instructions: record.host_instructions ?? "",
            orchestration_mode: record.orchestration_mode ?? "conversational",
            orca_default_worktree:
              record.orchestration_config?.default_worktree ?? true,
            orca_max_retries: record.orchestration_config?.max_retries ?? 1,
            orca_require_approval:
              record.orchestration_config?.require_approval ?? false,
          });
          if (!iconTouchedRef.current) {
            setIconUrl(record.icon_url?.trim() || TEAM_AVATAR_URL);
          }
          setRosterExtras(
            record.members.map((member) => ({
              agent_id: member.agent_id,
              name: member.name,
              color: member.color,
              icon_name: member.icon_name,
              icon_url: member.icon_url,
              kind: "expert",
              is_shared: member.is_shared,
            })),
          );
          setBotExtras(
            (record.bot_members ?? []).map((bot) => ({
              node_id: bot.node_id,
              name: bot.name,
              online: bot.online,
              platform: bot.platform,
            })),
          );
        })
        .catch(() => {
          if (!cancelled) {
            setRosterExtras([]);
            setBotExtras([]);
          }
        });
      return () => {
        cancelled = true;
      };
    }
    setVisibility("owner");
    setGroupIds([]);
    form.setFieldsValue({
      name: "",
      description: "",
      default_model: MODEL_AUTO_VALUE,
      welcome_message: t("experts.teams.welcomeDefault"),
      is_shared: false,
      shared_user_ids: [],
      shared_role_ids: [],
      member_ids: [],
      bot_member_ids: [],
      host_mode: "dedicated",
      host_ref_id: null,
      host_instructions: "",
      orchestration_mode: "conversational",
      orca_default_worktree: true,
      orca_max_retries: 1,
      orca_require_approval: false,
      backend_choice: DEFAULT_BACKEND,
      composite_default: DEFAULT_BACKEND,
      root_dir: undefined,
      workspace_dir: "",
      workspace_dir_auto: "",
    });
    setPathMappings([]);
    setIconUrl(TEAM_AVATAR_URL);
    setAvatarFile(null);
    setRosterExtras([]);
    setBotExtras([]);
  }, [form, mode, open, t, team]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setTemplateLoading(true);
    teamsApi
      .templateFiles()
      .then((files) => {
        if (!cancelled) setTemplateFiles(files);
      })
      .catch(() => {
        if (!cancelled) setTemplateFiles([]);
      })
      .finally(() => {
        if (!cancelled) setTemplateLoading(false);
      });
    if (typeof teamsApi.availableBots === "function") {
      setBotsLoading(true);
      teamsApi
        .availableBots()
        .then((bots) => {
          if (!cancelled) setAvailableBots(Array.isArray(bots) ? bots : []);
        })
        .catch(() => {
          if (!cancelled) setAvailableBots([]);
        })
        .finally(() => {
          if (!cancelled) setBotsLoading(false);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [open]);

  const hasNoModels = !modelsLoading && models.length === 0;
  const blocked = submitting || hasNoModels;
  const { imageUrl, presetId } = splitExpertAvatarUrl(iconUrl);

  const addPathMapping = () =>
    setPathMappings((prev) => [...prev, { path: "", backend: "" }]);
  const removePathMapping = (index: number) =>
    setPathMappings((prev) => prev.filter((_, i) => i !== index));
  const updatePathMapping = (
    index: number,
    field: keyof PathMapping,
    value: string,
  ) =>
    setPathMappings((prev) =>
      prev.map((mapping, i) =>
        i === index ? { ...mapping, [field]: value } : mapping,
      ),
    );

  const handleSubmit = async () => {
    let values: TeamFormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    if (mode === "create" && values.backend_choice === "composite") {
      const pathError = validatePathMappings(pathMappings, t);
      if (pathError) {
        message.error(pathError);
        return;
      }
    }
    if (
      mode === "create" &&
      shouldProbeRootDir(values.backend_choice, values.root_dir)
    ) {
      const probe = await probeRootDir(values.root_dir ?? "/");
      if (!probe.ok) {
        message.error(
          `${rootDirProbeMessage(probe, t)}\n${t(
            "experts.rootDirProbe.guidance",
          )}`,
        );
        return;
      }
    }
    const autoWorkspaceDir =
      mode === "create" ? form.getFieldValue("workspace_dir_auto") : undefined;
    const workspaceSelection =
      mode === "create"
        ? createWorkspaceSelection({
            backendChoice: values.backend_choice,
            rootDir: values.root_dir,
            workspaceDir: values.workspace_dir,
            autoWorkspaceDir,
          })
        : { workspaceDir: undefined, agentId: undefined };
    const workspaceDir = workspaceSelection.workspaceDir;
    if (
      workspaceDir &&
      shouldProbeWorkspaceDir(
        values.backend_choice,
        workspaceDir,
        autoWorkspaceDir,
      )
    ) {
      const probe = await probeRootDir(workspaceDir);
      if (!probe.ok) {
        message.error(
          `${rootDirProbeMessage(probe, t)}\n${t(
            "experts.rootDirProbe.guidance",
          )}`,
        );
        return;
      }
    }
    const body = {
      name: values.name.trim(),
      description: values.description?.trim() || null,
      default_model: defaultModelFromForm(values.default_model),
      icon_name: TEAM_ICON_NAME,
      icon_url: avatarFile
        ? TEAM_AVATAR_URL
        : iconUrl?.trim() || TEAM_AVATAR_URL,
      welcome_message: values.welcome_message?.trim() || null,
      is_shared: visibility !== "owner",
      visibility,
      group_ids: visibility === "groups" ? groupIds : [],
      shared_user_ids: values.shared_user_ids,
      shared_role_ids: values.shared_role_ids,
      member_ids: selectedRosterIds(values.member_ids, pickerExperts),
      ...(selectedBotIds(values.bot_member_ids, pickerBots).length ||
      mode === "edit"
        ? { bot_member_ids: selectedBotIds(values.bot_member_ids, pickerBots) }
        : {}),
      ...(values.host_mode && values.host_mode !== "dedicated"
        ? {
            host_mode: values.host_mode,
            host_ref_id: values.host_ref_id ?? null,
          }
        : mode === "edit"
        ? { host_mode: "dedicated" as TeamHostMode, host_ref_id: null }
        : {}),
      ...(values.host_instructions?.trim() || mode === "edit"
        ? { host_instructions: values.host_instructions ?? "" }
        : {}),
      orchestration_mode: values.orchestration_mode ?? "conversational",
      orchestration_config:
        values.orchestration_mode === "orca_dag"
          ? {
              mode: "orca_dag" as const,
              default_worktree: values.orca_default_worktree ?? true,
              max_retries: values.orca_max_retries ?? 1,
              require_approval: values.orca_require_approval ?? false,
            }
          : { mode: "conversational" as const },
    };
    const backendSpec = buildBackendSpec(
      values.backend_choice,
      values.composite_default ?? DEFAULT_BACKEND,
      pathMappings,
      values.root_dir,
    );
    setSubmitting(true);
    let bwrapToast: { kind: "success" | "warning"; text: string } | null = null;
    try {
      if (
        mode === "create" &&
        shouldProbeRootDir(values.backend_choice, values.root_dir)
      ) {
        const bwrap = await ensureBubblewrapAfterProbe();
        const kind = ensureBwrapToastKind(bwrap.status);
        if (kind !== "none") {
          bwrapToast = { kind, text: ensureBwrapMessage(bwrap, t) };
        }
      }
      const saved =
        mode === "edit" && team
          ? await teamsApi.update(team.agent_id, body)
          : await teamsApi.create({
              ...body,
              name: body.name,
              member_ids: body.member_ids,
              ...(workspaceSelection.agentId
                ? { agent_id: workspaceSelection.agentId }
                : {}),
              config: {
                backend: backendSpec,
                ...(workspaceDir ? { workspace_dir: workspaceDir } : {}),
              },
            });
      if (avatarFile) {
        try {
          const result = await octopAgentsApi.uploadAvatar(
            saved.agent_id,
            avatarFile,
          );
          saved.icon_url = result.icon_url;
        } catch {
          message.warning(t("experts.teams.avatarUploadLater"));
        }
      }
      message.success(
        mode === "edit"
          ? t("experts.teams.updated")
          : t("experts.teams.created"),
      );
      if (bwrapToast?.kind === "success") {
        message.success(bwrapToast.text);
      } else if (bwrapToast?.kind === "warning") {
        message.warning(bwrapToast.text);
      }
      onSaved(saved);
    } catch (err: unknown) {
      message.error(apiErrorMessage(err, t("experts.createFailed"), t));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Drawer
      title={
        mode === "edit"
          ? t("experts.teams.editTitle")
          : t("experts.teams.createTitle")
      }
      open={open}
      onClose={onClose}
      width={600}
      destroyOnHidden
      footer={
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <button className={styles.drawerCancelBtn} onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button
            className={styles.drawerSaveBtn}
            onClick={() => void handleSubmit()}
            disabled={blocked}
            title={hasNoModels ? t("experts.noModelsWarning") : undefined}
          >
            {submitting
              ? t("experts.creating")
              : mode === "edit"
              ? t("common.save")
              : t("common.create")}
          </button>
        </div>
      }
    >
      {hasNoModels && (
        <Alert
          type="warning"
          showIcon
          message={t("experts.noModelsWarning")}
          action={
            <a href="/admin/models" style={{ whiteSpace: "nowrap" }}>
              {t("experts.goToAdmin")}
            </a>
          }
          style={{ marginBottom: 16 }}
        />
      )}

      <Form form={form} layout="vertical" size="middle">
        <Form.Item
          label={t("experts.avatar")}
          className={avatarPickerStyles.formItem}
        >
          <ResourceAvatarPicker
            imageUrl={imageUrl}
            presetId={presetId === "team-host" ? null : presetId}
            presets={TEAM_AVATAR_PRESETS}
            disabled={submitting || avatarBusy}
            onPick={(file) => {
              if (mode === "edit" && team) {
                void (async () => {
                  iconTouchedRef.current = true;
                  setAvatarBusy(true);
                  try {
                    const result = await octopAgentsApi.uploadAvatar(
                      team.agent_id,
                      file,
                    );
                    setIconUrl(result.icon_url);
                    setAvatarFile(null);
                    onIconUrlChange?.(team.agent_id, result.icon_url);
                  } catch (err) {
                    message.error(
                      apiErrorMessage(err, t("experts.avatarUploadFailed"), t),
                    );
                    throw err;
                  } finally {
                    setAvatarBusy(false);
                  }
                })();
                return;
              }
              iconTouchedRef.current = true;
              setAvatarFile(file);
              setIconUrl(URL.createObjectURL(file));
            }}
            onSelectPreset={(id) => {
              void (async () => {
                const nextUrl = id ? expertPresetSrc(id) : TEAM_AVATAR_URL;
                const previousUrl = iconUrl;
                iconTouchedRef.current = true;
                setAvatarFile(null);
                setIconUrl(nextUrl);
                if (!(mode === "edit" && team)) return;
                setAvatarBusy(true);
                try {
                  if (isUploadedAvatarUrl(previousUrl)) {
                    try {
                      await octopAgentsApi.deleteAvatar(team.agent_id);
                    } catch {
                      // Preset path still wins when the portrait is saved.
                    }
                  }
                  const saved = await teamsApi.update(team.agent_id, {
                    icon_url: nextUrl,
                  });
                  const applied = saved.icon_url?.trim() || nextUrl;
                  setIconUrl(applied);
                  onIconUrlChange?.(team.agent_id, applied);
                } catch (err) {
                  setIconUrl(previousUrl);
                  message.error(
                    apiErrorMessage(err, t("experts.avatarUploadFailed"), t),
                  );
                } finally {
                  setAvatarBusy(false);
                }
              })();
            }}
            onRemove={
              imageUrl || avatarFile
                ? () => {
                    void (async () => {
                      const previousUrl = iconUrl;
                      iconTouchedRef.current = true;
                      setAvatarFile(null);
                      setIconUrl(TEAM_AVATAR_URL);
                      if (!(mode === "edit" && team)) return;
                      setAvatarBusy(true);
                      try {
                        if (isUploadedAvatarUrl(previousUrl)) {
                          await octopAgentsApi.deleteAvatar(team.agent_id);
                        } else {
                          await teamsApi.update(team.agent_id, {
                            icon_url: TEAM_AVATAR_URL,
                          });
                        }
                        onIconUrlChange?.(team.agent_id, TEAM_AVATAR_URL);
                      } catch (err) {
                        setIconUrl(previousUrl);
                        message.error(
                          apiErrorMessage(
                            err,
                            t("experts.avatarRemoveFailed"),
                            t,
                          ),
                        );
                      } finally {
                        setAvatarBusy(false);
                      }
                    })();
                  }
                : undefined
            }
            renderPreview={({ displayUrl, presetId: selected, hasPhoto }) => (
              <ExpertAgentAvatar
                iconUrl={
                  hasPhoto
                    ? displayUrl
                    : selected
                    ? expertPresetSrc(selected)
                    : iconUrl
                }
                iconName={TEAM_ICON_NAME}
                size={56}
              />
            )}
          />
        </Form.Item>
        <Form.Item
          name="name"
          label={t("experts.agentName")}
          rules={[{ required: true, message: t("experts.pleaseEnterName") }]}
        >
          <Input />
        </Form.Item>
        <Form.Item
          name="description"
          label={t("experts.agentDescription")}
          className={styles.textAssistField}
        >
          <Input.TextArea autoSize={{ minRows: 2, maxRows: 5 }} />
        </Form.Item>
        <ResourceVisibilityFormItem
          allowOwner
          visibility={visibility}
          groupIds={groupIds}
          extra={t("experts.visibilityHint")}
          onChange={(next) => {
            setVisibility(next.visibility);
            setGroupIds(next.visibility === "groups" ? next.groupIds : []);
          }}
        />
        <ShareTargetsField showVisibilityToggle={false} />
        <TextAssistBar
          kind="team.description"
          getName={() => String(form.getFieldValue("name") ?? "")}
          getText={() => String(form.getFieldValue("description") ?? "")}
          onApply={(text) => form.setFieldsValue({ description: text })}
        />
        <Form.Item
          name="welcome_message"
          label={t("experts.welcomeMessageTitle")}
          tooltip={
            mode === "edit"
              ? t("experts.editWelcomeHint")
              : t("experts.createWelcomeHint")
          }
          className={styles.textAssistField}
        >
          <Input.TextArea
            autoSize={{ minRows: 2, maxRows: 5 }}
            placeholder={t("experts.welcomeMessagePlaceholder")}
          />
        </Form.Item>
        <TextAssistBar
          kind="team.welcome_message"
          getName={() => String(form.getFieldValue("name") ?? "")}
          getText={() => String(form.getFieldValue("welcome_message") ?? "")}
          onApply={(text) => form.setFieldsValue({ welcome_message: text })}
        />
        <Form.Item name="default_model" label={t("experts.defaultModelLabel")}>
          <Select
            loading={modelsLoading}
            options={buildModelSelectOptions(
              models,
              t("experts.defaultModelAuto"),
            )}
            placeholder={t("experts.defaultModelPlaceholder")}
            showSearch
            optionFilterProp="label"
          />
        </Form.Item>
        <AgentBackendFields
          backends={backends}
          backendsLoading={backendsLoading}
          backendChoice={backendChoice}
          pathMappings={pathMappings}
          rootDirMode={mode === "edit" ? "edit" : "create"}
          disabled={mode === "edit"}
          onAddPathMapping={addPathMapping}
          onRemovePathMapping={removePathMapping}
          onUpdatePathMapping={updatePathMapping}
        />
        <Form.Item
          name="orchestration_mode"
          label={t("experts.teams.orchestrationMode", "任务编排机制")}
          extra={
            orchestrationMode === "orca_dag"
              ? t(
                  "experts.teams.orchestrationOrcaHint",
                  "Orca 任务图（DAG）：自动拆解依赖关系并行调度，支持 Git Worktree 隔离、任务级重试熔断与单步重跑。",
                )
              : t(
                  "experts.teams.orchestrationConvHint",
                  "对话协同（默认）：主持人按对话上下文动态调度成员，适合开放讨论与轻量协作。",
                )
          }
        >
          <Select
            options={[
              {
                value: "conversational",
                label: t(
                  "experts.teams.orchestrationConversational",
                  "对话协同（默认）",
                ),
              },
              {
                value: "orca_dag",
                label: t(
                  "experts.teams.orchestrationOrcaDag",
                  "Orca 任务图（DAG 并行编排 + Worktree + 熔断重试）",
                ),
              },
            ]}
          />
        </Form.Item>
        {orchestrationMode === "orca_dag" && (
          <div
            style={{
              padding: "10px 12px",
              marginBottom: 16,
              borderRadius: 10,
              background: "var(--bg-subtle, rgba(15, 23, 42, 0.03))",
              border: "1px solid var(--border-subtle, rgba(15, 23, 42, 0.08))",
              display: "flex",
              flexWrap: "wrap",
              gap: 16,
              alignItems: "center",
            }}
          >
            <Form.Item
              name="orca_default_worktree"
              label={t(
                "experts.teams.orcaDefaultWorktree",
                "默认 Git Worktree 隔离",
              )}
              valuePropName="checked"
              style={{ marginBottom: 0 }}
            >
              <Switch size="small" />
            </Form.Item>
            <Form.Item
              name="orca_require_approval"
              label={t(
                "experts.teams.orcaRequireApproval",
                "高危操作 HITL 审批",
              )}
              valuePropName="checked"
              style={{ marginBottom: 0 }}
            >
              <Switch size="small" />
            </Form.Item>
            <Form.Item
              name="orca_max_retries"
              label={t("experts.teams.orcaMaxRetries", "单步重试上限")}
              style={{ marginBottom: 0 }}
            >
              <InputNumber min={0} max={5} size="small" style={{ width: 68 }} />
            </Form.Item>
          </div>
        )}
        <Form.Item name="host_mode" label={t("experts.teams.hostMode")}>
          <Select
            options={[
              {
                value: "dedicated",
                label: t("experts.teams.hostModeDedicated"),
              },
              { value: "agent", label: t("experts.teams.hostModeAgent") },
              { value: "codex", label: t("experts.teams.hostModeCodex") },
            ]}
            onChange={() => form.setFieldValue("host_ref_id", null)}
          />
        </Form.Item>
        {hostMode === "agent" && (
          <Form.Item
            name="host_ref_id"
            label={t("experts.teams.hostAgentLabel")}
            rules={[
              { required: true, message: t("experts.teams.hostRefRequired") },
            ]}
          >
            <Select
              showSearch
              optionFilterProp="label"
              placeholder={t("experts.teams.hostAgentPlaceholder")}
              options={pickerExperts
                .filter((e) => e.kind !== "team")
                .map((e) => ({ value: e.agent_id, label: e.name }))}
            />
          </Form.Item>
        )}
        {hostMode === "codex" && (
          <Form.Item
            name="host_ref_id"
            label={t("experts.teams.hostBotLabel")}
            rules={[
              { required: true, message: t("experts.teams.hostRefRequired") },
            ]}
          >
            <Select
              loading={botsLoading}
              showSearch
              optionFilterProp="label"
              placeholder={t("experts.teams.hostBotPlaceholder")}
              options={availableBots.map((bot) => ({
                value: bot.node_id,
                label: `${bot.name} (${
                  bot.online
                    ? t("experts.teams.botOnline")
                    : t("experts.teams.botOffline")
                })`,
              }))}
            />
          </Form.Item>
        )}
        <Form.Item
          name="host_instructions"
          label={t("experts.teams.hostInstructions")}
        >
          <Input.TextArea
            autoSize={{ minRows: 2, maxRows: 5 }}
            placeholder={t("experts.teams.hostInstructionsPlaceholder")}
          />
        </Form.Item>
        <Form.Item
          name="member_ids"
          label={t("experts.teams.members")}
          extra={t("experts.teams.membersHint")}
          dependencies={["bot_member_ids"]}
          rules={[
            {
              validator: async (_, value: string[]) => {
                const botCount = selectedBotIds(
                  form.getFieldValue("bot_member_ids") as string[] | undefined,
                  pickerBots,
                ).length;
                if (
                  selectedRosterIds(value, pickerExperts).length + botCount <
                  2
                ) {
                  throw new Error(t("experts.teams.membersMin"));
                }
              },
            },
          ]}
        >
          <TeamMemberPicker experts={pickerExperts} />
        </Form.Item>
        <Form.Item
          name="bot_member_ids"
          label={t("experts.teams.botMembers")}
          extra={t("experts.teams.botMembersHint")}
        >
          <TeamBotPicker bots={pickerBots} loading={botsLoading} />
        </Form.Item>
      </Form>

      <div style={{ marginTop: 8 }}>
        <div style={{ fontSize: 13, fontWeight: 500, marginBottom: 8 }}>
          {t("experts.mdFilesTitle")}
        </div>
        <p
          style={{
            fontSize: 12,
            color: "var(--fn-text-tertiary)",
            margin: "0 0 8px",
          }}
        >
          {t("experts.teams.mdFilesHint")}
        </p>
        {templateLoading ? (
          <div style={{ textAlign: "center", padding: "16px 0" }}>
            <Spin size="small" />
          </div>
        ) : (
          <Collapse
            size="small"
            items={templateFiles.map((file) => {
              const meta = metaForFile(file.name, t);
              return {
                key: file.name,
                label: (
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "baseline",
                      gap: 8,
                    }}
                  >
                    <span style={{ fontWeight: 500 }}>{meta.label}</span>
                    <span
                      style={{
                        fontSize: 11,
                        color:
                          "var(--fn-text-quaternary, var(--fn-text-tertiary))",
                      }}
                    >
                      {file.name}
                    </span>
                  </span>
                ),
                children: (
                  <pre
                    style={{
                      fontSize: 12,
                      maxHeight: 200,
                      overflowY: "auto",
                      background: "var(--fn-bg-secondary, #f5f5f5)",
                      padding: 8,
                      borderRadius: 4,
                      margin: 0,
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-word",
                    }}
                  >
                    {file.content}
                  </pre>
                ),
              };
            })}
          />
        )}
      </div>
    </Drawer>
  );
}
