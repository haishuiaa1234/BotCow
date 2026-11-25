import { useState } from "react";
import { Dropdown, Tooltip } from "antd";
import type { MenuProps } from "antd";
import {
  Bot,
  Brain,
  MoreHorizontal,
  Notebook,
  Puzzle,
  Sparkles,
  UserCheck,
  Waypoints,
  Wrench,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import ResponsibleModal from "../../../components/ResponsibleModal";

interface AgentMoreActionsProps {
  buttonClassName: string;
  onSkills: () => void;
  onSubagents: () => void;
  onTools: () => void;
  onPlugins: () => void;
  onMbti: () => void;
  onMemory: () => void;
  onChannels: () => void;
  /** The agent whose responsible person the owner may assign. */
  responsible?: { agentId: string; name: string };
}

/** Overflow menu for expert catalog actions (skills / subagents / …). */
export default function AgentMoreActions({
  buttonClassName,
  onSkills,
  onSubagents,
  onTools,
  onPlugins,
  onMbti,
  onMemory,
  onChannels,
  responsible,
}: AgentMoreActionsProps) {
  const { t } = useTranslation();
  const [assigning, setAssigning] = useState(false);

  const items: MenuProps["items"] = [
    {
      key: "skills",
      icon: <Sparkles size={14} />,
      label: t("experts.skillsBtn"),
      onClick: onSkills,
    },
    {
      key: "subagents",
      icon: <Bot size={14} />,
      label: t("experts.subagentsBtn"),
      onClick: onSubagents,
    },
    {
      key: "tools",
      icon: <Wrench size={14} />,
      label: t("experts.toolsBtn"),
      onClick: onTools,
    },
    {
      key: "plugins",
      icon: <Puzzle size={14} />,
      label: t("experts.pluginsBtn"),
      onClick: onPlugins,
    },
    {
      key: "mbti",
      icon: <Brain size={14} />,
      label: t("experts.mbtiBtn"),
      onClick: onMbti,
    },
    {
      key: "memory",
      icon: <Notebook size={14} />,
      label: t("experts.memoryBtn"),
      onClick: onMemory,
    },
    {
      key: "channels",
      icon: <Waypoints size={14} />,
      label: t("experts.channelsBtn"),
      onClick: onChannels,
    },
    ...(responsible
      ? [
          {
            key: "responsible",
            icon: <UserCheck size={14} />,
            label: t("responsible.menu"),
            onClick: () => setAssigning(true),
          },
        ]
      : []),
  ];

  return (
    <>
      <Dropdown menu={{ items }} trigger={["click"]} placement="bottomRight">
        <Tooltip title={t("common.more")} mouseEnterDelay={0.5}>
          <button
            type="button"
            className={buttonClassName}
            aria-label={t("common.more")}
          >
            <MoreHorizontal size={13} />
          </button>
        </Tooltip>
      </Dropdown>
      {assigning && responsible && (
        <ResponsibleModal
          kind="agent"
          targetId={responsible.agentId}
          targetName={responsible.name}
          onClose={() => setAssigning(false)}
        />
      )}
    </>
  );
}
