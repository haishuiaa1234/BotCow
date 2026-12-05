import { useEffect, useState } from "react";
import { Dropdown, Input, Modal, Select, Tooltip } from "antd";
import { BookOpen, BookmarkPlus, ClipboardList, Sparkles } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { knowledgeBasesApi } from "../api/modules/knowledgeBases";
import type { KnowledgeBase } from "../api/modules/knowledgeBases";
import { skillPackagesApi } from "../api/modules/skillPackages";
import type { SkillPackage } from "../api/types/skillPackage";
import { codexHubApi, type CodexNode } from "../api/modules/codexHub";
import { codexChatPath } from "../pages/Codex/codexChat";
import { apiErrorMessage } from "../utils/apiError";
import { copyText } from "../utils/copyText";
import { message as antMessage } from "../utils/antdMessage";

export type CaptureAssetMode = "kb" | "skill" | "requirement";

function defaultTitle(text: string): string {
  const first =
    text
      .split(/\r?\n/)
      .map((line) => line.replace(/^[#>*`\-\s]+/, "").trim())
      .find(Boolean) ?? "对话沉淀";
  return first.slice(0, 48);
}

function defaultSkillName(title: string): string {
  const cleaned = title
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned.slice(0, 36) || "chat-skill";
}

function wrapSkillMarkdown(name: string, body: string): string {
  if (body.trimStart().startsWith("---")) return body;
  return `---\nname: ${name}\ndescription: 从对话沉淀的技能模板\n---\n\n${body}`;
}

export function CaptureAssetModal({
  open,
  mode,
  initialText,
  onClose,
}: {
  open: boolean;
  mode: CaptureAssetMode;
  initialText: string;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [saving, setSaving] = useState(false);

  const [kbs, setKbs] = useState<KnowledgeBase[]>([]);
  const [kbId, setKbId] = useState<string | undefined>();

  const [packages, setPackages] = useState<SkillPackage[]>([]);
  const [packageId, setPackageId] = useState<string | undefined>();
  const [newPackageName, setNewPackageName] = useState("");

  const [nodes, setNodes] = useState<CodexNode[]>([]);
  const [nodeId, setNodeId] = useState<string | undefined>();

  useEffect(() => {
    if (!open) return;
    const t = defaultTitle(initialText);
    setTitle(mode === "skill" ? defaultSkillName(t) : t);
    setContent(
      mode === "skill"
        ? wrapSkillMarkdown(defaultSkillName(t), initialText)
        : initialText,
    );
    setNewPackageName("");
    if (mode === "kb") {
      void knowledgeBasesApi
        .list()
        .then((list) => {
          setKbs(list);
          if (list.length > 0) setKbId(list[0].id);
        })
        .catch(() => setKbs([]));
    } else if (mode === "skill") {
      void skillPackagesApi
        .listWritable()
        .then((list) => {
          setPackages(list);
          if (list.length > 0) setPackageId(list[0].id);
        })
        .catch(() => setPackages([]));
    } else if (mode === "requirement") {
      void codexHubApi
        .listBots()
        .then((list) => {
          const operable = list.filter((n) => n.access === "operate");
          const candidates = operable.length > 0 ? operable : list;
          setNodes(candidates);
          if (candidates.length > 0) setNodeId(candidates[0].node_id);
        })
        .catch(() => setNodes([]));
    }
  }, [open, mode, initialText]);

  const modalTitle =
    mode === "kb"
      ? "存入知识库"
      : mode === "skill"
      ? "提炼为 Skill"
      : "转为 Codex 需求";

  const okText = mode === "requirement" ? "复制并前往 Codex 提交" : "确认沉淀";

  const handleSubmit = async () => {
    const cleanTitle = title.trim();
    const cleanContent = content.trim();
    if (!cleanTitle || !cleanContent) {
      antMessage.warning("请填写标题和内容");
      return;
    }
    setSaving(true);
    try {
      if (mode === "kb") {
        if (!kbId) {
          antMessage.warning("请先选择一个知识库");
          return;
        }
        const safeName = cleanTitle.replace(/[\\/:*?"<>|]/g, "_") + ".md";
        const file = new File([cleanContent], safeName, {
          type: "text/markdown",
        });
        await knowledgeBasesApi.uploadDocument(kbId, file);
        antMessage.success("已成功存入知识库");
        onClose();
      } else if (mode === "skill") {
        let targetPkg = packageId;
        if (!targetPkg) {
          const pkgName = newPackageName.trim();
          if (!pkgName) {
            antMessage.warning("请选择 Skill 包或输入新包名称");
            return;
          }
          const created = await skillPackagesApi.create({ name: pkgName });
          targetPkg = created.id;
        }
        await skillPackagesApi.createSkill(targetPkg, {
          name: cleanTitle,
          content: cleanContent,
        });
        antMessage.success("已成功提炼为 Skill");
        onClose();
      } else {
        if (!nodeId) {
          antMessage.warning("请先选择目标 Codex 机器");
          return;
        }
        const reqText = `# ${cleanTitle}\n\n${cleanContent}`;
        await copyText(reqText);
        antMessage.success("已复制需求内容，正在跳转到 Codex 工作台");
        onClose();
        navigate(codexChatPath(nodeId));
      }
    } catch (err) {
      antMessage.error(apiErrorMessage(err, "沉淀失败，请稍后重试"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title={modalTitle}
      okText={okText}
      cancelText="取消"
      confirmLoading={saving}
      onOk={() => void handleSubmit()}
      onCancel={onClose}
      destroyOnHidden
      width={560}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div
          style={{
            padding: "8px 12px",
            borderRadius: 6,
            fontSize: 12,
            lineHeight: "18px",
            color: "var(--fn-text-secondary)",
            background: "var(--fn-bg-subtle, rgba(0, 0, 0, 0.03))",
          }}
        >
          {mode === "kb"
            ? "将此条内容生成 Markdown 文档并上传到指定知识库，供团队与专家后续检索引用。"
            : mode === "skill"
            ? "将此条方案封装为可复用的 SKILL.md 技能包，方便在后续对话中直接调用。"
            : "已自动提取标题与描述；确认后将复制内容并跳转到目标 Codex 工作台完成建单。"}
        </div>
        {mode === "kb" && (
          <div>
            <div style={{ fontSize: 12, marginBottom: 4, opacity: 0.75 }}>
              目标知识库
            </div>
            <Select
              style={{ width: "100%" }}
              placeholder="选择知识库"
              value={kbId}
              onChange={setKbId}
              options={kbs.map((kb) => ({ value: kb.id, label: kb.name }))}
            />
          </div>
        )}
        {mode === "skill" && (
          <div>
            <div style={{ fontSize: 12, marginBottom: 4, opacity: 0.75 }}>
              目标 Skill 包
            </div>
            {packages.length > 0 ? (
              <Select
                style={{ width: "100%" }}
                placeholder="选择可写的 Skill 包"
                value={packageId}
                onChange={setPackageId}
                options={packages.map((p) => ({ value: p.id, label: p.name }))}
              />
            ) : (
              <Input
                placeholder="当前暂无可写 Skill 包，输入新包名称自动创建"
                value={newPackageName}
                onChange={(e) => setNewPackageName(e.target.value)}
              />
            )}
          </div>
        )}
        {mode === "requirement" && (
          <div>
            <div style={{ fontSize: 12, marginBottom: 4, opacity: 0.75 }}>
              目标 Codex 机器
            </div>
            <Select
              style={{ width: "100%" }}
              placeholder="选择 Codex 机器"
              value={nodeId}
              onChange={setNodeId}
              options={nodes.map((n) => ({
                value: n.node_id,
                label: n.name || n.node_id,
              }))}
            />
          </div>
        )}
        <div>
          <div style={{ fontSize: 12, marginBottom: 4, opacity: 0.75 }}>
            {mode === "skill" ? "Skill 名称" : "标题"}
          </div>
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={80}
          />
        </div>
        <div>
          <div style={{ fontSize: 12, marginBottom: 4, opacity: 0.75 }}>
            {mode === "skill" ? "SKILL.md 内容" : "内容"}
          </div>
          <Input.TextArea
            rows={8}
            value={content}
            onChange={(e) => setContent(e.target.value)}
          />
        </div>
      </div>
    </Modal>
  );
}

export function CaptureAssetButton({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  const [mode, setMode] = useState<CaptureAssetMode | null>(null);

  if (!text.trim()) return null;

  return (
    <>
      <Dropdown
        trigger={["click"]}
        menu={{
          items: [
            {
              key: "kb",
              icon: <BookOpen size={14} />,
              label: "存入知识库",
              onClick: () => setMode("kb"),
            },
            {
              key: "skill",
              icon: <Sparkles size={14} />,
              label: "提炼为 Skill",
              onClick: () => setMode("skill"),
            },
            {
              key: "requirement",
              icon: <ClipboardList size={14} />,
              label: "转为需求",
              onClick: () => setMode("requirement"),
            },
          ],
        }}
      >
        <Tooltip title="一键沉淀（知识库 / Skill / 需求）">
          <button
            type="button"
            className={className}
            aria-label="一键沉淀"
            onClick={(e) => e.stopPropagation()}
          >
            <BookmarkPlus size={13} />
          </button>
        </Tooltip>
      </Dropdown>
      {mode !== null && (
        <CaptureAssetModal
          open
          mode={mode}
          initialText={text}
          onClose={() => setMode(null)}
        />
      )}
    </>
  );
}
